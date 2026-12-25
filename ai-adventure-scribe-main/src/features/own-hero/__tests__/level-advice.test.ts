import { describe, expect, it } from 'vitest';

import { levelAdvice } from '../level-advice';

describe('levelAdvice (#2326)', () => {
  it.each([
    [1, '1'],
    [1, '1-8'],
    [8, '1-8'],
    // A glued "Finish 10–11".
    [11, '7-10-11'],
    [5, null],
    [5, ''],
    [5, 'any level'],
  ])('says nothing for level %s in "%s"', (level, range) => {
    expect(levelAdvice('Torven', level, range)).toBeNull();
  });

  it.each([
    [5, '1', 'level 1, so fights can be too easy.'],
    [9, '1-8', 'levels 1 to 8, so fights can be too easy.'],
    [1, '3–5', 'levels 3 to 5, so fights can be too hard.'],
    [1, '7-10-11', 'levels 7 to 11, so fights can be too hard.'],
  ])('level %s in "%s"', (level, range, end) => {
    expect(levelAdvice('Torven', level, range)).toBe(
      `Torven is level ${level} and this adventure is made for ${end}`,
    );
  });
});
