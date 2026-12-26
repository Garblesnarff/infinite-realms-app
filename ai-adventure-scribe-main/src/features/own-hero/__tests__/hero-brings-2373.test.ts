import { describe, expect, it } from 'vitest';

import { easyStartLine, heroBringsLine } from '../HeroBrings';

describe('what comes with a hero (#2373)', () => {
  it.each([
    [{ level: 1, gold_pieces: null }, undefined, 'level 1.'],
    [{ level: 3, gold_pieces: 0 }, 0, 'level 3 and no items.'],
    [{ level: 3, gold_pieces: 1 }, 1, 'level 3, 1 item and 1 gold.'],
    [{ level: 20 }, 250, 'level 20 and 250 items.'],
  ])('%o with %s items', (hero, items, words) => {
    expect(heroBringsLine({ id: 'h', name: 'Little Fig', ...hero }, items)).toBe(
      `What comes with Little Fig: ${words}`,
    );
  });

  // The ranges are written in several ways in the bibles; one can be missing.
  it.each([
    [5, '1-8', 1],
    [9, '7-10-11', 7],
    [4, '3–4', 3],
    [7, '7-10-11', null],
    [2, '3', null],
    [5, '', null],
    [5, null, null],
    [5, 'any', null],
  ])('level %s in "%s"', (level, range, from) => {
    expect(easyStartLine(level, range)).toBe(
      from && `This adventure starts at level ${from}, so the first fights can be easy.`,
    );
  });
});
