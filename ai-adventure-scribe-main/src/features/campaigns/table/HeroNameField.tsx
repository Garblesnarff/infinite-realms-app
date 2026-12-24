import React from 'react';

import type { HeroNameCheck } from '@/data/hero-names';

import { HERO_NAME_MAX_LENGTH, heroEpithetName, suggestHeroNames } from '@/data/hero-names';

/**
 * Opaque field colours. The placeholder sits on this background, not on the
 * parchment or the dark card behind the control, so the contrast stays above
 * WCAG AA (4.5:1) wherever the field is mounted.
 * #1a120c on #e7d7b4 is about 13:1. Typed text #f6efe0 is about 16:1.
 */
export const HERO_NAME_FIELD_COLORS = {
  background: '#1a120c',
  text: '#f6efe0',
  placeholder: '#e7d7b4',
} as const;

/** #1741: the name field at hero choice, with three suggested names. */
export const HeroNameField: React.FC<{
  hero: { id: string; name: string; race: string };
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  check: HeroNameCheck;
}> = ({ hero, value, onChange, disabled = false, check }) => {
  const suggestions = React.useMemo(() => suggestHeroNames(hero), [hero]);
  const inputId = `hero-name-${hero.id}`;
  const errorId = `${inputId}-error`;
  const hintId = `${inputId}-hint`;
  const shown = check.ok && value.trim() !== '' ? heroEpithetName(check.name, hero.name) : null;

  return (
    <div className="space-y-2 text-left">
      <label htmlFor={inputId} className="block text-sm font-semibold">
        Name your hero
      </label>
      <input
        id={inputId}
        type="text"
        value={value}
        maxLength={HERO_NAME_MAX_LENGTH}
        disabled={disabled}
        placeholder="Type a new name"
        aria-invalid={!check.ok}
        aria-describedby={check.ok ? hintId : `${hintId} ${errorId}`}
        onChange={(event) => onChange(event.target.value)}
        style={{
          backgroundColor: HERO_NAME_FIELD_COLORS.background,
          color: HERO_NAME_FIELD_COLORS.text,
        }}
        className="w-full min-h-11 rounded border border-white/20 px-3 placeholder:text-[#e7d7b4]"
      />
      {/* A line, not the placeholder: a placeholder cannot wrap, so a phone cut a long name (#2136). */}
      <p id={hintId} className="text-sm [overflow-wrap:anywhere]">
        Leave empty to keep &quot;{hero.name}&quot;.
      </p>
      <div className="flex flex-wrap gap-2" aria-label="Suggested names">
        {suggestions.map((name) => (
          <button
            key={name}
            type="button"
            disabled={disabled}
            onClick={() => onChange(name)}
            className="min-h-11 rounded-full border border-white/20 px-3 text-sm"
          >
            {name}
          </button>
        ))}
      </div>
      {!check.ok && (
        <p id={errorId} role="alert" className="text-sm text-red-300">
          {check.message}
        </p>
      )}
      {shown && <p className="text-sm italic">Playing as {shown}</p>}
    </div>
  );
};
