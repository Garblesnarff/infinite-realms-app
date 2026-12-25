/**
 * #2271: the shared list of fight spells and the spell data say the same thing. The client shows a
 * die, a "target saves" card or an area by the list; the engine resolves by the data.
 */
import { describe, expect, it } from 'vitest';

import { PLAYER_COMBAT_DAMAGE_SPELLS } from '../../../../shared/player-combat-spells.js';
import {
  assessPlayerCombatSpell,
  findPlayerCombatSpellInText,
  getSpellById,
} from '../spellData.js';

describe('the list of fight spells and the spell data (#2271)', () => {
  it.each(PLAYER_COMBAT_DAMAGE_SPELLS.map((entry) => [entry.name, entry] as const))(
    '%s',
    (name, entry) => {
      const spell = getSpellById(entry.id);
      expect(spell?.name).toBe(name);
      const kind = spell?.attackType ? 'attack' : spell?.saveAbility ? 'save' : 'auto-hit';
      expect(entry.kind).toBe(kind);
      expect(entry.saveAbility?.toLowerCase()).toBe(spell?.saveAbility);
      expect(!!entry.areaOfEffect).toBe(!!spell?.areaOfEffect);
      expect(assessPlayerCombatSpell(entry.id, name, spell?.level || null).castable).toBe(true);
    },
  );

  it.each([
    ['I attack the twig blight', undefined],
    ['I use my sword on the twig blight', undefined],
    ['I inflict wounds on the wolf with my axe', undefined],
    ['I cast Blight on the wolf', 'blight'],
    ['I use a 5th-level Blight on the wolf', 'blight'],
    ['I cast Inflict Wounds on the wolf', 'inflict-wounds'],
    ['I cast Fire Bolt at the twig blight', 'fire-bolt'],
    ['I throw Produce Flame at the wolf', 'produce-flame'],
  ])('%s names %s', (words, id) => {
    expect(findPlayerCombatSpellInText(words)?.id).toBe(id);
  });
});
