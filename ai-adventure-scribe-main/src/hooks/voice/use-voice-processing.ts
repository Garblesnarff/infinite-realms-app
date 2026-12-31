/**
 * Voice Processing Hook
 *
 * Extracted from useProgressiveVoice to handle the orchestration of
 * voice segment generation and progressive playback.
 */
import React from 'react';

import { splitVoiceText } from '../../../shared/voice-request';
import { logger } from '../../lib/logger';

import type { ProgressiveVoiceState } from '../use-progressive-voice';
import type { LiveSound } from '@/services/voice/live-sound';
import type { VoiceProviderId } from '@/services/voice/voice-provider';
import type { VoiceSegment, AISegment } from '@/services/voice-routing';

import { campaignIdFromGamePath, rememberVoiceCast } from '@/services/voice/npc-voice-cast-list';
import { isNpcNarrationMuted } from '@/services/voice/npc-voice-mute';
import { speakSegment } from '@/services/voice/speech-synthesis-voice';
import {
  getVoiceModeStatus,
  isPremiumVoiceFallbackActive,
  isStandardVoiceActive,
} from '@/services/voice/voice-mode-store';
import {
  MINUTES_USED_CONSENT_NOTICE_DESCRIPTION,
  NOTHING_TO_READ_MESSAGE,
  OWN_WORDS_MESSAGE,
  PART_NOT_READ_MESSAGE,
  STANDARD_FALLBACK_NOTICE_DESCRIPTION,
  STANDARD_FALLBACK_NOTICE_TITLE,
  standardFallbackNotice,
  STANDARD_VOICE_CONSENT_MESSAGE,
  STANDARD_VOICE_CONSENT_NOTICE_DESCRIPTION,
  VOICE_CAST_TIMEOUT_MS,
  VOICE_PREPARE_TIMEOUT_MESSAGE,
  VOICE_PREPARE_TIMEOUT_MS,
  VOICES_MUTED_MESSAGE,
} from '@/services/voice/voice-prepare';
import { VoiceDirector } from '@/services/voice-director';

export {
  STANDARD_FALLBACK_NOTICE_TITLE,
  VOICE_PREPARE_TIMEOUT_MESSAGE,
  VOICE_PREPARE_TIMEOUT_MS,
} from '@/services/voice/voice-prepare';

const PREFETCH_CONCURRENCY = 3;
export const SEGMENT_AUDIO_CACHE_MAX = 32;

type CachedSegmentAudio = {
  text: string;
  segment: VoiceSegment;
};

/** Owned by a single Listen and its optional Standard consent continuation. */
export interface ListenRequest {
  sessionId?: string;
  cast?: AISegment[];
  standardFallback?: boolean;
}

const segmentAudioCache = new Map<string, CachedSegmentAudio>();

export function clearVoiceSegmentAudioCache(): void {
  segmentAudioCache.clear();
}

export function getVoiceSegmentAudioCacheSize(): number {
  return segmentAudioCache.size;
}

function rememberSegment(key: string, segment: VoiceSegment): void {
  if (segmentAudioCache.has(key)) {
    segmentAudioCache.delete(key);
  }
  segmentAudioCache.set(key, { text: segment.text, segment });
  while (segmentAudioCache.size > SEGMENT_AUDIO_CACHE_MAX) {
    const oldest = segmentAudioCache.keys().next().value;
    if (oldest === undefined) break;
    segmentAudioCache.delete(oldest);
  }
}

export function hashSegmentText(text: string): string {
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
  }
  return String(Math.abs(hash));
}

function segmentCacheKey(segment: VoiceSegment, provider: VoiceProviderId): string {
  return `${provider}:${segment.voiceId ?? ''}:${hashSegmentText(segment.text)}`;
}

/**
 * An address for one more playing of the same clip. Playback releases the address of each clip that
 * it ends, so a clip that plays again needs its own (#1941).
 */
function playAgainUrl({ audioBlob, audioUrl }: VoiceSegment): string | undefined {
  return audioBlob ? URL.createObjectURL(audioBlob) : audioUrl;
}

async function generateWithCache(
  segment: VoiceSegment,
  signal?: AbortSignal,
  sessionId?: string,
): Promise<VoiceSegment> {
  if (segment.audioUrl) return segment;
  // Look up under the provider that would serve this segment now; store under
  // the one that actually did (a premium 429 mid-turn yields kokoro audio).
  const expectedProvider: VoiceProviderId =
    segment.premiumFallback || isStandardVoiceActive() ? 'kokoro' : 'elevenlabs';
  const key = segmentCacheKey(segment, expectedProvider);
  const cached = segmentAudioCache.get(key);
  if (cached?.segment.audioUrl && cached.text === segment.text) {
    rememberSegment(key, cached.segment);
    return {
      ...segment,
      audioUrl: playAgainUrl(cached.segment),
      audioBlob: cached.segment.audioBlob,
      provider: cached.segment.provider,
      premiumFallback: segment.premiumFallback || isPremiumVoiceFallbackActive(),
    };
  }
  const generated = await VoiceDirector.generateAudio(segment, signal, sessionId);
  if (generated.audioUrl) {
    rememberSegment(segmentCacheKey(segment, generated.provider ?? expectedProvider), generated);
  }
  return generated;
}

/**
 * #1941: a line too long for one premium request becomes one clip for each request. When a
 * later part fails, the parts already paid for still play and the rest falls back on its own.
 * The parts are asked for one after the other, so a player who stops pays for no part ahead.
 */
function splitLongPremiumLines(segments: VoiceSegment[]): VoiceSegment[] {
  if (isStandardVoiceActive()) return segments;
  return segments.flatMap((segment) => {
    const parts = splitVoiceText(segment.text);
    if (parts.length === 1) return [segment];
    return parts.map((text, part) => ({
      ...segment,
      id: `${segment.id}_${part}`,
      text,
      continuesLine: part > 0,
    }));
  });
}

/** Thrown inside prepareSegment when the prepare outlives VOICE_PREPARE_TIMEOUT_MS. */
class VoicePrepareTimeoutError extends Error {
  constructor() {
    super(VOICE_PREPARE_TIMEOUT_MESSAGE);
    this.name = 'VoicePrepareTimeoutError';
  }
}

const isTimeLimit = (error: unknown): boolean =>
  error instanceof Error && error.message === VOICE_PREPARE_TIMEOUT_MESSAGE;

/**
 * generateWithCache under the prepare timeout (#1348). At the timeout the
 * request is aborted and the prepare rejects with VOICE_PREPARE_TIMEOUT_MESSAGE.
 * A stop from the parent signal still cancels the prepare, as before.
 */
function prepareSegment(
  segment: VoiceSegment,
  parentSignal?: AbortSignal,
  sessionId?: string,
): Promise<VoiceSegment> {
  const controller = new AbortController();
  const abortFromParent = () => controller.abort();
  if (parentSignal?.aborted) controller.abort();
  parentSignal?.addEventListener('abort', abortFromParent);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new VoicePrepareTimeoutError());
    }, VOICE_PREPARE_TIMEOUT_MS);
  });

  return Promise.race([generateWithCache(segment, controller.signal, sessionId), timedOut]).finally(
    () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort', abortFromParent);
    },
  );
}

const withError = (state: ProgressiveVoiceState, error: string): ProgressiveVoiceState => ({
  ...state,
  error,
  errorCount: (state.errorCount ?? 0) + 1,
});

/** The server says who speaks each line. No answer in time ends the Listen (#1941). */
function castInTime<T>(cast: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new VoicePrepareTimeoutError()), VOICE_CAST_TIMEOUT_MS);
  });
  return Promise.race([cast, timedOut]).finally(() => clearTimeout(timer));
}

// Set once per page load: the player hears the Standard voice and is told once, not per clip.
let standardFallbackAnnounced = false;

function announceStandardFallbackOnce(
  toast: VoiceProcessingProps['toast'],
  description: string = STANDARD_FALLBACK_NOTICE_DESCRIPTION,
): void {
  if (standardFallbackAnnounced) return;
  standardFallbackAnnounced = true;
  toast({
    title: STANDARD_FALLBACK_NOTICE_TITLE,
    description,
  });
}

export function resetStandardFallbackAnnouncementForTests(): void {
  standardFallbackAnnounced = false;
}

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface VoiceProcessingProps {
  state: ProgressiveVoiceState;
  setState: React.Dispatch<React.SetStateAction<ProgressiveVoiceState>>;
  toast: (props: {
    title: string;
    description: string;
    variant?: 'default' | 'destructive';
  }) => void;
  playAudioSegment: (segment: VoiceSegment, index: number) => Promise<void>;
  initializeAudioContext: () => HTMLAudioElement | null;
  stopPlayback: () => void;
  baseResumePlayback: () => Promise<boolean>;
  currentAudio: React.MutableRefObject<HTMLAudioElement | null>;
  sound?: LiveSound;
  /** Game session the voice is played in; absent outside a session. */
  sessionId?: string;
}

export const useVoiceProcessing = ({
  state,
  setState,
  toast,
  playAudioSegment,
  initializeAudioContext,
  stopPlayback,
  baseResumePlayback,
  currentAudio,
  sound,
  sessionId,
}: VoiceProcessingProps) => {
  // Audio management
  const abortController = React.useRef<AbortController | null>(null);

  React.useEffect(() => {
    return () => {
      abortController.current?.abort();
    };
  }, []);

  /**
   * Progressive generation and playback
   */
  const processSegmentsProgressively = React.useCallback(
    async (
      segments: VoiceSegment[],
      startIndex: number = 0,
      request?: ListenRequest,
    ): Promise<void> => {
      // ⚡ Capture the current abort signal to avoid race conditions when a new request starts
      const signal = abortController.current?.signal;
      // Writes from a run that a newer request replaced are dropped: the newer run owns the state.
      const setStateForRun: typeof setState = (update) => {
        if (abortController.current?.signal === signal) setState(update);
      };
      const prefetchStartedAt = performance.now();

      logger.info(
        '🎪 Starting progressive processing of',
        segments.length,
        'segments',
        startIndex > 0 ? `from index ${startIndex}` : '',
      );

      const readyFlags = segments.map(() => false);
      let failedGenerations = 0;
      let timedOutGenerations = 0;
      // One dead voice costs one wait: after the first time limit, a line that is not on its way
      // from the premium voice is not waited for (#1941).
      let gaveUp = false;
      // The same for a player that loads no clip.
      let clipsDoNotStart = false;
      const askedPremium = segments.map(() => false);
      let consentBlocked = 0;
      // Playback releases the address of a clip that it ends. The others are released with the run.
      const addresses: string[] = [];
      let runIsOver = false;
      const timings = segments.map(() => ({ requestMs: 0, readyMs: 0 }));
      const slots = segments.map(() => createDeferred<VoiceSegment>());

      // Concurrent workers can miss the same completed-audio cache. Share preparation
      // only within this playback run so cancellation never affects a later Listen.
      const clips = new Map<string, Promise<VoiceSegment>>();
      const workerCount = Math.min(PREFETCH_CONCURRENCY, segments.length);
      let nextIndex = 0;
      const runWorker = async () => {
        while (true) {
          const i = nextIndex++;
          if (i >= segments.length) return;
          if (i > 0 && segments[i].continuesLine) {
            // The part before this one must have come. If it is missing, the line ends there.
            const { error } = await slots[i - 1].promise;
            if (error) {
              readyFlags[i] = true;
              slots[i].resolve({ ...segments[i], error });
              continue;
            }
          }
          if (signal?.aborted) {
            readyFlags[i] = true;
            slots[i].resolve({ ...segments[i], error: 'aborted' });
            continue;
          }
          if (gaveUp) {
            readyFlags[i] = true;
            slots[i].resolve({ ...segments[i], error: VOICE_PREPARE_TIMEOUT_MESSAGE });
            continue;
          }
          const requestStartedAt = performance.now();
          try {
            const premiumExpected = !isStandardVoiceActive();
            askedPremium[i] = premiumExpected;
            const segment = segments[i];
            const key = JSON.stringify([
              segment.voiceId,
              segment.voiceCategory,
              segment.voiceSettings,
              segment.text,
            ]);
            const shared = clips.get(key);
            const clip = shared ?? prepareSegment(segment, signal, sessionId);
            clips.set(key, clip);
            const prepared = await clip;
            const generated = {
              ...prepared,
              audioUrl: shared ? playAgainUrl(prepared) : prepared.audioUrl,
              id: segment.id,
              character: segment.character,
              type: segment.type,
              source: segment.source,
            };
            if (generated.audioUrl && runIsOver) URL.revokeObjectURL(generated.audioUrl);
            else if (generated.audioUrl) addresses.push(generated.audioUrl);
            if (premiumExpected && generated.provider && generated.provider !== 'elevenlabs') {
              announceStandardFallbackOnce(
                toast,
                standardFallbackNotice(
                  generated.premiumFailureCode,
                  getVoiceModeStatus().fallbackReason === 'quota',
                ),
              );
            } else if (premiumExpected && generated.error === STANDARD_VOICE_CONSENT_MESSAGE) {
              if (request) request.standardFallback = true;
              announceStandardFallbackOnce(
                toast,
                getVoiceModeStatus().fallbackReason === 'quota'
                  ? MINUTES_USED_CONSENT_NOTICE_DESCRIPTION
                  : STANDARD_VOICE_CONSENT_NOTICE_DESCRIPTION,
              );
            }
            timings[i] = {
              requestMs: performance.now() - requestStartedAt,
              readyMs: performance.now() - prefetchStartedAt,
            };
            readyFlags[i] = true;
            slots[i].resolve(generated);
          } catch (error) {
            timings[i] = {
              requestMs: performance.now() - requestStartedAt,
              readyMs: performance.now() - prefetchStartedAt,
            };
            readyFlags[i] = true;
            slots[i].resolve({
              ...segments[i],
              error: error instanceof Error ? error.message : 'Audio generation failed',
            });
          }
        }
      };
      void Promise.all(Array.from({ length: workerCount }, () => runWorker()));

      let previousEndedAt = prefetchStartedAt;
      for (let i = 0; i < segments.length; i++) {
        const actualIndex = startIndex + i;
        if (signal?.aborted) {
          logger.info('🛑 Processing aborted at segment', actualIndex + 1, 'due to abort signal');
          break;
        }

        try {
          logger.info(`🎵 Processing segment ${actualIndex + 1}: ${segments[i].character}`);

          setStateForRun((prev) => ({
            ...prev,
            currentSegmentIndex: actualIndex,
            segments: prev.segments.map((s, idx) =>
              idx === actualIndex ? { ...s, isGenerating: true } : s,
            ),
          }));

          const stalled = i > 0 && !readyFlags[i];
          const waitStartedAt = performance.now();
          if (stalled) {
            setStateForRun((prev) => ({ ...prev, isStalled: true }));
          }

          const segmentWithAudio =
            gaveUp && !readyFlags[i] && !askedPremium[i]
              ? { ...segments[i], error: VOICE_PREPARE_TIMEOUT_MESSAGE }
              : await slots[i].promise;
          if (signal?.aborted) break;
          const waitMs = performance.now() - waitStartedAt;
          if (stalled) {
            logger.info('VOICE_SEGMENT_STALL', { index: actualIndex, waitMs });
            setStateForRun((prev) => ({ ...prev, isStalled: false }));
          }

          setStateForRun((prev) => ({
            ...prev,
            segments: prev.segments.map((s, idx) => (idx === actualIndex ? segmentWithAudio : s)),
          }));

          if (segmentWithAudio.error) {
            logger.warn(
              `⚠️ Audio generation failed for segment ${actualIndex + 1}:`,
              segmentWithAudio.error,
            );
            failedGenerations += 1;
            if (segmentWithAudio.error === STANDARD_VOICE_CONSENT_MESSAGE) consentBlocked += 1;
            if (segmentWithAudio.error === VOICE_PREPARE_TIMEOUT_MESSAGE) {
              timedOutGenerations += 1;
              gaveUp = true;
            }
            continue;
          }

          const gapMs = performance.now() - previousEndedAt;
          logger.info('VOICE_SEGMENT_TIMING', {
            index: actualIndex,
            voice: segmentWithAudio.voiceId || segmentWithAudio.character,
            requestMs: timings[i].requestMs,
            readyMs: timings[i].readyMs,
            gapMs,
          });

          if (segmentWithAudio.audioUrl) {
            if (clipsDoNotStart) throw new VoicePrepareTimeoutError();
            try {
              await playAudioSegment(segmentWithAudio, actualIndex);
            } catch (error) {
              clipsDoNotStart = isTimeLimit(error);
              throw error;
            }
          } else if (segmentWithAudio.provider === 'speech-synthesis') {
            // Standard voice on a slow device: no blob, the browser speaks it.
            if (gaveUp) throw new VoicePrepareTimeoutError();
            await speakSegment(
              segmentWithAudio,
              signal,
              () => {
                if (!signal?.aborted) {
                  setStateForRun((prev) => ({
                    ...prev,
                    isPlaying: true,
                    playedPremiumFallback:
                      prev.playedPremiumFallback || segmentWithAudio.premiumFallback,
                  }));
                }
              },
              sound,
            );
          }
          previousEndedAt = performance.now();
        } catch (error) {
          failedGenerations += 1;
          if (isTimeLimit(error)) {
            timedOutGenerations += 1;
            gaveUp = true;
          }
          logger.error(`❌ Error processing segment ${actualIndex + 1}:`, error);
          continue;
        }
      }

      runIsOver = true;
      addresses.forEach((address) => URL.revokeObjectURL(address));

      // Every segment failed to generate: say so, so the message shows Retry instead of Listen.
      // A run that a newer request replaced writes nothing: that run owns the state now.
      // A run that was stopped still resets the flags below.
      if (abortController.current?.signal !== signal) {
        logger.info('🛑 Superseded run finished; not touching the current state');
        return;
      }

      if (
        !signal?.aborted &&
        segments.length > 0 &&
        failedGenerations === segments.length &&
        consentBlocked !== segments.length
      ) {
        let error = 'Voice unavailable for this message';
        if (timedOutGenerations === segments.length) error = VOICE_PREPARE_TIMEOUT_MESSAGE;
        setStateForRun((prev) => withError(prev, error));
      } else if (!signal?.aborted && failedGenerations > 0 && consentBlocked === 0) {
        setStateForRun((prev) => withError(prev, PART_NOT_READ_MESSAGE));
      }

      setStateForRun((prev) => ({
        ...prev,
        isPlaying: false,
        isPaused: false,
        isProcessing: false,
        isStalled: false,
        currentSegmentIndex: -1,
      }));

      logger.info('🏁 Progressive processing complete');
    },
    [playAudioSegment, setState, sessionId, abortController, toast, sound],
  );

  /**
   * Main function: Process and play AI segments
   */
  const speakAISegments = React.useCallback(
    async (aiSegments: AISegment[], request?: ListenRequest): Promise<void> => {
      logger.info('🎭 Progressive Voice: speakAISegments called with:', {
        segmentCount: aiSegments?.length || 0,
        isProcessing: state.isProcessing,
      });

      // A run already in progress is aborted below, so a stale isProcessing value here must not
      // swallow a new request (the Listen click on another message while one is preparing).
      if (!aiSegments?.length) {
        logger.info('🚫 No voice segments');
        return;
      }

      logger.info('🎭 Progressive Voice: Starting to process', aiSegments.length, 'AI segments');

      // Abort any ongoing processing
      if (abortController.current) {
        logger.info('⚠️ Aborting previous audio processing');
        abortController.current.abort();
      }
      const controller = new AbortController();
      abortController.current = controller;
      logger.info('🆕 Created new abort controller for audio processing');

      // Stop current audio only if actually playing or processing
      if (state.isPlaying || currentAudio.current) {
        logger.info('🛑 Stopping current audio before starting new segments');
        stopPlayback();
      }

      // SIMPLIFIED: Initialize audio context during user interaction to comply with browser autoplay policies
      const initializedAudio = initializeAudioContext();
      if (initializedAudio) {
        logger.info('✅ Audio element ready for playback');
      }

      setState((prev) => ({
        ...prev,
        isProcessing: true,
        error: undefined,
        playedPremiumFallback: false,
      }));

      try {
        // Step 1: Convert AI segments to voice segments using VoiceDirector
        const validatedSegments = VoiceDirector.validateAISegments(aiSegments);
        logger.info('📝 Validated segments:', validatedSegments.length);

        const campaignId =
          typeof window === 'undefined' ? null : campaignIdFromGamePath(window.location.pathname);
        const castSegments =
          request?.cast ??
          (sessionId
            ? await castInTime(VoiceDirector.castAISegments(validatedSegments, sessionId))
            : validatedSegments);
        if (controller.signal.aborted || abortController.current !== controller) return;
        if (request) request.cast = castSegments;
        if (sessionId && campaignId) rememberVoiceCast(campaignId, castSegments);
        const voiceSegments = splitLongPremiumLines(VoiceDirector.processAISegments(castSegments));
        if (request?.standardFallback) {
          for (const segment of voiceSegments) segment.premiumFallback = true;
        }
        logger.info('🎵 Voice segments created:', voiceSegments.length);

        if (voiceSegments.length === 0) {
          let reason = NOTHING_TO_READ_MESSAGE;
          // The server leaves out only the lines of the player's own hero.
          if (castSegments.length < validatedSegments.length) reason = OWN_WORDS_MESSAGE;
          if (castSegments.some(({ npc_id }) => isNpcNarrationMuted(npc_id)))
            reason = VOICES_MUTED_MESSAGE;
          setState((prev) => ({ ...withError(prev, reason), isProcessing: false }));
          return;
        }

        // Step 2: Update state with voice segments
        setState((prev) => ({
          ...prev,
          segments: voiceSegments,
          currentSegmentIndex: 0,
        }));

        // Step 3: Start progressive generation and playback
        await processSegmentsProgressively(voiceSegments, 0, request);
      } catch (error) {
        if (controller.signal.aborted || abortController.current !== controller) return;
        logger.error('❌ Error in speakAISegments:', error);
        const errorMessage =
          error instanceof Error ? error.message : 'Failed to process voice segments';

        setState((prev) => ({ ...withError(prev, errorMessage), isProcessing: false }));

        // A failed cast has no server-side player/mute filtering. Keep Retry on the
        // line instead of speaking unchecked dialogue or toasting the raw API error.
      }
    },
    [
      state.isProcessing,
      state.isPlaying,
      initializeAudioContext,
      stopPlayback,
      processSegmentsProgressively,
      currentAudio,
      sessionId,
      setState,
    ],
  );

  /**
   * Fallback: Process plain text when AI segments aren't available
   */
  const speakPlainText = React.useCallback(
    async (text: string, request?: ListenRequest): Promise<void> => {
      // A run already in progress is aborted by speakAISegments, so a stale isProcessing value
      // must not drop a click on another message.
      if (!text?.trim()) {
        setState((prev) => withError(prev, NOTHING_TO_READ_MESSAGE));
        return;
      }

      logger.info('📝 Progressive Voice: Processing plain text as fallback');

      // Structured segments already went through speakAISegments. This path
      // must not invent speakers via the dialogue parser.
      await speakAISegments(
        [
          {
            type: 'dm',
            text: text,
            character: undefined,
            voice_category: undefined,
          },
        ],
        request,
      );
    },
    [setState, speakAISegments],
  );

  /**
   * Resume paused playback from current position
   */
  const resumePlayback = React.useCallback(async () => {
    if (state.segments[state.currentSegmentIndex]?.provider === 'speech-synthesis') {
      window.speechSynthesis.resume();
      setState((prev) => ({ ...prev, isPaused: false, isPlaying: true }));
      return;
    }

    // Attempt to resume the current audio element first
    const resumed = await baseResumePlayback();
    if (resumed) {
      return;
    }

    // If no current audio or not paused, continue with remaining segments
    if (state.segments.length > 0 && state.currentSegmentIndex >= 0) {
      logger.info(`🎪 Continuing from segment ${state.currentSegmentIndex + 1}`);

      setState((prev) => ({
        ...prev,
        isPlaying: false,
        isPaused: false,
        isProcessing: true,
      }));

      // Continue processing from current segment index
      const remainingSegments = state.segments.slice(state.currentSegmentIndex);
      await processSegmentsProgressively(remainingSegments, state.currentSegmentIndex);
    }
  }, [
    state.segments,
    state.currentSegmentIndex,
    baseResumePlayback,
    processSegmentsProgressively,
    setState,
  ]);

  return React.useMemo(
    () => ({
      speakAISegments,
      speakPlainText,
      resumePlayback,
      abortController,
    }),
    [speakAISegments, speakPlainText, resumePlayback],
  );
};
