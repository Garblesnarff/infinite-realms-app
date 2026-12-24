/**
 * The first-fight balance simulation (#2083): `scripts/first-fight-balance/simulate.ts`.
 *
 * Creatures come from the real `buildCampaignMonsterIndex` over `StatBearingChunk` rows, and
 * seating, scaling and dice are the engine's. The hero sheet is written out here.
 */
import { describe, expect, it } from 'bun:test';

import {
  buildFoes,
  heroOptions,
  simulateMany,
  type HeroSheet,
} from '../../../../../scripts/first-fight-balance/simulate.js';
import { buildCampaignMonsterIndex } from '../campaign-monster-index.js';

const index = buildCampaignMonsterIndex('campaign-2083', [
  {
    entityName: 'Sewer Lurker',
    chunkType: 'monster',
    content: '**Sewer Lurker**\n\n**HP:** 32 **AC:** 13 **Speed:** 30ft',
  },
]);

const hero: HeroSheet = {
  name: 'Fixture Fighter',
  race: 'Human',
  level: 1,
  maxHp: 12,
  armorClass: 16,
  strength: 16,
  dexterity: 12,
  spellModifier: 0,
  weapons: [
    {
      id: 'longsword',
      name: 'Longsword',
      damageDice: '1d8',
      damageType: 'slashing',
      normalRange: 5,
      magicBonus: 0,
      finesse: false,
      ranged: false,
      proficient: true,
      meleeWeapon: true,
    },
  ],
  cantrips: [],
  swings: 1,
  resistances: [],
};

const lurkers = (count: number, soloCap: boolean) =>
  buildFoes({
    index,
    declared: [{ name: 'Sewer Lurker', count }],
    difficulty: 'medium',
    soloCap,
  });

describe('first-fight balance simulation (#2083)', () => {
  it('seats foes as the engine does, with party-of-one scaling', () => {
    expect(lurkers(3, true)).toHaveLength(1);
    expect(lurkers(3, false)).toHaveLength(3);
    // HP 32 on the sheet, a quarter of it for a party of one.
    expect(lurkers(1, true)[0]).toMatchObject({ maxHp: 8, armorClass: 13, source: 'campaign' });
  });

  it('uses the engine attack bonus for the hero', () => {
    expect(heroOptions(hero, lurkers(1, true)[0]!)[0]).toMatchObject({
      label: 'Longsword',
      attackBonus: 5,
      damageBonus: 3,
    });
  });

  it('gives the same table from the same seed, and three foes are harder than one', () => {
    const one = simulateMany(hero, lurkers(3, true), 300, 7);
    expect(simulateMany(hero, lurkers(3, true), 300, 7)).toEqual(one);
    const three = simulateMany(hero, lurkers(3, false), 300, 7);
    expect(one.winShare).toBeGreaterThan(three.winShare);
    expect(one.winShare + one.dropShare).toBe(1);
  });
});
