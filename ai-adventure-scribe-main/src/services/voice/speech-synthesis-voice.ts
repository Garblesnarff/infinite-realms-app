/**
 * Standard voice on devices too slow for Kokoro: window.speechSynthesis.
 *
 * speechSynthesis speaks directly and cannot hand back a blob, so these
 * segments carry no audioUrl. use-voice-processing speaks them in order in
 * place of playAudioSegment; the HTMLAudioElement path is untouched.
 */

import { type VoiceSegment, hashCharacterName } from '../voice-routing';
import { readNarrationSpeed } from './narration-speed';
import { isPremiumVoiceFallbackActive } from './voice-mode-store';
import { VOICE_PREPARE_TIMEOUT_MESSAGE, VOICE_START_TIMEOUT_MS } from './voice-prepare';

export function hasSpeechSynthesis(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof window.SpeechSynthesisUtterance === 'function'
  );
}

/** Same category -> same browser voice, from whatever English voices exist. */
function pickVoice(category: string, localOnly = false): SpeechSynthesisVoice | undefined {
  const voices = window.speechSynthesis
    .getVoices()
    .filter(
      (voice) => voice.lang.toLowerCase().startsWith('en') && (!localOnly || voice.localService),
    );
  if (voices.length === 0) return undefined;
  return voices[hashCharacterName(category) % voices.length];
}

export function canUseLocalPremiumFallback(): boolean {
  return (
    isPremiumVoiceFallbackActive() &&
    hasSpeechSynthesis() &&
    pickVoice('narrator', true) !== undefined
  );
}

export function speakSegment(
  segment: VoiceSegment,
  signal?: AbortSignal,
  onStart?: () => void,
): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  if (!hasSpeechSynthesis()) return Promise.reject(new Error('Browser voice is unavailable'));

  return new Promise<void>((resolve, reject) => {
    const utterance = new SpeechSynthesisUtterance(segment.text);
    utterance.rate = readNarrationSpeed();
    if (segment.volume !== undefined) utterance.volume = segment.volume;
    const voice = pickVoice(segment.voiceCategory ?? 'narrator', segment.localSpeechOnly);
    if (segment.localSpeechOnly && !voice) {
      reject(new Error('The local browser voice is unavailable'));
      return;
    }
    if (voice) utterance.voice = voice;

    const cleanup = (): void => {
      clearTimeout(startTimer);
      signal?.removeEventListener('abort', onAbort);
      utterance.onstart = null;
      utterance.onend = null;
      utterance.onerror = null;
    };
    const finish = (): void => {
      cleanup();
      resolve();
    };
    const onAbort = (): void => {
      window.speechSynthesis.cancel();
      finish();
    };

    utterance.onstart = () => {
      clearTimeout(startTimer);
      if (!signal?.aborted) onStart?.();
    };
    utterance.onend = finish;
    utterance.onerror = (event) => {
      cleanup();
      if (signal?.aborted) resolve();
      else reject(new Error(`Browser voice could not play: ${event.error}`));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const startTimer = setTimeout(() => {
      cleanup();
      window.speechSynthesis.cancel();
      reject(new Error(VOICE_PREPARE_TIMEOUT_MESSAGE));
    }, VOICE_START_TIMEOUT_MS);
    // cancel() keeps a pause, and a paused browser voice takes a new line without a sound (#1941).
    if (window.speechSynthesis.paused) window.speechSynthesis.resume();
    window.speechSynthesis.speak(utterance);
  });
}
