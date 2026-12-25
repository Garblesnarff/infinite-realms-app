import { slugForLookup } from './slug-for-lookup';

export interface RacialSpells {
  cantrips: string[];
  spells: string[];
  /** Cantrips the player picks from another class's list (High Elf: one wizard cantrip). */
  bonusCantrips?: number;
  bonusCantripSource?: string;
  levelUnlocks?: Array<{ level: number; spells?: string[]; cantrips?: string[] }>;
}

/** 2014 spells that come from a race or a subrace, by catalog slug. */
export const RACIAL_SPELLS: Record<string, RacialSpells> = {
  'High Elf': {
    cantrips: [],
    spells: [],
    bonusCantrips: 1,
    bonusCantripSource: 'wizard',
  },
  Drow: {
    cantrips: ['dancing-lights'],
    spells: [],
    levelUnlocks: [
      { level: 3, spells: ['faerie-fire'] },
      { level: 5, spells: ['darkness'] },
    ],
  },
  'Forest Gnome': {
    cantrips: ['minor-illusion'],
    spells: [],
  },
  Tiefling: {
    cantrips: ['thaumaturgy'],
    spells: [],
    levelUnlocks: [
      { level: 3, spells: ['hellish-rebuke'] },
      { level: 5, spells: ['darkness'] },
    ],
  },
};

/** The racial spells of a stored hero, whose subrace can be longer: "Drow (Dark Elf)". */
export function racialSpellsOf(
  race: string | null | undefined,
  subrace: string | null | undefined,
): RacialSpells | undefined {
  const names = [slugForLookup(subrace ?? ''), slugForLookup(race ?? '')];
  return Object.entries(RACIAL_SPELLS).find(([key]) =>
    names.some((name) => `${name}-`.startsWith(`${slugForLookup(key)}-`)),
  )?.[1];
}
