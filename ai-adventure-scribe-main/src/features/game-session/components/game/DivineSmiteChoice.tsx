import type { ReactElement } from 'react';

export function DivineSmiteChoice({
  slotLevels,
  disabled,
  onChoose,
}: {
  slotLevels: readonly number[];
  disabled?: boolean;
  onChoose: (slotLevel?: number) => void;
}): ReactElement {
  return (
    <fieldset className="flex flex-wrap items-center gap-2 px-3 py-2" disabled={disabled}>
      <legend className="px-3 text-sm font-medium">Hit confirmed. Use Divine Smite?</legend>
      {slotLevels.map((level) => (
        <button
          key={level}
          type="button"
          className="min-h-11 min-w-11 rounded border px-3 focus-visible:outline focus-visible:outline-2"
          onClick={() => onChoose(level)}
        >
          Level {level} slot
        </button>
      ))}
      <button
        type="button"
        className="min-h-11 min-w-11 rounded border px-3 focus-visible:outline focus-visible:outline-2"
        onClick={() => onChoose()}
      >
        No smite
      </button>
    </fieldset>
  );
}
