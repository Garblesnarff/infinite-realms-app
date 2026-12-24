import { describe, expect, it } from 'vitest';

import { LONGEST_SPELL_LINE, spellLine } from '../spell-lines';

describe('spellLine (#2232)', () => {
  it('finds the written line by any form of the name', () => {
    expect(spellLine('Shield')).toMatch(/\+5 AC/);
    expect(spellLine("Hunter's Mark")).toBe(spellLine('hunters mark'));
    expect(spellLine("Tasha's Hideous Laughter")).toBe(spellLine('Hideous Laughter'));
    expect(spellLine('Blindness/Deafness')).not.toBe('');
  });

  it('a spell without a line gives its first sentence, cut at a word', () => {
    expect(spellLine('Home Brew', '  A small\nflame appears. It burns.')).toBe(
      'A small flame appears.',
    );
    expect(spellLine('Home Brew')).toBe('');
    const long = spellLine('Home Brew', `${'word '.repeat(60)}end.`);
    expect(long).toMatch(/word…$/);
    expect(long.length).toBeLessThanOrEqual(LONGEST_SPELL_LINE);
    expect(spellLine('Home Brew', 'x'.repeat(300))).toHaveLength(LONGEST_SPELL_LINE);
  });
});
