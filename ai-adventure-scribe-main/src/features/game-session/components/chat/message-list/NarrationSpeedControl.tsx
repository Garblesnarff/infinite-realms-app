import type { JSX } from 'react';

import { NARRATION_SPEEDS } from '@/features/settings/table-settings';
import { useTableSettings } from '@/features/settings/useTableSettings';

/**
 * The three narration speeds, on the DM voice row. Same Table setting the
 * settings sheet writes, and the same value playback reads.
 */
export function NarrationSpeedControl(): JSX.Element {
  const { settings, updateSettings } = useTableSettings();

  return (
    <div role="radiogroup" aria-label="Narration speed" className="flex gap-1">
      {NARRATION_SPEEDS.map((value) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={settings.narrationSpeed === value}
          onClick={() => updateSettings({ narrationSpeed: value })}
          className={`min-h-8 max-[699px]:min-h-11 rounded border px-1.5 text-xs [body.ir-table-look_&]:!text-[#2a1a0c] ${
            settings.narrationSpeed === value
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
