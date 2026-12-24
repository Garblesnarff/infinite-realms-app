import { describe, expect, it } from 'bun:test';

import {
  type CombatEngineResult,
  formatCombatEngineOutcome,
  formatCombatEngineParts,
} from './combat-outcome-transcript';
import { damageRollText } from './damage-parts';
import { damageEffectText, engineCardDamageText } from './engine-result-card';

/** A Smite hit as the attack resolver reports it: 7 weapon slashing + 11 radiant from 2d8. */
const SMITE_HIT: CombatEngineResult = {
  resolvedAs: 'attack',
  actorName: 'Esme Aldgate',
  targetName: 'Orc',
  d20: 15,
  attackBonus: 5,
  totalAttackRoll: 20,
  targetAC: 13,
  hit: true,
  isCritical: false,
  finalDamage: 18,
  damageType: 'slashing',
  damageParts: [
    { damageType: 'slashing', amount: 7 },
    { damageType: 'radiant', amount: 11, source: 'Divine Smite', dice: '2d8' },
  ],
  targetNewHp: 482,
  targetIsConscious: true,
  targetIsDead: false,
};

const ACTION = { actor_id: 'paladin-1', action_type: 'attack', target_id: 'orc-1' };
const ROSTER = [
  { id: 'paladin-1', name: 'Esme Aldgate', participantType: 'player' },
  { id: 'orc-1', name: 'Orc', participantType: 'monster' },
];

describe('Divine Smite damage parts (#1522)', () => {
  it('the card effect line names both parts and the total', () => {
    expect(damageEffectText(SMITE_HIT)).toBe(
      '7 slashing + 11 radiant (Divine Smite 2d8) = 18 damage',
    );
  });

  it('the engine line names both parts and does not label the whole total as weapon damage', () => {
    const line = formatCombatEngineOutcome(ACTION, SMITE_HIT, ROSTER) ?? '';
    expect(line).toContain('7 slashing + 11 radiant (Divine Smite 2d8) = 18 damage.');
    expect(line).not.toContain('18 slashing damage');
  });

  it('a hit with no rider keeps the single-type line', () => {
    const plain: CombatEngineResult = { ...SMITE_HIT, finalDamage: 7, damageParts: undefined };
    expect(damageEffectText(plain)).toBe('7 slashing damage');
    expect(formatCombatEngineOutcome(ACTION, plain, ROSTER) ?? '').toContain('7 slashing damage.');
  });
});

describe('damage dice on the card (#2134)', () => {
  it('names each rider beside its own dice', () => {
    const [{ card }] = formatCombatEngineParts(
      ACTION,
      {
        ...SMITE_HIT,
        damageRolls: [
          { dice: '1d8', faces: [4], modifier: 3 },
          { source: 'Divine Smite', dice: '2d8', faces: [5, 6], modifier: 0 },
        ],
      },
      ROSTER,
    );
    expect(engineCardDamageText(card)).toBe(
      'Damage dice: d8 4 + 3 = 7 · Divine Smite 2d8 5 + 6 = 11',
    );
  });

  it('keeps an old saved result with no dice as it was', () => {
    const [{ card }] = formatCombatEngineParts(ACTION, SMITE_HIT, ROSTER);
    expect(engineCardDamageText(card)).toBeNull();
    expect(card).not.toHaveProperty('damageRolls');
  });

  it('puts the dice on a spell card, and the line keeps the total', () => {
    const [{ line, card }] = formatCombatEngineParts(
      { actor_id: 'paladin-1', action_type: 'cast_spell', target_ids: ['orc-1'] },
      {
        results: [
          {
            spellName: 'Burning Hands',
            saveAbility: 'dexterity',
            saveRoll: 15,
            saveDC: 13,
            saved: true,
            hit: false,
            finalDamage: 5,
            damageType: 'fire',
            damageRolls: [
              { dice: '3d6', faces: [2, 6, 3], modifier: 0, changes: ['halved by the save'] },
            ],
          },
        ],
      },
      ROSTER,
    );
    expect(engineCardDamageText(card)).toBe('Damage dice: 3d6 2 + 6 + 3 = 11, halved by the save');
    expect(line).toContain('5 fire damage.');
    expect(line).not.toContain('3d6');
  });

  it('writes the halving of weapon and rider one time, and the note after every rider', () => {
    const [{ card }] = formatCombatEngineParts(
      ACTION,
      {
        ...SMITE_HIT,
        damageRolls: [
          { dice: '1d6', faces: [2], modifier: 3 },
          {
            source: 'Sneak Attack',
            dice: '1d6',
            faces: [3],
            modifier: 0,
            changes: ['together 8', 'halved to 4'],
          },
          { source: 'Hex', dice: '1d6', faces: [6], modifier: 0 },
        ],
        damageRollsNote: 'Whole hit limited to 9',
      },
      ROSTER,
    );
    expect(engineCardDamageText(card)).toBe(
      'Damage dice: d6 2 + 3 = 5 · Sneak Attack d6 3, together 8, halved to 4 · Hex d6 6 · Whole hit limited to 9',
    );
  });

  it('keeps a sum below 0 only where a rider makes up for it', () => {
    const weak = { dice: '1d4', faces: [1], modifier: -3 };
    expect(damageRollText(weak)).toBe('d4 1 - 3 = 0');
    expect(damageRollText(weak, false)).toBe('d4 1 - 3 = -2');
  });

  it('writes one die, a minus and two changes plainly', () => {
    expect(damageRollText({ dice: '1d8', faces: [8], modifier: 0 })).toBe('d8 8');
    expect(damageRollText({ dice: '1d4', faces: [1], modifier: -1 })).toBe('d4 1 - 1 = 0');
    expect(
      damageRollText({ dice: '1d6', faces: [6], modifier: 2, changes: ['halved', 'limited to 3'] }),
    ).toBe('d6 6 + 2 = 8, halved, limited to 3');
  });
});
