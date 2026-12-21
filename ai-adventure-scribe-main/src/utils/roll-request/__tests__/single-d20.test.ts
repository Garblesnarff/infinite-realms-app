import { describe, expect, it } from 'vitest';

import { isSingleD20Formula } from '../single-d20';

describe('isSingleD20Formula (#2068)', () => {
  it.each(['1d20', 'd20', '1d20+5', '1D20-1', '1d20+str', 'str+d20', '+5'])('%s is a d20', (f) =>
    expect(isSingleD20Formula(f)).toBe(true),
  );
  it('a missing or blank formula has no dice term, so it is a d20 roll', () => {
    expect(isSingleD20Formula(undefined)).toBe(true);
    expect(isSingleD20Formula('')).toBe(true);
    expect(isSingleD20Formula('  ')).toBe(true);
  });
  it.each(['1d10', '1d100', 'd%', '2d6+3', '1d200', '2d20kh1', '1d20kh1', '1d20kl1'])(
    '%s is not',
    (f) => expect(isSingleD20Formula(f)).toBe(false),
  );
});
