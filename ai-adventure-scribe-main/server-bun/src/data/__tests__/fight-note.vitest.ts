/**
 * #2271: what a player reads beside a spell, and what the engine does with it in a fight. The two
 * read one list; this walks the whole catalog, so that they cannot differ.
 */
import { describe, expect, it } from 'vitest';

import { fightNote } from '../../../../shared/fight-spells.js';
import { allSpells, assessPlayerCombatSpell } from '../spellData.js';

describe('the note beside a spell and the engine (#2271)', () => {
  it('a spell has a note only if the engine refuses it in a fight', () => {
    const wrong = allSpells
      .filter((spell) => {
        const verdict = assessPlayerCombatSpell(spell.id, spell.name, spell.level || null);
        return verdict.castable !== (fightNote(spell) === null);
      })
      .map((spell) => spell.name);
    expect(allSpells.length).toBeGreaterThan(300);
    expect(wrong).toEqual([]);
  });

  it('the note and the refusal give the same reason', () => {
    for (const spell of allSpells) {
      const note = fightNote(spell);
      const verdict = assessPlayerCombatSpell(spell.id, spell.name, spell.level || null);
      if (!note || verdict.castable) continue;
      expect(verdict.message.includes('too long for a fight'), spell.name).toBe(
        note.includes('too long for a fight'),
      );
      if (note.includes('too long')) expect(note).toContain(`takes ${spell.castingTime} to cast`);
    }
  });

  it.each([
    ['fireball', '1 action', null],
    ['bless', '1 action', null],
    ['Magic Missile', '1 action', null],
    ['hold-person', '1 action', 'You cannot cast it in a fight yet.'],
    ['shield', '1 reaction', 'You cannot cast it in a fight yet.'],
    ['web', undefined, 'You cannot cast it in a fight yet.'],
    ['alarm', '1 minute', 'It takes 1 minute to cast, too long for a fight.'],
  ])('%s', (id, castingTime, note) => {
    expect(fightNote({ id, castingTime })).toBe(note);
  });
});
