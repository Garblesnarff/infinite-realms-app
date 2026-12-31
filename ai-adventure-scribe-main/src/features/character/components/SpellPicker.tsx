import React, { useState } from 'react';

import { LevelChoiceForm, type LevelPickerProps } from './LevelChoiceForm';
import { spellLine } from '../../../../shared/spell-lines';

import type { SpellOffer } from '../../../../shared/level-up-choices';

import { FightMark, FightMarkLine } from '@/components/spells/FightMark';
import { Input } from '@/components/ui/input';
import { getSpellById } from '@/utils/spell-lookup';

const facts = (name: string): string => {
  const spell = getSpellById(name, false);
  if (!spell) return '';
  return [
    spell.school,
    spell.casting_time,
    spell.range_text,
    spell.concentration && 'concentration',
    spell.ritual && 'ritual',
  ]
    .filter(Boolean)
    .join(' · ');
};

/** Name, one line and the facts of a spell: what a player reads to choose it. */
export const SpellSummary: React.FC<{ name: string }> = ({ name }) => (
  <span className="min-w-0">
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-foreground">
      <span>{name}</span> <FightMark spell={getSpellById(name, false)} />
    </span>
    <span className="block text-sm text-foreground/90">
      {spellLine(name, getSpellById(name, false)?.description)}
    </span>
    <span className="block text-xs text-muted-foreground">{facts(name)}</span>
  </span>
);

export const FullSpellRule: React.FC<{ name: string; className?: string }> = ({
  name,
  className = '',
}) => (
  <details className={`text-foreground/90 ${className}`}>
    <summary className="flex min-h-11 cursor-pointer items-center text-xs underline">
      Full rule: {name}
    </summary>
    <p className="whitespace-pre-line pb-2 text-sm">{getSpellById(name)?.description}</p>
  </details>
);

const SpellRow: React.FC<{
  spell: SpellOffer;
  picked: boolean;
  full: boolean;
  onToggle: () => void;
}> = ({ spell, picked, full, onToggle }) => (
  <li className="border-t border-border/40 py-1 first:border-t-0">
    <label className="flex min-h-11 cursor-pointer items-center gap-3">
      <input
        type="checkbox"
        className="h-5 w-5 shrink-0 accent-infinite-gold"
        checked={picked}
        disabled={full && !picked}
        onChange={onToggle}
      />
      <SpellSummary name={spell.name} />
    </label>
    <FullSpellRule name={spell.name} className="pl-8" />
  </li>
);

/** #2232: the cantrips or spells a level gives. The player can take some now and the rest later. */
export const SpellPicker: React.FC<
  LevelPickerProps & {
    kind: 'cantrips' | 'spells';
    count: number;
    offer: SpellOffer[];
    otherLists?: boolean;
  }
> = ({ level, kind, count, offer, otherLists, ...form }) => {
  const [picked, setPicked] = useState<SpellOffer[]>([]);
  const [search, setSearch] = useState('');
  const full = picked.length >= count;
  const noun = kind === 'cantrips' ? 'cantrip' : 'spell';
  const wanted = search.trim().toLowerCase();
  const found = offer.filter((spell) => spell.name.toLowerCase().includes(wanted));
  const levels = [...new Set(found.map((spell) => spell.level))];

  const toggle = (spell: SpellOffer): void =>
    setPicked((now) =>
      now.some(({ id }) => id === spell.id)
        ? now.filter(({ id }) => id !== spell.id)
        : [...now, spell],
    );
  const names = picked.map((spell) => spell.name).join(', ');

  // The button says what it does with the picks, and what happens to the open ones.
  const left = count - picked.length;
  let confirmLabel = `Learn ${picked.length <= 2 ? picked.map((spell) => spell.name).join(' and ') : `these ${picked.length} ${noun}s`}`;
  if (picked.length === 0) confirmLabel = `Pick a ${noun} first`;
  else if (left > 0) confirmLabel += `, keep ${left} for later`;

  const rows = (spells: SpellOffer[]): React.ReactNode => (
    <ul>
      {spells.map((spell) => (
        <SpellRow
          key={spell.id}
          spell={spell}
          picked={picked.some(({ id }) => id === spell.id)}
          full={full}
          onToggle={() => toggle(spell)}
        />
      ))}
    </ul>
  );

  return (
    <LevelChoiceForm
      {...form}
      choice={picked.length > 0 ? { kind, level, spellIds: picked.map(({ id }) => id) } : null}
      confirmLabel={confirmLabel}
      resultLine={() => `You learned ${names}.`}
    >
      <p className="text-sm text-foreground/90">
        {kind === 'cantrips'
          ? 'A cantrip is a small spell that your hero can cast at any time, as often as you want.'
          : 'These are the spells of your class that your hero is strong enough to cast.'}
        {count > 1 && ' You can take some now and the others later.'}
      </p>
      {otherLists && (
        <p className="mt-2 text-sm text-muted-foreground">
          The rules also let a bard take some of these from the lists of other classes. This part is
          not in the game yet.
        </p>
      )}
      <Input
        type="search"
        aria-label={`Find a ${noun} by name`}
        placeholder={`Find a ${noun} by name`}
        className="mt-2 min-h-11"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      {found.length > 0 && <FightMarkLine className="mt-2 text-sm" />}
      {found.length === 0 && (
        <p className="mt-2 text-sm text-muted-foreground">No {noun} has that name.</p>
      )}
      {kind === 'cantrips'
        ? rows(found)
        : levels.map((spellLevel) => {
            const spells = found.filter((spell) => spell.level === spellLevel);
            return (
              <details
                key={`${spellLevel}-${wanted === '' ? 'all' : 'found'}`}
                open={wanted !== '' || levels.length === 1}
                className="mt-2 rounded-lg border border-border/60 px-3"
              >
                <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
                  Level {spellLevel} spells ({spells.length})
                </summary>
                {rows(spells)}
              </details>
            );
          })}
      <p role="status" className="mt-2 text-sm font-semibold text-foreground">
        Picked {picked.length} of {count}
        {names && `: ${names}`}
      </p>
      {full && (
        <p className="text-sm text-muted-foreground">To change a pick, clear its box first.</p>
      )}
    </LevelChoiceForm>
  );
};
