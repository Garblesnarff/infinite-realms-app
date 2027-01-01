import { Check } from 'lucide-react';
import React from 'react';

import { HeroNameField } from './HeroNameField';
import { tableImageUrl } from './image-url';
import { TableImage } from './TableImage';

import type { StarterCharacterTemplate } from '@/hooks/use-starter-character-templates';

import { checkHeroName, heroEpithetName } from '@/data/hero-names';

const COUNT_WORDS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five'];

/** Helper under the row. Desktop does not say "tap"; a narrow screen still does. */
export const heroCountLine = (count: number, how: 'tap' | 'choose'): string => {
  const word = COUNT_WORDS[count] ?? String(count);
  if (count === 1) return 'One ready-made hero.';
  if (how === 'choose') return `${word} ready-made heroes. Choose your hero.`;
  return `${word} ready-made heroes. Tap a card to look at it.`;
};

/** #2354: "Play as" and "Start new session" stand side by side after a first game. */
export const PlayOrStartOver: React.FC<{ playName: string }> = ({ playName }) => (
  <p className="mt-2 text-sm">
    “Play as {playName}” lets you continue a game in progress. With none, it starts a new one.
    “Start new session” always makes a new game. Your old games are kept.
  </p>
);

export const HeroFan: React.FC<{
  templates: StarterCharacterTemplate[];
  disabled: boolean;
  signedIn: boolean;
  canStartFresh?: (template: StarterCharacterTemplate) => boolean;
  vitals: (template: StarterCharacterTemplate) => { hp: number; ac: number };
  onPlay: (template: StarterCharacterTemplate, fresh?: boolean, heroName?: string) => void;
  /** The hero and the name that the player chose before sign-in (#2344). Read once, at the mount. */
  chosen?: { id: string; name: string } | null;
}> = ({ templates, disabled, signedIn, canStartFresh, onPlay, vitals, chosen }) => {
  const [selectedId, setSelectedId] = React.useState(chosen?.id ?? templates[0]?.id);
  // #1741: the typed name, kept with the hero it was typed for.
  const [nameDraft, setNameDraft] = React.useState({
    id: chosen?.id ?? '',
    value: chosen?.name ?? '',
  });
  const buttons = React.useRef<Array<HTMLButtonElement | null>>([]);
  const selected = templates.find((template) => template.id === selectedId) ?? templates[0];
  if (!selected) return null;
  const heroName = nameDraft.id === selected.id ? nameDraft.value : '';
  const nameCheck = checkHeroName(heroName, selected.name);
  const chosenName = nameCheck.ok && heroName.trim() !== '' ? nameCheck.name : undefined;
  const playName = chosenName ?? selected.name;

  const move = (event: React.KeyboardEvent, index: number): void => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const delta = event.key === 'ArrowRight' ? 1 : -1;
    const next = (index + delta + templates.length) % templates.length;
    setSelectedId(templates[next].id);
    buttons.current[next]?.focus();
  };

  return (
    <div className="space-y-4">
      <p className="font-heading text-xs tracking-[0.18em] text-[#d5b070]">YOUR HERO</p>
      {/* Five columns from the lg breakpoint up, so every card is fully on the page
          inside the campaign column. No tilt and no overlap, which used to slice a card. */}
      <div
        role="group"
        aria-label="Choose your hero"
        className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5"
      >
        {templates.map((template, index) => {
          const image = tableImageUrl(template.cardImageUrl ?? template.portraitUrl, 360, 540);
          let preview: { hp: number; ac: number } | null = null;
          try {
            preview = vitals(template);
          } catch {
            /* A bad template must not hide the other heroes. */
          }
          const active = template.id === selected.id;
          return (
            <button
              key={template.id}
              ref={(node) => {
                buttons.current[index] = node;
              }}
              type="button"
              aria-pressed={active}
              tabIndex={active ? 0 : -1}
              aria-label={`Choose ${template.name}`}
              onClick={() => setSelectedId(template.id)}
              onKeyDown={(event) => move(event, index)}
              className="ir-action-card relative min-h-11 w-full min-w-0 overflow-hidden rounded-lg text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f6e3b8]"
            >
              <TableImage
                src={image}
                alt=""
                width={360}
                height={540}
                className="aspect-[2/3] w-full object-cover"
                fallback={
                  <span className="flex aspect-[2/3] items-center justify-center text-4xl">
                    {template.name.charAt(0)}
                  </span>
                }
              />
              {active && (
                // `aria-pressed` tells a screen reader the same.
                <span
                  aria-hidden="true"
                  className="absolute left-2 top-2 flex items-center gap-1 rounded-full bg-[#f6e3b8] px-2.5 py-1 text-sm font-bold text-[#2a1a0c] shadow"
                >
                  <Check className="h-4 w-4" />
                  Chosen
                </span>
              )}
              <span className="block p-2">
                <strong className="block">{template.name}</strong>
                <span className="block text-xs max-[699px]:text-sm">
                  {template.race} {template.class}
                </span>
                {template.tagline && (
                  <span className="block text-xs max-[699px]:text-sm">{template.tagline}</span>
                )}
                {preview && (
                  <span className="block text-xs max-[699px]:text-sm">
                    <abbr title="Health">HP</abbr> {preview.hp} ·{' '}
                    <abbr title="Armor Class">AC</abbr> {preview.ac}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
      <p className="text-center text-sm italic text-[#f1e6cb]">
        {templates.length === 1 ? (
          heroCountLine(1, 'choose')
        ) : (
          <>
            <span className="md:hidden">{heroCountLine(templates.length, 'tap')}</span>
            <span className="hidden md:inline">{heroCountLine(templates.length, 'choose')}</span>
          </>
        )}
      </p>
      <div className="ir-parchment rounded p-4">
        <h3 className="text-xl font-bold">
          {heroEpithetName(nameCheck.ok ? nameCheck.name : selected.name, selected.name)}
        </h3>
        <p>
          {selected.race} {selected.class} · Level {selected.level}
        </p>
        {selected.tagline && <p>{selected.tagline}</p>}
        <div className="mt-3">
          <HeroNameField
            hero={selected}
            value={heroName}
            onChange={(value) => setNameDraft({ id: selected.id, value })}
            disabled={disabled}
            check={nameCheck}
          />
        </div>
        <button
          type="button"
          className="ir-brass-btn ir-brass-sheen mt-3 min-h-11 w-full min-w-11 rounded px-4 sm:w-auto sm:whitespace-nowrap"
          disabled={disabled || !nameCheck.ok}
          onClick={() => onPlay(selected, false, chosenName)}
        >
          {signedIn ? `Play as ${playName}` : `Sign in to play as ${playName}`}
        </button>
        {signedIn && canStartFresh?.(selected) && (
          <button
            type="button"
            className="ml-2 min-h-11 px-3 underline"
            disabled={disabled || !nameCheck.ok}
            onClick={() => onPlay(selected, true, chosenName)}
          >
            Start new session
          </button>
        )}
        {signedIn && canStartFresh?.(selected) && <PlayOrStartOver playName={playName} />}
      </div>
    </div>
  );
};
