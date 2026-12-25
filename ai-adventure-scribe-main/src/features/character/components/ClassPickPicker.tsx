import React, { useState } from 'react';

import { LevelChoiceForm, type LevelPickerProps } from './LevelChoiceForm';
import {
  FIGHTING_STYLE_OPTIONS,
  type ClassPick,
  type OwedClassPick,
} from '../../../../shared/class-picks';
import { METAMAGIC_OPTION_LABELS } from '../../../../shared/limited-feature-counts';
import {
  ENGINE_METAMAGIC_LINES,
  isEngineMetamagic,
  METAMAGIC_OPTION_IDS,
} from '../../../../shared/metamagic-options';

interface Option {
  id: string;
  name: string;
  line?: string;
  /** The game does not have it: it is shown and cannot be picked. */
  locked?: boolean;
}

const sentence = (words: string): string => `${words[0].toUpperCase()}${words.slice(1)}.`;

/** A premade stores `sleight_of_hand`, the wizard `Sleight of Hand`. */
const skillName = (stored: string): string =>
  stored
    .split(/[_\s-]+/)
    .map((word) =>
      word.toLowerCase() === 'of' ? 'of' : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join(' ');

const optionsOf = (entry: OwedClassPick): Option[] => {
  if (entry.kind === 'expertise') {
    return entry.offer.map((skill) => ({ id: skill, name: skillName(skill) }));
  }
  if (entry.kind === 'metamagic') {
    return [
      ...entry.offer.map((id) => ({
        id,
        name: METAMAGIC_OPTION_LABELS[id],
        line: sentence(ENGINE_METAMAGIC_LINES[id]),
      })),
      ...METAMAGIC_OPTION_IDS.filter((id) => !isEngineMetamagic(id)).map((id) => ({
        id,
        name: METAMAGIC_OPTION_LABELS[id],
        locked: true,
      })),
    ];
  }
  return FIGHTING_STYLE_OPTIONS.filter(
    ({ id, classes }) => classes.includes(entry.className) && !entry.held.includes(id),
  ).map(({ id, name, line }) => ({ id, name, line, locked: !line }));
};

const INTRO: Record<OwedClassPick['kind'], string> = {
  'fighting-style': 'Your hero trains one way to fight. It works in each fight from now on.',
  expertise: 'Your hero becomes an expert: the proficiency bonus of the skill counts two times.',
  metamagic: 'Your hero learns to change spells in a fight. Each use costs sorcery points.',
};

const pickOf = (entry: OwedClassPick, picked: string[]): ClassPick => {
  const { level } = entry;
  if (entry.kind === 'fighting-style') return { kind: entry.kind, level, style: picked[0] };
  if (entry.kind === 'expertise') return { kind: entry.kind, level, skills: picked };
  return { kind: entry.kind, level, options: picked };
};

/** #2261: a fighting style, Expertise or Metamagic for a hero who levels into it. */
export const ClassPickPicker: React.FC<
  Omit<LevelPickerProps, 'level'> & { entry: OwedClassPick }
> = ({ entry, ...form }) => {
  const [picked, setPicked] = useState<string[]>([]);
  const options = optionsOf(entry);
  const count = entry.kind === 'fighting-style' ? 1 : entry.count;
  const names = options.filter(({ id }) => picked.includes(id)).map(({ name }) => name);
  const left = count - picked.length;
  const single = entry.kind === 'fighting-style';

  let confirmLabel = `Choose ${names.join(' and ')}`;
  if (picked.length === 0) confirmLabel = 'Pick one first';
  else if (left > 0) confirmLabel += `, keep ${left} for later`;

  const toggle = (id: string): void =>
    setPicked((now) => {
      if (single) return [id];
      return now.includes(id) ? now.filter((other) => other !== id) : [...now, id];
    });

  return (
    <LevelChoiceForm
      {...form}
      choice={picked.length > 0 ? pickOf(entry, picked) : null}
      confirmLabel={confirmLabel}
      resultLine={() => `You chose ${names.join(' and ')}.`}
    >
      <p className="text-sm text-foreground/90">
        {INTRO[entry.kind]}
        {count > 1 && ` Pick ${count}.`}
      </p>
      <ul className="mt-1">
        {options.map(({ id, name, line, locked }) => (
          <li key={id} className="border-t border-border/40 py-1 first:border-t-0">
            <label className={`flex min-h-11 items-center gap-3 ${locked ? '' : 'cursor-pointer'}`}>
              <input
                type={single ? 'radio' : 'checkbox'}
                name={entry.kind}
                className="h-5 w-5 shrink-0 accent-infinite-gold"
                checked={picked.includes(id)}
                disabled={locked || (!single && left <= 0 && !picked.includes(id))}
                onChange={() => toggle(id)}
              />
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-foreground">{name}</span>
                {line && <span className="block text-sm text-foreground/90">{line}</span>}
                {locked && (
                  <span className="block text-sm text-muted-foreground">
                    Not in the game yet. You cannot pick it now.
                  </span>
                )}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </LevelChoiceForm>
  );
};
