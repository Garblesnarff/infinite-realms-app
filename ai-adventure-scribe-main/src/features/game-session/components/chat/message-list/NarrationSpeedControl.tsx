import { useEffect, useState, type JSX } from 'react';

import { NARRATION_SPEEDS } from '@/features/settings/table-settings';
import {
  VOICE_RATE_KEY,
  readVoiceRate,
  writeVoiceNumber,
} from '@/features/settings/voice-preferences';

/**
 * The three narration speeds, on the DM voice row. Same key the audio element
 * and speech synthesis read at play time, and the same three rates as Table settings.
 */
export function NarrationSpeedControl(): JSX.Element {
  const [speed, setSpeed] = useState(() => readVoiceRate());

  useEffect(() => {
    const onStorage = (event: StorageEvent): void => {
      if (event.key === VOICE_RATE_KEY) setSpeed(readVoiceRate());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  return (
    <div role="radiogroup" aria-label="Narration speed" className="flex gap-1">
      {NARRATION_SPEEDS.map((value) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={speed === value}
          onClick={() => {
            writeVoiceNumber(VOICE_RATE_KEY, value);
            setSpeed(value);
          }}
          className={`min-h-8 rounded border px-1.5 text-xs [body.ir-table-look_&]:!text-[#2a1a0c] ${
            speed === value
              ? 'border-infinite-gold text-infinite-gold'
              : 'border-white/20 text-white/70'
          }`}
        >
          {value}×
        </button>
      ))}
    </div>
  );
}
