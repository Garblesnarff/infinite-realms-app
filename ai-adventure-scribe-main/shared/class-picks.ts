/**
 * Fighting Style, Expertise and Metamagic (2014 SRD 5.1): what a hero's class levels owe (#2261).
 * Each class counts with its own levels, so a hero with two classes owes the picks of both.
 */
import { hasFightingStyle, normalizeFightingStyle, type FightingStyleId } from './fighting-style';
import {
  ENGINE_METAMAGIC_IDS,
  metamagicOptionCap,
  type EngineMetamagicId,
} from './metamagic-options';

export interface ClassLevel {
  className: string;
  level: number;
}

/** The styles of each class. One without a `line` is not in the game, and cannot be picked. */
export const FIGHTING_STYLE_OPTIONS: readonly {
  id: FightingStyleId | 'protection' | 'two_weapon_fighting';
  name: string;
  classes: readonly string[];
  line?: string;
}[] = [
  {
    id: 'archery',
    name: 'Archery',
    classes: ['Fighter', 'Ranger'],
    line: '+2 to attack rolls with a bow, crossbow or other ranged weapon.',
  },
  {
    id: 'defense',
    name: 'Defense',
    classes: ['Fighter', 'Paladin', 'Ranger'],
    line: '+1 to your armor class while you wear armor.',
  },
  {
    id: 'dueling',
    name: 'Dueling',
    classes: ['Fighter', 'Paladin', 'Ranger'],
    line: '+2 damage with a melee weapon in one hand and no other weapon. A shield is fine.',
  },
  {
    id: 'great_weapon_fighting',
    name: 'Great Weapon Fighting',
    classes: ['Fighter', 'Paladin'],
    line: 'With a weapon in two hands, each damage die that shows 1 or 2 is rolled again.',
  },
  { id: 'protection', name: 'Protection', classes: ['Fighter', 'Paladin'] },
  { id: 'two_weapon_fighting', name: 'Two-Weapon Fighting', classes: ['Fighter', 'Ranger'] },
];

/** The class levels that give a pick, one entry for each pick. */
const FIGHTING_STYLE_LEVELS: Record<string, number[]> = { Fighter: [1], Paladin: [2], Ranger: [2] };
const EXPERTISE_LEVELS: Record<string, number[]> = { Rogue: [1, 1, 6, 6], Bard: [3, 3, 10, 10] };

/** Whether this class level gives a Fighting Style or Expertise. Metamagic levels give a spell too. */
export const levelGivesClassPick = (className: string, level: number): boolean =>
  [FIGHTING_STYLE_LEVELS, EXPERTISE_LEVELS].some((table) => table[className]?.includes(level));

export type OwedClassPick =
  | { kind: 'fighting-style'; level: number; className: string; held: string[] }
  /** `offer` is what the hero may pick from. */
  | { kind: 'expertise'; level: number; count: number; offer: string[] }
  | { kind: 'metamagic'; level: number; count: number; offer: EngineMetamagicId[] };

export type ClassPick =
  | { kind: 'fighting-style'; level: number; style: string }
  | { kind: 'expertise'; level: number; skills: string[] }
  | { kind: 'metamagic'; level: number; options: string[] };

export interface ClassPickHero {
  classLevels: readonly ClassLevel[];
  fightingStyles: unknown;
  skills: readonly string[];
  expertise: readonly string[];
  /** The options in the sheet, also one that the game does not have. */
  metamagic: readonly string[];
}

const slotsOf = (
  classLevels: readonly ClassLevel[],
  table: Record<string, number[]>,
): ClassLevel[] =>
  classLevels.flatMap(({ className, level }) =>
    (table[className] ?? [])
      .filter((slot) => slot <= level)
      .map((slot) => ({ className, level: slot })),
  );

const skillKey = (skill: string): string => skill.toLowerCase().replace(/[^a-z0-9]/g, '');

export function owedClassPicks(hero: ClassPickHero): OwedClassPick[] {
  const owed: OwedClassPick[] = [];
  const styles = Array.isArray(hero.fightingStyles) ? hero.fightingStyles : [];
  const held = [...new Set(styles.flatMap((style) => normalizeFightingStyle(style) ?? []))];
  const style = slotsOf(hero.classLevels, FIGHTING_STYLE_LEVELS)[held.length];
  if (style) owed.push({ kind: 'fighting-style', ...style, held });

  const expert = new Set(hero.expertise.map(skillKey));
  const open = slotsOf(hero.classLevels, EXPERTISE_LEVELS).slice(expert.size);
  const offer = [...new Map(hero.skills.map((skill) => [skillKey(skill), skill])).entries()]
    .filter(([key]) => !expert.has(key))
    .map(([, skill]) => skill);
  if (open.length > 0 && offer.length > 0) {
    const count = Math.min(open.length, offer.length);
    owed.push({ kind: 'expertise', level: open[0].level, count, offer });
  }

  const sorcerer = hero.classLevels.find(({ className }) => className === 'Sorcerer')?.level ?? 0;
  const count = metamagicOptionCap(sorcerer) - hero.metamagic.length;
  if (count > 0) {
    let level = 3;
    while (metamagicOptionCap(level) <= hero.metamagic.length) level += 1;
    const options = ENGINE_METAMAGIC_IDS.filter((id) => !hero.metamagic.includes(id));
    owed.push({ kind: 'metamagic', level, count, offer: options });
  }
  return owed;
}

/** Why the server does not take this pick, or null. `owed` is the entry that it answers. */
export function classPickRefusal(owed: OwedClassPick, pick: ClassPick): string | null {
  if (pick.kind === 'fighting-style') {
    if (owed.kind !== 'fighting-style') return 'This hero does not owe that choice';
    const option = FIGHTING_STYLE_OPTIONS.find(({ id }) => id === pick.style);
    if (!option?.classes.includes(owed.className)) return 'This class does not have that style';
    if (!option.line) return `${option.name} is not in the game yet`;
    return hasFightingStyle(owed.held, option.id as FightingStyleId)
      ? `This hero already has ${option.name}`
      : null;
  }
  if (owed.kind === 'fighting-style') return 'This hero does not owe that choice';
  const picked = pick.kind === 'expertise' ? pick.skills : pick.options;
  if (new Set(picked).size !== picked.length) return 'The same pick is there two times';
  if (picked.length > owed.count) return `This hero can pick only ${owed.count} more`;
  const offer: readonly string[] = owed.offer;
  return picked.every((id) => offer.includes(id)) ? null : 'This hero cannot pick one of those';
}
