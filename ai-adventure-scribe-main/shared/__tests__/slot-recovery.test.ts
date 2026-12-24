import { describe, expect, it } from 'vitest';

import { slotRecoveryChoices, slotRecoveryOption, slotRecoveryWords } from '../slot-recovery';

const options = (spent: Record<number, number>, level: number) =>
  slotRecoveryChoices(spent, level).map(slotRecoveryOption);

describe('Arcane Recovery and Natural Recovery (#2261)', () => {
  it.each([
    ['level 1: one 1st-level slot', { 1: 2 }, 1, ['1']],
    ['level 2: still 1, half rounded up', { 1: 3 }, 2, ['1']],
    ['level 3: 2', { 1: 4, 2: 2 }, 3, ['2', '1+1']],
    ['level 5: 3, best slot first', { 1: 4, 2: 3, 3: 2 }, 5, ['3', '2+1', '1+1+1']],
    ['no more than was spent', { 1: 1, 2: 1 }, 9, ['2+1']],
    ['a lone low slot under a large budget', { 1: 1 }, 9, ['1']],
    ['a slot above the budget does not come back', { 3: 1 }, 3, []],
    ['a slot of level 6 or higher never comes back', { 6: 1, 7: 1, 1: 1 }, 20, ['1']],
    ['nothing spent', { 1: 0 }, 5, []],
    ['no slots at all', {}, 5, []],
  ])('%s', (_name, spent, level, expected) => {
    expect(options(spent as Record<number, number>, level)).toEqual(expected);
  });

  it('never goes over half the level, rounded up, at any level', () => {
    const all = { 1: 4, 2: 3, 3: 3, 4: 3, 5: 3, 6: 2, 7: 2, 8: 1, 9: 1 };
    for (let level = 1; level <= 20; level += 1) {
      for (const choice of slotRecoveryChoices(all, level)) {
        expect(choice.reduce((sum, slot) => sum + slot, 0)).toBeLessThanOrEqual(
          Math.ceil(level / 2),
        );
        expect(Math.max(...choice)).toBeLessThanOrEqual(5);
      }
    }
  });

  it('says a choice in words', () => {
    expect(slotRecoveryWords([3])).toBe('one 3rd-level slot');
    expect(slotRecoveryWords([2, 1, 1])).toBe('one 2nd-level slot and two 1st-level slots');
    expect(slotRecoveryWords([3, 2, 1])).toBe(
      'one 3rd-level slot, one 2nd-level slot and one 1st-level slot',
    );
  });
});
