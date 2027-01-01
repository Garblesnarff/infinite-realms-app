import { describe, expect, it } from 'vitest';

import { raceLabel } from '../race-label';

import { baseRaces } from '@/data/raceOptions';

describe('raceLabel (#2373)', () => {
  it.each([
    ['Elf', 'High Elf', 'High Elf'],
    ['Elf', 'High', 'High Elf'],
    ['Elf', 'Drow (Dark Elf)', 'Drow'],
    ['Halfling', 'Lightfoot', 'Lightfoot Halfling'],
    ['Human', 'Standard Human', 'Human'],
    ['Human', 'Human', 'Human'],
    ['Half-Orc', null, 'Half-Orc'],
    ['Half-Elf', '', 'Half-Elf'],
    [null, null, ''],
  ])('%s, %s: %s', (race, subrace, label) => {
    expect(raceLabel(race, subrace)).toBe(label);
  });

  it('no subrace of the catalog gives a doubled or an empty name', () => {
    for (const race of baseRaces)
      for (const subrace of race.subraces ?? []) {
        const words = raceLabel(race.name, subrace.name).toLowerCase().split(/\s+/);
        expect(words[0], subrace.name).not.toBe('');
        expect(new Set(words).size, subrace.name).toBe(words.length);
      }
  });
});
