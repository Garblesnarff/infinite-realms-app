import { describe, expect, it } from 'vitest';

import { readSeededPremadeTemplates } from './seeded-premade-templates';
import { PREMADE_TEMPLATE_ROW } from '../../../../shared/test-fixtures/premade-create-body';
import { buildStarterCharacterSeed } from '../starter-character-seeding';

const hero = (background: string | null, equipment: Array<string | { name: string }> = []) =>
  buildStarterCharacterSeed(
    {
      name: 'Test Hero',
      race: 'Human',
      class: 'Fighter',
      background,
      equipment,
      abilityScores: PREMADE_TEMPLATE_ROW.abilityScores,
    },
    'campaign-1',
  );

/** The starting gold of each background in the 2014 rules. Haunted One lists none. */
const GOLD_2014: Record<string, number> = {
  Acolyte: 15,
  Anthropologist: 10,
  Charlatan: 15,
  Criminal: 15,
  Entertainer: 15,
  'Folk Hero': 10,
  'Guild Artisan': 15,
  'Haunted One': 0,
  Hermit: 5,
  Noble: 25,
  Outlander: 10,
  Sage: 10,
  Sailor: 10,
  Soldier: 10,
  Urchin: 10,
};

describe('a premade hero starts with the gold of the background (#2136)', () => {
  it.each(Object.entries(GOLD_2014))('%s: %i gp', (background, gold) => {
    expect(hero(background).gold_pieces).toBe(gold);
  });

  it('gives every seeded premade the gold of its own background', () => {
    const rows = readSeededPremadeTemplates();
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const seed = buildStarterCharacterSeed(row as never, 'campaign-1');
      expect([row.name, row.background, seed.gold_pieces]).toEqual([
        row.name,
        row.background,
        GOLD_2014[row.background as string],
      ]);
    }
  });

  it('keeps the gold of a kit that has its own coin line, and never pays twice', () => {
    const seed = hero('Soldier', ['longsword', { name: '40 gp' }]);
    expect(seed.gold_pieces).toBe(0);
    // The server moves this line to the purse (#971).
    expect(seed.equipment).toContainEqual(expect.objectContaining({ item_name: '40 gp' }));
  });

  it('gives no gold for an unknown or missing background', () => {
    expect(hero('Keeper of the Ninth Lamp').gold_pieces).toBe(0);
    expect(hero(null).gold_pieces).toBe(0);
  });
});
