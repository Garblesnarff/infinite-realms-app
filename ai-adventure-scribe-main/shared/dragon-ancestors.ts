/** The Draconic Ancestry table of the Dragonborn (2014 SRD 5.1): the breath and what he resists. */
export interface DragonAncestor {
  dragon: string;
  damageType: 'acid' | 'cold' | 'fire' | 'lightning' | 'poison';
  breath: '5 by 30 foot line' | '15 foot cone';
  save: 'DEX' | 'CON';
}

const LINE = '5 by 30 foot line';
const CONE = '15 foot cone';

export const DRAGON_ANCESTORS: readonly DragonAncestor[] = [
  { dragon: 'Black', damageType: 'acid', breath: LINE, save: 'DEX' },
  { dragon: 'Blue', damageType: 'lightning', breath: LINE, save: 'DEX' },
  { dragon: 'Brass', damageType: 'fire', breath: LINE, save: 'DEX' },
  { dragon: 'Bronze', damageType: 'lightning', breath: LINE, save: 'DEX' },
  { dragon: 'Copper', damageType: 'acid', breath: LINE, save: 'DEX' },
  { dragon: 'Gold', damageType: 'fire', breath: CONE, save: 'DEX' },
  { dragon: 'Green', damageType: 'poison', breath: CONE, save: 'CON' },
  { dragon: 'Red', damageType: 'fire', breath: CONE, save: 'DEX' },
  { dragon: 'Silver', damageType: 'cold', breath: CONE, save: 'CON' },
  { dragon: 'White', damageType: 'cold', breath: CONE, save: 'CON' },
];

/** The dragon that the first of these names says: "Red Dragonborn", "red" or "Red Dragon". */
export function dragonAncestorIn(
  ...names: Array<string | null | undefined>
): DragonAncestor | undefined {
  for (const name of names) {
    const words = (name ?? '').toLowerCase().split(/[^a-z]+/);
    const found = DRAGON_ANCESTORS.find(({ dragon }) => words.includes(dragon.toLowerCase()));
    if (found) return found;
  }
  return undefined;
}
