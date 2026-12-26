/**
 * #2271: the mark "Works in a fight" beside a spell, and what the engine does with that spell. The
 * two read one list; this walks the whole catalog, so that they cannot differ.
 */
import { describe, expect, it } from 'vitest';

import { worksInAFight } from '../../../../shared/fight-spells.js';
import { allSpells, assessPlayerCombatSpell } from '../spellData.js';

describe('the mark beside a spell and the engine (#2271)', () => {
  it('a spell has the mark only if the engine casts it in a fight', () => {
    const wrong = allSpells
      .filter(
        (spell) =>
          assessPlayerCombatSpell(spell.id, spell.name, spell.level || null).castable !==
          worksInAFight(spell.id),
      )
      .map((spell) => spell.name);
    expect(allSpells.length).toBeGreaterThan(300);
    expect(wrong).toEqual([]);
  });

  it.each([
    ['fireball', true],
    ['bless', true],
    ['hex', true],
    ['mage-armor', true],
    ['Magic Missile', true],
    ['hold-person', true],
    ['web', false],
    ['shield', false],
    ['alarm', false],
    ['', false],
  ])('%s: %s', (id, works) => {
    expect(worksInAFight(id)).toBe(works);
  });
});
