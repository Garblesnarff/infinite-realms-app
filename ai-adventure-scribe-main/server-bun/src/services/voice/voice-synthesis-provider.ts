import { elevenLabsCharacterCostUsd } from '../ai-usage-service.js';

/** The only synthesis implementation that ships today. Launch picks another by id. */
export const ELEVENLABS_VOICE_PROVIDER_ID = 'elevenlabs';

/** A code the client can read. The prose `error` string stays "Voice request failed". */
export type VoiceUpstreamFailureCode =
  | 'voice_not_found'
  | 'provider_rejected'
  | 'provider_unavailable';

/**
 * How the route answers an upstream HTTP status.
 * A missing voice stays 502. An upstream 5xx stays 503, so an outage is not
 * labeled as a missing voice.
 */
export function voiceUpstreamFailure(upstreamStatus: number): {
  status: 502 | 503;
  code: VoiceUpstreamFailureCode;
} {
  if (upstreamStatus === 404) return { status: 502, code: 'voice_not_found' };
  if (upstreamStatus >= 500) return { status: 503, code: 'provider_unavailable' };
  return { status: 502, code: 'provider_rejected' };
}

const DEFAULT_ELEVENLABS_MODEL = 'eleven_flash_v2_5';

/**
 * One hosted voice model behind POST /v1/ai-proxy/voice/:voiceId.
 * The route still owns the quota reserve, the refund, and the usage row.
 * A new host implements this and is selected by id. It does not add a cap.
 */
export interface VoiceSynthesisProvider {
  readonly id: string;
  /** Model name stored on the usage row. Read at request time. */
  modelId(): string;
  /** Provider credential, or null when this host is not configured. */
  credential(): string | null;
  requestUrl(voiceId: string): string;
  headers(credential: string): Record<string, string>;
  /** A second voice id after an upstream 404, or null when this host has none. */
  fallbackVoiceId(): string | null;
  /** Dollar cost of one usable clip. The quota units stay in voiceQuotaUnits. */
  costUsd(characters: number): number;
}

/** Blank or absent stays ElevenLabs, which is the host in production today. */
export function selectedVoiceProviderId(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.VOICE_SYNTHESIS_PROVIDER?.trim();
  return raw ? raw : ELEVENLABS_VOICE_PROVIDER_ID;
}

export function resolveVoiceSynthesisProvider(
  id: string,
  providers: readonly VoiceSynthesisProvider[],
): VoiceSynthesisProvider | null {
  return providers.find((provider) => provider.id === id) ?? null;
}

export function createElevenLabsVoiceProvider(
  env: NodeJS.ProcessEnv = process.env,
): VoiceSynthesisProvider {
  return {
    id: ELEVENLABS_VOICE_PROVIDER_ID,
    modelId(): string {
      return env.ELEVENLABS_MODEL?.trim() || DEFAULT_ELEVENLABS_MODEL;
    },
    credential(): string | null {
      return env.ELEVENLABS_API_KEY || env.ELEVEN_LABS_API_KEY || null;
    },
    requestUrl(voiceId: string): string {
      return `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream`;
    },
    headers(credential: string): Record<string, string> {
      return {
        Accept: 'audio/mpeg',
        'Content-Type': 'application/json',
        'xi-api-key': credential,
      };
    },
    fallbackVoiceId(): string | null {
      return env.ELEVENLABS_FALLBACK_VOICE_ID?.trim() || null;
    },
    costUsd(characters: number): number {
      return elevenLabsCharacterCostUsd(characters);
    },
  };
}
