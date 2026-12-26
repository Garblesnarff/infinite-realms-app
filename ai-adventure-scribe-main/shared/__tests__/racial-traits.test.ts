import { describe, expect, it } from 'vitest';

import { dragonAncestorIn, DRAGON_ANCESTORS } from '../dragon-ancestors';
import { racialTraitsOf } from '../racial-traits';

import { lookupRaces } from '@/data/races';

/** Each race of the game alone, and with each of its subraces. */
const heroes = lookupRaces.flatMap((race) => [
  { race, subrace: undefined },
  ...(race.subraces ?? []).map((subrace) => ({ race, subrace })),
]);

/** Traits whose name says that a kind of damage is halved or stopped. */
const DEFENSE = /resistance$|resilience$|^poison immunity$/i;
/** These say "resistance" or "resilience" and speak of saves or of no kind of damage. */
const NO_DAMAGE = ['Magic Resistance', 'Duergar Resilience', 'Psionic Resistance'];

/** Traits that speak of a save, or of a die that is rolled again. */
const ROLL =
  /^(dwarven|duergar|stout) resilience$|^(fey ancestry|brave|gnome cunning|magic resistance|lucky)$/i;
const NOTHING = {
  resistances: [],
  immunities: [],
  saves: [],
  lucky: false,
  savageAttacks: false,
  noMagicSleep: false,
};

describe('what a race gives (#2327)', () => {
  it.each(heroes)('$race.name $subrace.name: the table and the race record agree', (hero) => {
    const found = racialTraitsOf(hero.race.name, hero.subrace?.name);
    expect(found.race).toBe(hero.race.name);
    const named = [...hero.race.traits, ...(hero.subrace?.traits ?? [])].filter(
      (trait) => DEFENSE.test(trait) && !NO_DAMAGE.includes(trait),
    );
    const given = [...found.resistances, ...found.immunities].map((defense) => defense.trait);
    // A Dragonborn resists only when he has an ancestor.
    const expected = found.race === 'Dragonborn' && !hero.subrace ? [] : named;
    expect(given.sort()).toEqual(expected.sort());
    expect(
      [...found.saves.map((save) => save.trait), ...(found.lucky ? ['Lucky'] : [])].sort(),
    ).toEqual(
      [...new Set([...hero.race.traits, ...(hero.subrace?.traits ?? [])])]
        .filter((trait) => ROLL.test(trait))
        .sort(),
    );
    const traits = [...hero.race.traits, ...(hero.subrace?.traits ?? [])];
    expect(found.savageAttacks).toBe(traits.includes('Savage Attacks'));
    expect(found.noMagicSleep).toBe(traits.includes('Fey Ancestry'));
    // The ids of the game find the same row as its names.
    expect(racialTraitsOf(hero.race.id, hero.subrace?.id)).toEqual(found);
  });

  it('reads a subrace that stands in the race column', () => {
    for (const { race, subrace } of heroes) {
      if (!subrace) continue;
      expect(racialTraitsOf(subrace.name, null)).toEqual(racialTraitsOf(race.name, subrace.name));
      expect(racialTraitsOf(null, subrace.name)).toEqual(racialTraitsOf(race.name, subrace.name));
    }
  });

  it.each([undefined, null, '', '  ', 'Goliath', 'Elf-friend', '(Dwarf)', 'x'.repeat(5000)])(
    'gives nothing to a race that it does not know: %s',
    (race) => {
      expect(racialTraitsOf(race, undefined)).toEqual(NOTHING);
      expect(racialTraitsOf(race, 'Nobody')).toEqual(NOTHING);
    },
  );

  it('takes a dragon from its own name only', () => {
    for (const ancestor of DRAGON_ANCESTORS) {
      expect(dragonAncestorIn(`${ancestor.dragon} Dragonborn`)).toBe(ancestor);
      expect(dragonAncestorIn(null, ancestor.dragon.toUpperCase())).toBe(ancestor);
    }
    expect(dragonAncestorIn('Dragonborn', 'Redbrand', '', undefined)).toBeUndefined();
    // The word means a dragon for a Dragonborn alone.
    expect(racialTraitsOf('Elf', 'Red Dragonborn').resistances).toEqual([]);
  });
});
