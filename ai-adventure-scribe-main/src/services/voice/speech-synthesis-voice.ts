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

import type { LiveSound } from './live-sound';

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

/**
 * Speaks one line. A browser voice takes its volume when it starts, so a line that is being spoken
 * starts again when the player turns the sound off (silent then) or on (#1941).
 */
export function speakSegment(
  segment: VoiceSegment,
  signal?: AbortSignal,
  onStart?: () => void,
  sound?: LiveSound,
): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  if (!hasSpeechSynthesis()) return Promise.reject(new Error('Browser voice is unavailable'));

  return new Promise<void>((resolve, reject) => {
    const voice = pickVoice(segment.voiceCategory ?? 'narrator', segment.localSpeechOnly);
    if (segment.localSpeechOnly && !voice) {
      reject(new Error('The local browser voice is unavailable'));
      return;
    }

    let utterance: SpeechSynthesisUtterance | null = null;
    let startTimer: ReturnType<typeof setTimeout> | undefined;
    let started = false;
    const letGo = (): void => {
      clearTimeout(startTimer);
      if (!utterance) return;
      utterance.onstart = null;
      utterance.onend = null;
      utterance.onerror = null;
    };
    const cleanup = (): void => {
      letGo();
      signal?.removeEventListener('abort', onAbort);
      stopListening?.();
    };
    const finish = (): void => {
      cleanup();
      resolve();
    };
    const onAbort = (): void => {
      window.speechSynthesis.cancel();
      finish();
    };
    const waitForStart = (): void => {
      startTimer = setTimeout(() => {
        // A line that starts again while the player holds the pause waits with him.
        if (started && window.speechSynthesis.paused) {
          waitForStart();
          return;
        }
        cleanup();
        window.speechSynthesis.cancel();
        reject(new Error(VOICE_PREPARE_TIMEOUT_MESSAGE));
      }, VOICE_START_TIMEOUT_MS);
    };
    const speak = (): void => {
      utterance = new SpeechSynthesisUtterance(segment.text);
      utterance.rate = readNarrationSpeed();
      if (sound) utterance.volume = sound.level();
      if (voice) utterance.voice = voice;
      utterance.onstart = () => {
        clearTimeout(startTimer);
        if (!started && !signal?.aborted) onStart?.();
        started = true;
      };
      utterance.onend = finish;
      utterance.onerror = (event) => {
        cleanup();
        if (signal?.aborted) resolve();
        else reject(new Error(`Browser voice could not play: ${event.error}`));
      };
      waitForStart();
      window.speechSynthesis.speak(utterance);
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    const stopListening = sound?.onSwitch(() => {
      letGo();
      window.speechSynthesis.cancel();
      speak();
    });
    // cancel() keeps a pause, and a paused browser voice takes a new line without a sound (#1941).
    if (window.speechSynthesis.paused) window.speechSynthesis.resume();
    speak();
  });
}
