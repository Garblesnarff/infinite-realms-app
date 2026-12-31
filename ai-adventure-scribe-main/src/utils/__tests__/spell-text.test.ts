import { describe, expect, it } from 'vitest';

import { plainSpellText } from '../spell-text';

import { allSpells } from '@/data/spellOptions';
import { convertApiSpellToSpell } from '@/services/spellApi';

const textOf = (name: string): string =>
  allSpells.find((spell) => spell.name === name)!.description;

describe('the text of a spell is plain (#2271)', () => {
  it('no spell of the catalog shows a raw mark', () => {
    const marked = allSpells
      .filter(({ description }) => /[*|#_`]|--|^\s*- |<\w/m.test(description))
      .map((spell) => spell.name);
    expect(marked).toEqual([]);
    expect(allSpells.filter(({ description }) => !description.trim())).toEqual([]);
  });

  it('the server sends the same catalog, and its text goes through the same function', () => {
    const spell = convertApiSpellToSpell({
      description: 'Choose *one*:\n\n***Flee.*** The target runs.',
    } as Parameters<typeof convertApiSpellToSpell>[0]);
    expect(spell.description).toBe('Choose one:\n\nFlee. The target runs.');
  });

  it('a run-in title, a list and a table read as text', () => {
    expect(textOf('Command')).toContain('\n\nFlee. The target spends its turn moving away');
    expect(textOf('Augury')).toContain('\n\n• Weal, for good results\n• Woe, for bad results\n');
    expect(textOf('Control Weather')).toContain(
      '\n\nPrecipitation\n\nStage: Condition\n1: Clear\n2: Light clouds\n',
    );
    expect(textOf('Animate Objects')).toContain(
      '\nHuge: HP 80, AC 10, Attack +8 to hit, 2d12 + 4 damage, Str 18, Dex 6\n\nAn animated',
    );
    expect(textOf('Teleport')).toContain(
      '\nFalse destination: Mishap 01-50, Similar Area 51-100, Off Target none, On Target none\n',
    );
    expect(textOf('Scrying')).toContain(': -5\n\nConnection: Save Modifier\nLikeness');
  });

  it.each([
    ['', ''],
    ['It deals 2 x 3 damage.', 'It deals 2 x 3 damage.'],
    ['Roll 1d4 - 1.', 'Roll 1d4 - 1.'],
    ['*one* or *two*', 'one or two'],
    ['<b>bold</b>', '<b>bold</b>'],
  ])('%j reads %j', (raw, plain) => {
    expect(plainSpellText(raw)).toBe(plain);
  });
});
