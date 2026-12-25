/**
 * The self-cast gate's evidence matrix (#902, #2271).
 *
 * A spell with range Self and nothing to resolve against another creature is cast in a fight only
 * when the shared list has it. Each one has a rule in the engine (Blur, Expeditious Retreat, Pass
 * Without Trace) or changes only the story, and has a note that tells the player and the DM what it
 * does. Every other one is refused and costs nothing: Antimagic Field or Shapechange would take the
 * slot and do nothing in the fight. The sets are pinned spell by spell, so a new catalog spell forces
 * a decision.
 */
import { describe, expect, it } from 'vitest';

import { PLAYER_COMBAT_SELF_SPELLS } from '../../../../shared/player-combat-spells';
import { allSpells, assessPlayerCombatSpell, isSelfCastSpell } from '../spellData.js';

import type { Spell } from '../spellData.js';

const ADMITTED = [
  'blur',
  'comprehend-languages',
  'detect-evil-and-good',
  'detect-magic',
  'detect-poison-and-disease',
  'detect-thoughts',
  'expeditious-retreat',
  'locate-creature',
  'locate-object',
  'pass-without-trace',
];

const REFUSED = [
  // #2271: these took a slot and did nothing.
  'alter-self',
  'antilife-shell',
  'antimagic-field',
  'control-weather',
  'find-the-path',
  'friends',
  'mislead',
  'shapechange',
  'tree-stride',
  // Refused before #2271 too.
  'armor-of-agathys',
  'augury',
  'blade-ward',
  'blink',
  'commune',
  'commune-with-nature',
  'contingency',
  'disguise-self',
  'divination',
  'etherealness',
  'false-life',
  'glibness',
  'globe-of-invulnerability', // #2271: refused until its rule exists
  'holy-aura', // #2271: the same
  'legend-lore',
  'locate-animals-or-plants',
  'mirror-image',
  'misty-step',
  'see-invisibility',
  'shield',
  'speak-with-animals',
  'speak-with-plants',
  'time-stop',
  'tiny-hut',
  'wish',
];

/** The candidate pool the gate decides on: Self range and nothing to resolve against another creature. */
function candidates(): Spell[] {
  return allSpells.filter(
    (spell) =>
      /^self\b/i.test(spell.range.trim()) &&
      !spell.damage &&
      (!spell.damageByLevel || Object.keys(spell.damageByLevel).length === 0) &&
      !spell.attackType &&
      !spell.saveAbility &&
      !spell.areaOfEffect,
  );
}

describe('self-cast gate evidence matrix (#902)', () => {
  it('admits exactly the pinned set, no more and no less', () => {
    const admitted = candidates()
      .filter((spell) => isSelfCastSpell(spell))
      .map((spell) => spell.id)
      .sort();
    expect(admitted).toEqual([...ADMITTED].sort());
  });

  it('refuses exactly the pinned set', () => {
    const refused = candidates()
      .filter((spell) => !isSelfCastSpell(spell))
      .map((spell) => spell.id)
      .sort();
    expect(refused).toEqual([...REFUSED].sort());
  });

  it('every admitted spell is castable through the assessor, every refused one is not', () => {
    for (const spell of candidates()) {
      const verdict = assessPlayerCombatSpell(
        spell.id,
        spell.name,
        spell.level >= 1 ? spell.level : undefined,
      );
      expect({ id: spell.id, castable: verdict.castable }).toEqual({
        id: spell.id,
        castable: ADMITTED.includes(spell.id),
      });
    }
  });

  it('the two spells on the list that are not Self range are Light and Dancing Lights', () => {
    const others = PLAYER_COMBAT_SELF_SPELLS.filter(({ id }) => !ADMITTED.includes(id));
    expect(others.map(({ id }) => id).sort()).toEqual(['dancing-lights', 'light']);
  });

  it('every spell on the list has its catalog name, and fits in one action', () => {
    for (const { id, name } of PLAYER_COMBAT_SELF_SPELLS) {
      const spell = allSpells.find((each) => each.id === id);
      expect({ id, name: spell?.name }).toEqual({ id, name });
      expect(spell?.castingTime).toMatch(/^1 (?:bonus )?action$/);
    }
  });

  it('Spirit Guardians is no self cast: it has damage and a save, and no rule yet (#2271)', () => {
    const spell = allSpells.find((each) => each.id === 'spirit-guardians');
    expect(spell).toMatchObject({ saveAbility: 'wis', saveSuccess: 'half', damageType: 'radiant' });
    expect(spell?.damageByLevel).toMatchObject({ 3: '3d8', 4: '4d8', 9: '9d8' });
    expect(isSelfCastSpell(spell)).toBe(false);
    expect(assessPlayerCombatSpell('spirit-guardians', null, 3)).toMatchObject({
      castable: false,
      reason: 'unsupported_spell',
    });
  });

  it('the reported case and the two named exclusions sit on their decided sides', () => {
    expect(isSelfCastSpell(allSpells.find((spell) => spell.id === 'detect-magic'))).toBe(true);
    expect(isSelfCastSpell(allSpells.find((spell) => spell.id === 'false-life'))).toBe(false);
    expect(isSelfCastSpell(allSpells.find((spell) => spell.id === 'armor-of-agathys'))).toBe(false);
  });
});
