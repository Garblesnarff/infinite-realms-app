/**
 * Voice mode store
 *
 * Which voice the player gets, shared by VoiceAudioService (non-React) and the
 * player UI (via useVoiceModeStatus). Persistence:
 * - mode ("premium" | "standard"): localStorage, JSON-encoded like useLocalStorage.
 *   A missing key stays Premium for the audio service and its tests. The player
 *   shell calls ensureFreeNarrationDefault(), which writes Standard when the key
 *   is absent, so a first Listen uses in-browser Kokoro and does not bill.
 *   "Off" is the existing 'progressive-voice-enabled' flag, not a third mode.
 * - premium fallback (429/503 switched this session to Standard): sessionStorage.
 * - standard engine (device check result): localStorage, remembered per device.
 */

import logger from '@/lib/logger';

export type VoiceMode = 'premium' | 'standard';
export type PremiumFallbackReason = 'quota' | 'unavailable';
export type StandardEngine = 'kokoro' | 'speech-synthesis';

export interface StandardVoiceDownload {
  state: 'idle' | 'loading' | 'ready' | 'error';
  loaded: number;
  total: number;
}

export interface VoiceModeStatus {
  mode: VoiceMode;
  fallbackReason: PremiumFallbackReason | null;
  fallbackNoticeDismissed: boolean;
  standardEngine: StandardEngine | null;
  download: StandardVoiceDownload;
  /** This tab cannot run Kokoro. Not stored: the next load may try again. */
  kokoroUnavailable: boolean;
}

/** What VoiceStatusAlerts tells the player when premium falls back (quota vs outage). */
export const PREMIUM_FALLBACK_MESSAGES: Record<PremiumFallbackReason, string> = {
  quota: 'Premium voice is used up for now — using Standard voice',
  unavailable: 'Premium voice is unavailable right now — using Standard voice',
};

export const VOICE_MODE_KEY = 'progressive-voice-mode';
export const STANDARD_ENGINE_KEY = 'progressive-voice-standard-engine';
export const PREMIUM_FALLBACK_KEY = 'progressive-voice-premium-fallback';
export const FALLBACK_NOTICE_DISMISSED_KEY = 'progressive-voice-fallback-notice-dismissed';
export const NARRATION_ENABLED_KEY = 'progressive-voice-enabled';
export const NARRATION_OFF_EVENT = 'progressive-voice-off';
export const AI_VOICE_NOTICE_KEY = 'progressive-voice-ai-notice-dismissed';
export const AI_NOTICE_DISMISS_EVENT = 'progressive-voice-ai-notice-dismiss';

function read(storage: 'localStorage' | 'sessionStorage', key: string): unknown {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window[storage].getItem(key);
    return raw === null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}

function write(storage: 'localStorage' | 'sessionStorage', key: string, value: unknown): void {
  try {
    if (typeof window === 'undefined') return;
    if (value === null) {
      window[storage].removeItem(key);
    } else {
      window[storage].setItem(key, JSON.stringify(value));
    }
  } catch (error) {
    logger.warn(`Error writing ${storage} key "${key}":`, error);
  }
}

function loadStatus(): VoiceModeStatus {
  const mode = read('localStorage', VOICE_MODE_KEY);
  const fallback = read('sessionStorage', PREMIUM_FALLBACK_KEY);
  const engine = read('localStorage', STANDARD_ENGINE_KEY);
  return {
    mode: mode === 'standard' ? 'standard' : 'premium',
    fallbackReason: fallback === 'quota' || fallback === 'unavailable' ? fallback : null,
    fallbackNoticeDismissed: read('sessionStorage', FALLBACK_NOTICE_DISMISSED_KEY) === true,
    standardEngine: engine === 'kokoro' || engine === 'speech-synthesis' ? engine : null,
    download: { state: 'idle', loaded: 0, total: 0 },
    kokoroUnavailable: false,
  };
}

let status: VoiceModeStatus = loadStatus();
const listeners = new Set<() => void>();

function update(patch: Partial<VoiceModeStatus>): void {
  status = { ...status, ...patch };
  listeners.forEach((listener) => listener());
}

export function subscribeVoiceMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getVoiceModeStatus(): VoiceModeStatus {
  return status;
}

/** Re-read persisted state. Tests use this after clearing storage. */
export function reloadVoiceModeStatus(): void {
  update(loadStatus());
}

/**
 * Picking a mode explicitly clears any session fallback: choosing Premium again
 * means "try premium", and a later 429/503 will fall back (and notify) again.
 */
export function setVoiceMode(mode: VoiceMode): void {
  write('localStorage', VOICE_MODE_KEY, mode);
  write('sessionStorage', PREMIUM_FALLBACK_KEY, null);
  write('sessionStorage', FALLBACK_NOTICE_DISMISSED_KEY, null);
  update({ mode, fallbackReason: null, fallbackNoticeDismissed: false });
}

/**
 * Player shell only. A browser with no saved mode gets Standard (Kokoro, $0).
 * An explicit premium or standard choice is left alone. Callers that never
 * mount the shell, including the premium fallback tests, keep Premium.
 */
export function ensureFreeNarrationDefault(): void {
  try {
    if (typeof window === 'undefined') return;
    if (window.localStorage.getItem(VOICE_MODE_KEY) !== null) return;
    setVoiceMode('standard');
  } catch (error) {
    logger.warn('Could not select the free narration default:', error);
  }
}

/** True when segments should come from the Standard voice right now. */
export function isStandardVoiceActive(): boolean {
  return status.mode === 'standard' || status.fallbackReason !== null;
}

/** Returns true only for the call that switched the session over. */
export function activatePremiumFallback(reason: PremiumFallbackReason): boolean {
  if (status.fallbackReason !== null) return false;
  write('sessionStorage', PREMIUM_FALLBACK_KEY, reason);
  update({ fallbackReason: reason });
  logger.warn(`🔁 Premium voice ${reason}; switching this session to Standard voice`);
  return true;
}

export function dismissFallbackNotice(): void {
  write('sessionStorage', FALLBACK_NOTICE_DISMISSED_KEY, true);
  update({ fallbackNoticeDismissed: true });
}

export function setStandardEngine(engine: StandardEngine): void {
  write('localStorage', STANDARD_ENGINE_KEY, engine);
  update({ standardEngine: engine });
}

export function setStandardVoiceDownload(download: StandardVoiceDownload): void {
  update({ download });
}

export function setKokoroUnavailable(unavailable: boolean): void {
  update({ kokoroUnavailable: unavailable });
}

/** Same encoding as useLocalStorage booleans ('1' / '0'), plus a same-tab event. */
export function turnNarrationOff(): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(NARRATION_ENABLED_KEY, '0');
    window.dispatchEvent(new Event(NARRATION_OFF_EVENT));
  } catch (error) {
    logger.warn('Could not turn narration off:', error);
  }
}

export function isAiVoiceNoticeDismissed(): boolean {
  try {
    return (
      typeof window !== 'undefined' && window.localStorage.getItem(AI_VOICE_NOTICE_KEY) === '1'
    );
  } catch {
    return false;
  }
}

export function dismissAiVoiceNotice(): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(AI_VOICE_NOTICE_KEY, '1');
    window.dispatchEvent(new Event(AI_NOTICE_DISMISS_EVENT));
  } catch (error) {
    logger.warn('Could not dismiss the AI voice notice:', error);
  }
}
