/**
 * #157: every check line that the server words follows the target-number setting. With the
 * setting on, each string is the same, byte for byte, as before this rule reached it.
 */
import { describe, expect, test } from 'bun:test';

import { describeOutcome } from '../combat-check-outcome-text.js';
import { resolveDcCheck } from '../combat-check-rules.js';

import type { CharacterVitals } from '../../character-vitals-math.js';

process.env.DATABASE_URL ??= 'postgres://user:pass@localhost:5432/test';

const { describeConcentrationMaintained } = await import('../concentration-service.js');
const { resolveLethalAct } = await import('../../session/lethal-act-resolution.js');

const profile = { scores: { dex: 14, str: 14, cha: 12 }, level: 1 };

const check = (kind: 'hide' | 'persuade', opposedByLabel: string, showTargetNumbers: boolean) => {
  const resolution = resolveDcCheck({
    kind,
    actorProfile: profile,
    actorD20: 14,
    dc: 13,
    opposedByLabel,
    roll: () => 1,
  });
  return describeOutcome({
    resolution,
    consequence: kind === 'hide' ? 'Rook is hidden' : '',
    actorLabel: 'Rook',
    targetLabel: kind === 'hide' ? null : 'Goblin',
    ...(kind === 'persuade' ? { parleyDc: 13 } : {}),
    showTargetNumbers,
  });
};

const vitals: CharacterVitals = {
  characterId: 'hero-1',
  currentHitPoints: 20,
  maxHitPoints: 20,
  temporaryHitPoints: 0,
  isConscious: true,
  deathSavesSuccesses: 0,
  deathSavesFailures: 0,
  vitalState: 'standing',
  diedAt: null,
};

const lethal = (showTargetNumbers?: boolean) =>
  resolveLethalAct({
    proposal: {
      kind: 'saving_throw',
      ability: 'dexterity',
      dc: 15,
      purpose: 'Dexterity saving throw',
    },
    abilityScore: 10,
    vitals,
    natural: 16,
    ...(showTargetNumbers === undefined ? {} : { showTargetNumbers }),
  }).engineCard;

describe('mid-combat check (#157)', () => {
  test('hide, setting on: the same strings as before', () => {
    expect(check('hide', 'passive Perception 13', true)).toEqual({
      engineLine: 'Hide: 16 (nat 14+2) vs passive Perception 13 — success, Rook is hidden',
      dmEngineLine: 'Hide: 16 (nat 14+2) vs passive Perception 13 — success, Rook is hidden',
      dmFact:
        'Rook Hide: Hide: 16 (nat 14+2) vs passive Perception 13 — success, Rook is hidden. Tell this result; never contradict it.',
      result: 'success, Rook is hidden',
    });
  });

  test('hide, setting off: the DM gets no passive Perception; the player line is unchanged', () => {
    expect(check('hide', 'passive Perception 13', false)).toEqual({
      engineLine: 'Hide: 16 (nat 14+2) vs passive Perception 13 — success, Rook is hidden',
      dmEngineLine: 'Hide: 16 (nat 14+2) — success, Rook is hidden',
      dmFact:
        'Rook Hide: Hide: 16 (nat 14+2) — success, Rook is hidden. Tell this result; never contradict it.',
      result: 'success, Rook is hidden',
    });
  });

  test('parley: the same strings as before, setting on and off', () => {
    const line = 'Persuasion: 15 (nat 14+1) vs DC 13 — success';
    const on = check('persuade', 'DC 13', true);
    expect(on.dmEngineLine).toBe(line);
    expect(on.dmFact).toContain('Rook Persuasion check 15 against DC 13: success. ');
    const off = check('persuade', 'DC 13', false);
    expect(off.engineLine).toBe(line);
    expect(off.dmEngineLine).toBe('Persuasion: 15 (nat 14+1) — success');
    expect(off.dmFact).toContain('Rook Persuasion check 15: success. ');
  });
});

describe('concentration save line (#157)', () => {
  test('setting on: the same string as before', () => {
    const line = 'Mira maintains concentration on Bless (CON save 14 vs DC 10).';
    expect(describeConcentrationMaintained('Mira', 'Bless', 14, 10)).toBe(line);
    expect(describeConcentrationMaintained('Mira', 'Bless', 14, 10, true)).toBe(line);
  });

  test('setting off: no DC', () => {
    expect(describeConcentrationMaintained('Mira', 'Bless', 14, 10, false)).toBe(
      'Mira maintains concentration on Bless (CON save 14).',
    );
  });
});

describe('lethal act card (#157)', () => {
  test('setting on: the same strings as before', () => {
    for (const card of [lethal(), lethal(true)]) {
      expect(card.line).toBe('Dexterity saving throw: 16 vs DC 15, SUCCESS');
      expect(card.detail).toBe('16 vs DC 15');
    }
  });

  test('setting off: no DC', () => {
    const card = lethal(false);
    expect(card.line).toBe('Dexterity saving throw: 16, SUCCESS');
    expect(card.detail).toBe('16');
  });
});
