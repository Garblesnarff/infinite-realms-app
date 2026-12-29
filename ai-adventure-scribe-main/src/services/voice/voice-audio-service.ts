import { type VoiceSegment } from '../voice-routing';
import { ElevenLabsProvider } from './elevenlabs-provider';
import { joinSignals } from './join-signals';
import { KokoroProvider, resolveStandardEngine } from './kokoro-provider';
import { canUseLocalPremiumFallback } from './speech-synthesis-voice';
import { getVoiceCategoryKey } from './voice-classification';
import {
  activatePremiumFallback,
  getVoiceModeStatus,
  isPremiumVoiceFallbackActive,
  isStandardVoiceActive,
  markPremiumFailed,
  needsStandardVoiceConsent,
  requestStandardVoiceConsent,
} from './voice-mode-store';
import {
  STANDARD_FALLBACK_PREPARE_TIMEOUT_MS,
  STANDARD_VOICE_CONSENT_MESSAGE,
  VOICE_PREPARE_TIMEOUT_MESSAGE,
  VOICE_START_TIMEOUT_MS,
} from './voice-prepare';
import {
  type VoiceProvider,
  type VoiceRef,
  VoiceProviderError,
  VoiceQuotaError,
  VoiceUnavailableError,
} from './voice-provider';

import logger from '@/lib/logger';

function withPremiumFailureCode(segment: VoiceSegment, error: unknown): VoiceSegment {
  if (!(error instanceof VoiceProviderError)) return segment;
  const code = error.code;
  if (
    code !== 'voice_not_found' &&
    code !== 'provider_unavailable' &&
    code !== 'provider_rejected'
  ) {
    return segment;
  }
  return { ...segment, premiumFailureCode: code };
}

/**
 * Voice Audio Service
 *
 * Extracted from VoiceDirector.
 * Single funnel for segment audio: picks a VoiceProvider (ElevenLabs premium or
 * Kokoro standard, see voice-provider.ts) and caches blobs per provider.
 */
export class VoiceAudioService {
  // Audio cache for generated segments
  private static audioCache: Map<string, { audioBlob: Blob; timestamp: number }> = new Map();
  private static readonly CACHE_MAX_SIZE = 50;
  private static readonly CACHE_MAX_AGE = 1000 * 60 * 60; // 1 hour

  /**
   * Generate cache key for audio segments
   */
  private static generateCacheKey(providerId: string, voiceId: string, text: string): string {
    // Simple hash function for text
    let hash = 0;
    for (let i = 0; i < text.length; i++) {
      const char = text.charCodeAt(i);
      hash = (hash << 5) - hash + char;
      hash = hash & hash;
    }
    return `${providerId}:${voiceId}_${Math.abs(hash)}`;
  }

  /**
   * Clean expired cache entries
   */
  private static cleanExpiredCache(): void {
    const now = Date.now();
    for (const [key, value] of VoiceAudioService.audioCache.entries()) {
      if (now - value.timestamp > VoiceAudioService.CACHE_MAX_AGE) {
        VoiceAudioService.audioCache.delete(key);
      }
    }
  }

  /**
   * Manage cache size
   */
  private static manageCacheSize(): void {
    if (VoiceAudioService.audioCache.size > VoiceAudioService.CACHE_MAX_SIZE) {
      // Remove oldest entries
      const entries = Array.from(VoiceAudioService.audioCache.entries()).sort(
        (a, b) => a[1].timestamp - b[1].timestamp,
      );

      const toRemove = entries.slice(0, 10); // Remove 10 oldest
      toRemove.forEach(([key]) => {
        VoiceAudioService.audioCache.delete(key);
      });

      logger.info(`🧹 Cleaned up ${toRemove.length} old audio cache entries`);
    }
  }

  /**
   * Generate audio for a single segment with caching.
   *
   * Provider order: the player's mode (Premium / Standard). A premium 429
   * (quota) or 503 (outage) switches the session to Standard and retries this
   * segment there. Any other premium failure (4xx, 5xx, timeout, network) plays
   * this segment on Standard and keeps premium off for a few minutes
   * (markPremiumFailed, #1923), without switching the session. A Standard
   * failure after a fallback ends the segment; it never loops back to premium.
   */
  static async generateAudio(
    segment: VoiceSegment,
    signal?: AbortSignal,
    sessionId?: string,
  ): Promise<VoiceSegment> {
    const voice: VoiceRef = {
      category: segment.voiceCategory ?? getVoiceCategoryKey({ id: segment.voiceId }),
      voiceId: segment.voiceId,
    };

    try {
      signal?.throwIfAborted();
      if (segment.premiumFallback || isStandardVoiceActive()) {
        return await VoiceAudioService.generateStandard(segment, voice, signal);
      }
      try {
        return await VoiceAudioService.generateWith(
          ElevenLabsProvider,
          segment,
          voice,
          signal,
          sessionId,
        );
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof VoiceQuotaError) {
          activatePremiumFallback('quota');
          return withPremiumFailureCode(
            await VoiceAudioService.generateStandard(segment, voice, signal),
            error,
          );
        }
        if (error instanceof VoiceUnavailableError) {
          activatePremiumFallback('unavailable');
          return withPremiumFailureCode(
            await VoiceAudioService.generateStandard(segment, voice, signal),
            error,
          );
        }
        logger.warn('Premium voice failed for a segment; using Standard voice:', error);
        markPremiumFailed();
        return withPremiumFailureCode(
          await VoiceAudioService.generateStandard(segment, voice, signal),
          error,
        );
      }
    } catch (error) {
      logger.error(`❌ Failed to generate audio for ${segment.character}:`, error);
      return {
        ...segment,
        error: error instanceof Error ? error.message : 'Audio generation failed',
        isGenerating: false,
      };
    }
  }

  private static async generateStandard(
    segment: VoiceSegment,
    voice: VoiceRef,
    signal?: AbortSignal,
  ): Promise<VoiceSegment> {
    if (!segment.premiumFallback && !isPremiumVoiceFallbackActive()) {
      return VoiceAudioService.generateStandardClip(segment, voice, signal);
    }
    const localClip: VoiceSegment = {
      ...segment,
      provider: 'speech-synthesis',
      localSpeechOnly: true,
      premiumFallback: true,
      isGenerating: false,
    };
    if (getVoiceModeStatus().download.state !== 'ready' && canUseLocalPremiumFallback()) {
      return localClip;
    }

    const deadline = new AbortController();
    const fallbackSignal = joinSignals(signal, deadline.signal);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => {
          reject(new Error(VOICE_PREPARE_TIMEOUT_MESSAGE));
          deadline.abort();
        },
        // Leave time for the browser voice to start (#1941).
        canUseLocalPremiumFallback()
          ? STANDARD_FALLBACK_PREPARE_TIMEOUT_MS - VOICE_START_TIMEOUT_MS
          : STANDARD_FALLBACK_PREPARE_TIMEOUT_MS,
      );
    });
    try {
      const clip = await Promise.race([
        VoiceAudioService.generateStandardClip(segment, voice, fallbackSignal),
        timeout,
      ]);
      return { ...clip, premiumFallback: true };
    } catch (error) {
      signal?.throwIfAborted();
      if (
        error instanceof Error &&
        error.message !== STANDARD_VOICE_CONSENT_MESSAGE &&
        canUseLocalPremiumFallback()
      ) {
        return localClip;
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private static async generateStandardClip(
    segment: VoiceSegment,
    voice: VoiceRef,
    signal?: AbortSignal,
  ): Promise<VoiceSegment> {
    // #1923: no model download before the player has seen the AI-voice notice. The line stays
    // silent, the notice shows, and the next Listen after OK starts the download.
    if (needsStandardVoiceConsent()) {
      requestStandardVoiceConsent();
      throw new Error(STANDARD_VOICE_CONSENT_MESSAGE);
    }
    const engine = await resolveStandardEngine();
    signal?.throwIfAborted();
    if (engine === 'speech-synthesis') {
      // Spoken at playback time by use-voice-processing; there is no blob to cache.
      return { ...segment, provider: 'speech-synthesis', isGenerating: false };
    }
    return VoiceAudioService.generateWith(KokoroProvider, segment, voice, signal);
  }

  private static async generateWith(
    provider: VoiceProvider,
    segment: VoiceSegment,
    voice: VoiceRef,
    signal?: AbortSignal,
    sessionId?: string,
  ): Promise<VoiceSegment> {
    const providerVoiceId = provider.resolveVoiceId(voice);
    const cacheKey = VoiceAudioService.generateCacheKey(provider.id, providerVoiceId, segment.text);

    // Check cache first
    VoiceAudioService.cleanExpiredCache();
    const cachedAudio = VoiceAudioService.audioCache.get(cacheKey);

    if (cachedAudio) {
      logger.debug(
        `🔄 Using cached audio for ${segment.character}: "${segment.text.substring(0, 50)}..."`,
      );
      const audioUrl = URL.createObjectURL(cachedAudio.audioBlob);
      return {
        ...segment,
        audioBlob: cachedAudio.audioBlob,
        audioUrl,
        provider: provider.id,
        isGenerating: false,
      };
    }

    logger.info(
      `🎵 Generating NEW audio (${provider.id}) for ${segment.character} with voice ${providerVoiceId}: "${segment.text.substring(0, 50)}..."`,
    );

    const { audioBlob, audioUrl } = await provider.generateAudio(
      segment.text,
      voice,
      segment.voiceSettings,
      signal,
      sessionId,
    );

    // Cache the generated audio
    VoiceAudioService.audioCache.set(cacheKey, {
      audioBlob,
      timestamp: Date.now(),
    });

    // Manage cache size
    VoiceAudioService.manageCacheSize();

    logger.debug(`💾 Cached audio for key: ${cacheKey}`);

    return {
      ...segment,
      audioBlob,
      audioUrl,
      provider: provider.id,
      isGenerating: false,
    };
  }

  /**
   * Clear audio cache manually
   */
  static clearAudioCache(): void {
    const cacheSize = VoiceAudioService.audioCache.size;
    VoiceAudioService.audioCache.clear();
    logger.info(`🧹 Cleared ${cacheSize} cached audio segments`);
  }

  /**
   * Get audio cache statistics
   */
  static getAudioCacheStats(): { size: number; keys: string[] } {
    const stats = {
      size: VoiceAudioService.audioCache.size,
      keys: Array.from(VoiceAudioService.audioCache.keys()),
    };
    logger.debug('📊 Audio Cache Stats:', stats);
    return stats;
  }
}
