import { describe, expect, it } from 'vitest';

import { classLevelOf } from '../../../../shared/class-level';
import {
  auraOfProtectionBonus,
  auraOfProtectionFeet,
  dangerSenseApplies,
  jackOfAllTradesBonus,
} from '../../../../shared/class-roll-features';

describe('class roll features (#2261, 2014 SRD 5.1)', () => {
  it.each([
    [0, 20, 0],
    [1, 1, 0],
    [2, 2, 1],
    [2, 8, 1],
    [2, 9, 2],
    [12, 12, 2],
    [2, 17, 3],
  ])('Jack of All Trades: Bard %i, level %i gives +%i', (bard, level, bonus) => {
    expect(jackOfAllTradesBonus(bard, level)).toBe(bonus);
  });

  it.each([
    [5, 4, 0],
    [6, 4, 4],
    [6, 0, 1],
    [6, -2, 1],
  ])('Aura of Protection: Paladin %i, CHA %i gives +%i', (paladin, charisma, bonus) => {
    expect(auraOfProtectionBonus(paladin, charisma)).toBe(bonus);
  });

  it('the aura is 10 ft, and 30 ft from Paladin 18', () => {
    expect([6, 17, 18].map(auraOfProtectionFeet)).toEqual([10, 10, 30]);
  });

  it('Danger Sense starts at Barbarian 2 and stops with the senses', () => {
    expect(dangerSenseApplies(1)).toBe(false);
    expect(dangerSenseApplies(2, ['Prone', 'frightened'])).toBe(true);
    expect(dangerSenseApplies(2, ['Prone', 'Blinded'])).toBe(false);
    expect(dangerSenseApplies(2, ['paralyzed'])).toBe(false);
  });

  it.each<[string, unknown, number]>([
    ['no class levels', null, 5],
    ['an empty list', [], 5],
    [
      'rubbish entries',
      [null, 'Bard', { className: 'Bard' }, { className: 'Bard', level: 'x' }],
      5,
    ],
    [
      'another class first',
      [
        { className: 'Rogue', level: 4 },
        { className: 'bard', level: 1 },
      ],
      1,
    ],
    ['a very long name', [{ className: 'Bard'.repeat(500), level: 3 }], 5],
  ])('class level from %s', (_name, classLevels, level) => {
    expect(classLevelOf({ class: 'Bard', level: 5, classLevels }, 'Bard')).toBe(level);
  });
});
