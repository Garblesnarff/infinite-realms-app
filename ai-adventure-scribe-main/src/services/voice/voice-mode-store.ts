/**
 * Voice mode store
 *
 * Which voice the player gets, shared by VoiceAudioService (non-React) and the
 * player UI (via useVoiceModeStatus). Persistence:
 * - mode ("premium" | "standard"): localStorage, JSON-encoded like useLocalStorage.
 *   A missing key is Premium until the player shell reports the account plan.
 *   Legend (and the other paid plans) then stay on Premium. Every other account,
 *   and a guest whose plan was never reported, uses Standard even if a premium
 *   value was saved.
 * - premium fallback (429/503 switched this session to Standard): sessionStorage.
 * - standard engine (device check result): localStorage, remembered per device.
 */

import { planDefaultsToPremiumVoice } from '../../../shared/plan-features';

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
  /** A premium failure wants the Standard voice, but the player has not accepted the download (#1923). */
  standardConsentPending: boolean;
  /** The player pressed "Not now" on the AI-voice notice in this tab session (#1941). */
  noticeDeclined: boolean;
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
export const AI_VOICE_NOTICE_KEY = 'progressive-voice-ai-notice-dismissed';
/** sessionStorage: "Not now" lasts for this tab session only. "OK" is AI_VOICE_NOTICE_KEY, kept for good. */
export const AI_NOTICE_DECLINED_KEY = 'progressive-voice-ai-notice-declined';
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
    standardConsentPending: false,
    noticeDeclined: read('sessionStorage', AI_NOTICE_DECLINED_KEY) === true,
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
  premiumRetryAt = 0;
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
  premiumRetryAt = 0;
  update({ mode, fallbackReason: null, fallbackNoticeDismissed: false });
}

/**
 * undefined: no account has been reported (a guest, or auth has not loaded).
 * null: the shell is mounted and the plan is not loaded yet.
 * Both stay on Standard and do not bill. Only a paid plan stays on Premium.
 */
let accountPlan: string | null | undefined = undefined;

/**
 * The player shell reports the plan from shared/plan-features.
 *
 * #1941: auto-play used to store 'standard' for a free account, and no screen offers that
 * choice. A paid plan drops it, so an upgraded player hears the premium voice. No listener is
 * notified: VoiceProvider reports the plan while it renders.
 */
export function setNarrationAccountPlan(plan: string | null | undefined): void {
  accountPlan = plan;
  if (status.mode === 'standard' && planDefaultsToPremiumVoice(plan)) {
    write('localStorage', VOICE_MODE_KEY, null);
    status = { ...status, mode: 'premium' };
  }
}

/**
 * After a premium call fails (any 4xx, 5xx, timeout or network error, #1923), premium is
 * skipped for this long and every line plays on Standard. Then the next line tries premium
 * again. Held in memory only, so a new page load tries premium at once.
 */
export const PREMIUM_RETRY_AFTER_FAILURE_MS = 5 * 60_000;
let premiumRetryAt = 0;

/** A premium call failed: use Standard for the next PREMIUM_RETRY_AFTER_FAILURE_MS. */
export function markPremiumFailed(): void {
  premiumRetryAt = Date.now() + PREMIUM_RETRY_AFTER_FAILURE_MS;
  logger.warn('Premium voice failed; using Standard voice until the retry window ends');
}

/** True when segments should come from the Standard voice right now. */
export function isPremiumVoiceFallbackActive(): boolean {
  return (
    status.mode === 'premium' &&
    planDefaultsToPremiumVoice(accountPlan) &&
    (status.fallbackReason !== null || Date.now() < premiumRetryAt)
  );
}

export function isStandardVoiceActive(): boolean {
  if (status.fallbackReason !== null) return true;
  if (Date.now() < premiumRetryAt) return true;
  if (status.mode === 'standard') return true;
  if (!planDefaultsToPremiumVoice(accountPlan)) return true;
  return false;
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

export function removeLegacyNarrationSetting(): void {
  try {
    window.localStorage.removeItem(NARRATION_ENABLED_KEY);
  } catch (error) {
    logger.warn('Could not remove the old narration setting:', error);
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

/**
 * What to run once the player presses OK: the Listen or Preview that opened the notice, so the
 * line plays with no second click (#1941). Set by the code that asks for the notice.
 */
let consentResume: (() => void) | null = null;

/** The latest play request, run by OK if a download notice is asked for before then. */
export function setStandardConsentResume(resume: (() => void) | null): void {
  consentResume = resume;
}

export function clearStandardConsentResume(resume: () => void): void {
  if (consentResume !== resume) return;
  consentResume = null;
  if (status.standardConsentPending) update({ standardConsentPending: false });
}

/**
 * Accept the AI-voice notice and replay the request that opened it.
 */
export function dismissAiVoiceNotice(): void {
  const resume = status.standardConsentPending ? consentResume : null;
  consentResume = null;
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(AI_VOICE_NOTICE_KEY, '1');
    window.dispatchEvent(new Event(AI_NOTICE_DISMISS_EVENT));
  } catch (error) {
    logger.warn('Could not dismiss the AI voice notice:', error);
  }
  // OK ends a "Not now".
  write('sessionStorage', AI_NOTICE_DECLINED_KEY, null);
  if (status.standardConsentPending || status.noticeDeclined) {
    update({ standardConsentPending: false, noticeDeclined: false });
  }
  // After the state above, so the replayed request finds the gate open.
  if (resume) setTimeout(resume, 0);
}

/**
 * "Not now": no download in this tab session. Stored for the session only, so a new session
 * shows the notice again, and nothing is stored for good (#1941). The next Listen or Preview
 * shows the notice again (needsStandardVoiceConsent).
 */
export function declineAiVoiceNotice(): void {
  consentResume = null;
  write('sessionStorage', AI_NOTICE_DECLINED_KEY, true);
  update({ noticeDeclined: true, standardConsentPending: false });
}

export function isAiVoiceNoticeDeclined(): boolean {
  return status.noticeDeclined;
}

/**
 * True when the Standard voice would start the ~90 MB download before the player accepted the
 * AI-voice notice (#1923, #1941). The notice is accepted by OK. Before then it can be required
 * when:
 * - the account defaults to premium, so the notice was hidden until a line needed it;
 * - the player pressed "Not now" in this session;
 * - an explicit Listen or Preview requests the notice before starting playback.
 * A model already on this device needs no download, so it needs no consent.
 */
export function needsStandardVoiceConsent(options?: { previewClick?: boolean }): boolean {
  if (isAiVoiceNoticeDismissed()) return false;
  if (status.standardEngine !== null || status.download.state === 'ready') return false;
  return (
    status.standardConsentPending ||
    status.noticeDeclined ||
    planDefaultsToPremiumVoice(accountPlan) ||
    options?.previewClick === true
  );
}

/** Show the AI-voice notice: a line wanted the Standard voice and the download is not accepted. */
export function requestStandardVoiceConsent(resume?: () => void): void {
  if (resume) consentResume = resume;
  if (!status.standardConsentPending) update({ standardConsentPending: true });
}
