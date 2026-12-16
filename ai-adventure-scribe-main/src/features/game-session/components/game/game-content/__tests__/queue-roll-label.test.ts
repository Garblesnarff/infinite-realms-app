import { describe, expect, it } from 'vitest';

import { queueRollButtonName } from '../queue-roll-label';

import type { DiceRollRequest } from '@/types/combat';

const roll = (dieType: number, count = 1) =>
  ({ rollConfig: { dieType, count, modifier: 0 } }) as unknown as DiceRollRequest;

describe('queueRollButtonName (#2068): the prompt names the real die', () => {
  it.each([
    ['d20', roll(20), 'Roll d20'],
    ['d10', roll(10), 'Roll d10'],
    ['d100', roll(100), 'Roll d100'],
    ['2d6', roll(6, 2), 'Roll 2d6'],
  ])('%s', (_n, r, expected) => expect(queueRollButtonName(r)).toBe(expected));

  it('falls back to a neutral Roll with no queued roll', () => {
    expect(queueRollButtonName(null)).toBe('Roll');
  });
});
