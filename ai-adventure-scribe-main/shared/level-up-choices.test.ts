import { describe, expect, it } from 'vitest';

import { levelUpOwesChoice } from './level-up-choices';

describe('levelUpOwesChoice (#2213)', () => {
  it.each([
    ['Fighter', 2, null, false],
    ['Fighter', 3, null, true],
    ['Fighter', 3, 'Champion', false],
    ['Fighter', 4, 'Champion', true],
    ['Fighter', 6, 'Champion', true],
    ['Fighter', 7, 'Eldritch Knight', true],
    ['Rogue', 10, 'Thief', true],
    ['Barbarian', 5, 'Berserker', false],
    ['Wizard', 3, 'Evocation', true],
    ['Sorcerer', 5, 'Wild Magic', true],
    ['Cleric', 5, 'Life Domain', false],
    ['Cleric', 10, 'Life Domain', true],
    ['', 5, null, false],
  ])('%s reaching level %i (%s) → %s', (className, level, subclass, owes) => {
    expect(levelUpOwesChoice(className, level, subclass)).toBe(owes);
  });
});
