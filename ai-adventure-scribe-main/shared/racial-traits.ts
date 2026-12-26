/**
 * What a race gives a hero in a fight and in a dice roll (#2327, 2014 SRD 5.1). The engine, the sheet
 * and the wizard read this one table. It holds only what the rules of the game apply; the names of all
 * traits stand in `src/data/races`.
 *
 * A stored hero holds display names: race "Dwarf" and subrace "Hill Dwarf". An older hero can hold
 * the subrace as his race ("Hill Dwarf"), an id ("hill-dwarf") or a longer name ("Drow (Dark Elf)").
 */
import { dragonAncestorIn } from './dragon-ancestors';

import type { DragonAncestor } from './dragon-ancestors';

/** Damage that a race halves or stops, and the trait that does it. */
export interface RacialDefense {
  damageType: string;
  trait: string;
}

/** What a saving throw is against, as far as a race cares. */
export type SaveThreat = 'charmed' | 'frightened' | 'paralyzed' | 'poison' | 'spell';

/** Advantage on a save against any of these, with these abilities (all of them when it names none). */
interface RacialSave {
  trait: string;
  against: readonly SaveThreat[];
  abilities?: readonly string[];
}

export interface RacialTraits {
  resistances?: RacialDefense[];
  immunities?: RacialDefense[];
  saves?: RacialSave[];
  /** Halfling: a natural 1 on an attack, a check or a save is rolled again once. */
  lucky?: true;
  /** Half-Orc: one more of the weapon's dice on a critical hit with a melee weapon attack. */
  savageAttacks?: true;
  /** Magic cannot put this hero to sleep. */
  noMagicSleep?: true;
}

export const SAVAGE_ATTACKS = 'Savage Attacks';
const FEY_ANCESTRY: RacialSave = { trait: 'Fey Ancestry', against: ['charmed'] };
const MAGIC_RESISTANCE: RacialSave = { trait: 'Magic Resistance', against: ['spell'] };

const RACES: Record<string, RacialTraits> = {
  Astralborn: {},
  Catfolk: {},
  Celestialborn: {},
  Dragonborn: {},
  Dwarf: {
    resistances: [{ damageType: 'poison', trait: 'Dwarven Resilience' }],
    saves: [{ trait: 'Dwarven Resilience', against: ['poison'] }],
  },
  Elementalborn: {},
  Elf: { saves: [FEY_ANCESTRY], noMagicSleep: true },
  'Forest Giant': {},
  Gnome: {
    saves: [{ trait: 'Gnome Cunning', against: ['spell'], abilities: ['int', 'wis', 'cha'] }],
  },
  'Half-Elf': { saves: [FEY_ANCESTRY], noMagicSleep: true },
  'Half-Orc': { savageAttacks: true },
  Halfling: { saves: [{ trait: 'Brave', against: ['frightened'] }], lucky: true },
  Human: {},
  Lizardfolk: {},
  Ravenfolk: {},
  Satyr: { saves: [MAGIC_RESISTANCE] },
  Seaborn: {},
  Serpentfolk: {
    immunities: [{ damageType: 'poison', trait: 'Poison Immunity' }],
    saves: [MAGIC_RESISTANCE],
  },
  'Stone Giant': {},
  Tiefling: { resistances: [{ damageType: 'fire', trait: 'Hellish Resistance' }] },
};

/** Each subrace of the game, its race, and what it adds. */
const SUBRACES: Record<string, RacialTraits & { of: string }> = {
  'Astral Warrior': { of: 'Astralborn' },
  'Astral Monk': { of: 'Astralborn' },
  'Guardian Celestialborn': { of: 'Celestialborn' },
  'Radiant Celestialborn': { of: 'Celestialborn' },
  'Shadow Celestialborn': { of: 'Celestialborn' },
  'Hill Dwarf': { of: 'Dwarf' },
  'Mountain Dwarf': { of: 'Dwarf' },
  // His stat block in the SRD: poison, spells, illusions, and being charmed or paralyzed.
  Duergar: {
    of: 'Dwarf',
    saves: [{ trait: 'Duergar Resilience', against: ['poison', 'spell', 'charmed', 'paralyzed'] }],
  },
  'Air Elementalborn': { of: 'Elementalborn' },
  'Earth Elementalborn': { of: 'Elementalborn' },
  'Fire Elementalborn': {
    of: 'Elementalborn',
    resistances: [{ damageType: 'fire', trait: 'Fire Resistance' }],
  },
  'Water Elementalborn': {
    of: 'Elementalborn',
    resistances: [{ damageType: 'acid', trait: 'Acid Resistance' }],
  },
  'High Elf': { of: 'Elf' },
  'Wood Elf': { of: 'Elf' },
  Drow: { of: 'Elf' },
  Eladrin: { of: 'Elf' },
  'Sea Elf': { of: 'Elf' },
  'Shadar-kai': {
    of: 'Elf',
    resistances: [{ damageType: 'necrotic', trait: 'Necrotic Resistance' }],
  },
  'Forest Gnome': { of: 'Gnome' },
  'Rock Gnome': { of: 'Gnome' },
  'Deep Gnome': { of: 'Gnome' },
  'Lightfoot Halfling': { of: 'Halfling' },
  'Stout Halfling': {
    of: 'Halfling',
    resistances: [{ damageType: 'poison', trait: 'Stout Resilience' }],
    saves: [{ trait: 'Stout Resilience', against: ['poison'] }],
  },
  'Standard Human': { of: 'Human' },
  'Variant Human': { of: 'Human' },
  'Custom Lineage': { of: 'Human' },
  'Standard Tiefling': { of: 'Tiefling' },
};

/** Letters and digits only, without the words in brackets: "Drow (Dark Elf)" is "drow". */
const nameKey = (name: string | null | undefined): string =>
  (name ?? '')
    .replace(/\(.*/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

const byKey = <T>(table: Record<string, T>): Map<string, [string, T]> =>
  new Map(Object.entries(table).map(([name, row]) => [nameKey(name), [name, row]]));
const RACE_ROWS = byKey(RACES);
const SUBRACE_ROWS = byKey(SUBRACES);

/** The race of a race name, or of a subrace name such as "Hill Dwarf" or "Red Dragonborn". */
const raceNamed = (key: string): string | undefined =>
  RACE_ROWS.get(key)?.[0] ??
  SUBRACE_ROWS.get(key)?.[1].of ??
  (key.endsWith('dragonborn') ? 'Dragonborn' : undefined);

export interface HeroRace {
  /** The race of the table, or undefined for a race that the game does not know. */
  race?: string;
  /** The hero's dragon, for a Dragonborn who has one. */
  ancestor?: DragonAncestor;
  resistances: RacialDefense[];
  immunities: RacialDefense[];
  saves: RacialSave[];
  lucky: boolean;
  savageAttacks: boolean;
  noMagicSleep: boolean;
}

/** What the stored race and subrace give. An unknown race gives nothing. */
export function racialTraitsOf(
  race: string | null | undefined,
  subrace: string | null | undefined,
): HeroRace {
  const [raceKey, subraceKey] = [nameKey(race), nameKey(subrace)];
  const name = raceKey ? raceNamed(raceKey) : raceNamed(subraceKey);
  // A subrace that is left over from another race gives nothing.
  const rows: RacialTraits[] = [
    ...(name ? [RACES[name]] : []),
    ...[...new Set([raceKey, subraceKey])]
      .flatMap((key) => SUBRACE_ROWS.get(key)?.[1] ?? [])
      .filter((row) => row.of === name),
  ];
  const ancestor = name === 'Dragonborn' ? dragonAncestorIn(subrace, race) : undefined;
  return {
    ...(name ? { race: name } : {}),
    ...(ancestor ? { ancestor } : {}),
    resistances: [
      ...rows.flatMap((row) => row.resistances ?? []),
      ...(ancestor ? [{ damageType: ancestor.damageType, trait: 'Damage Resistance' }] : []),
    ],
    immunities: rows.flatMap((row) => row.immunities ?? []),
    saves: rows.flatMap((row) => row.saves ?? []),
    lucky: rows.some((row) => row.lucky),
    savageAttacks: rows.some((row) => row.savageAttacks),
    noMagicSleep: rows.some((row) => row.noMagicSleep),
  };
}

/** The traits that give advantage on this save, by name. "wis" and "wisdom" are one ability. */
export const racialSaveAdvantage = (
  hero: Pick<HeroRace, 'saves'>,
  ability: string,
  against: readonly SaveThreat[],
): string[] =>
  hero.saves
    .filter(
      (save) =>
        save.against.some((threat) => against.includes(threat)) &&
        (!save.abilities || save.abilities.includes(ability.toLowerCase().slice(0, 3))),
    )
    .map((save) => save.trait);
