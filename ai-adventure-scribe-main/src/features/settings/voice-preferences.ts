import { readNarrationSpeed } from '@/services/voice/narration-speed';

/** Same key `useVoiceAudioControl` already reads for the audio element's volume. */
export const VOICE_VOLUME_KEY = 'progressive-voice-volume';

/**
 * Old speed key. Narration speed now lives on the Table setting `narrationSpeed`.
 * Kept so a reader can see why nothing writes it anymore.
 */
export const VOICE_RATE_KEY = 'progressive-voice-rate';

/** Writes a number the voice hook already understands, and tells same-tab listeners. */
export const writeVoiceNumber = (key: string, value: number): void => {
  try {
    const next = JSON.stringify(value);
    window.localStorage.setItem(key, next);
    window.dispatchEvent(
      new StorageEvent('storage', { key, newValue: next, storageArea: window.localStorage }),
    );
  } catch {
    // Storage is blocked: the next play keeps the last rate or volume it read.
  }
};

/** Playback rate. The audio element and speech synthesis both read the Table setting. */
export const readVoiceRate = (): number => readNarrationSpeed();
