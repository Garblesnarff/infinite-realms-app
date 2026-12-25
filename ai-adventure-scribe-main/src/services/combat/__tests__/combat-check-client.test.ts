import { beforeEach, describe, expect, it, vi } from 'vitest';

import { combatCheckMenuIntentBody } from '../../../../shared/test-fixtures/combat-check-menu-intent';
import { runDeclaredCombatCheck, skillCheckModifierFor } from '../combat-check-client';

import logger from '@/lib/logger';
import {
  CombatIntentRefusedError,
  executeAuthoritativeCombatIntent,
} from '@/services/combat/combat-action-executor';
import { requestPlayerCheckRoll } from '@/services/combat/player-roll-bridge';
import { engineRollOutcome } from '@/services/combat/roll-outcome-display';

/**
 * The target of "grapple it" / "talk it down" is the one hostile on the board. The roster the
 * client holds has the player on it too (participant_type 'player'), so a resolver that counts the
 * whole roster sees two creatures and never resolves a pronoun (#2420).
 */

vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/services/combat/combat-action-executor', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  executeAuthoritativeCombatIntent: vi.fn(),
}));
vi.mock('@/services/combat/player-roll-bridge', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestPlayerCheckRoll: vi.fn(),
}));

const PLAYER = { id: 'p1', name: 'The Apprentice', participantType: 'player' };
const GOBLIN = { id: 'g1', name: 'Goblin', participantType: 'monster' };
const OGRE = { id: 'o1', name: 'Ogre', participantType: 'monster' };

const run = (message: string, participants: Array<Record<string, unknown>>) =>
  runDeclaredCombatCheck(message, {
    encounterId: 'encounter-1',
    actorId: PLAYER.id,
    actorLabel: PLAYER.name,
    participants: participants as never,
    checkModifier: 3,
    origin: 'typed',
  });

describe('which creature a check sentence names (#2420)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requestPlayerCheckRoll).mockResolvedValue({ d20: 12 });
    vi.mocked(executeAuthoritativeCombatIntent).mockResolvedValue({ engineLine: 'ok' });
  });

  it('"grapple it" with the player and one goblin posts a grapple on the goblin', async () => {
    const outcome = await run('grapple it', [PLAYER, GOBLIN]);

    expect(outcome.declared).toBe(true);
    expect(executeAuthoritativeCombatIntent).toHaveBeenCalledWith(
      'encounter-1',
      { type: 'check', actorId: PLAYER.id, checkKind: 'grapple', targetId: GOBLIN.id, d20: 12 },
      'dm',
      undefined,
      'typed',
    );
  });

  it.each<[string, 'push' | undefined]>([
    ['I shove the goblin back', 'push'],
    ['I shove the goblin away from me', 'push'],
    ['shove it off the ledge', 'push'],
    ['I push the goblin', 'push'],
    ['I ram the goblin into the wall', 'push'],
    ['I push the goblin down the stairs', 'push'],
    ['I shove the goblin over the edge', 'push'],
    ['I push the goblin 5 feet', 'push'],
    // Prone is the engine's own answer, so the wire stays as it was.
    ['I shove the goblin', undefined],
    ['I shove the goblin prone', undefined],
    ['I push the goblin over', undefined],
    ['I push the goblin down', undefined],
    ['I shove the goblin off its feet', undefined],
    ['I push the goblin to the ground', undefined],
    ['I shove the goblin onto its back', undefined],
    ['I shove the goblin and step back', undefined],
    ['I shove the goblin with my back', undefined],
  ])('#2236 the words choose the shove: "%s"', async (words, shoveOutcome) => {
    await run(words, [PLAYER, GOBLIN]);
    const [, intent, source, , origin] = vi.mocked(executeAuthoritativeCombatIntent).mock.calls[0];
    // The server's test posts this same body through the real route.
    expect({ intent, source, origin }).toEqual(
      combatCheckMenuIntentBody('shove', {
        actorId: PLAYER.id,
        targetId: GOBLIN.id,
        d20: 12,
        origin: 'typed',
        ...(shoveOutcome ? { shoveOutcome } : {}),
      }),
    );
  });

  it('"talk it down" with the player and one goblin posts a parley on the goblin', async () => {
    await run('talk it down', [PLAYER, GOBLIN]);

    expect(executeAuthoritativeCombatIntent).toHaveBeenCalledWith(
      'encounter-1',
      expect.objectContaining({ checkKind: 'parley', targetId: GOBLIN.id }),
      'dm',
      undefined,
      'typed',
    );
  });

  it('with two hostiles "grapple it" is ambiguous: nothing is rolled or posted, and it is logged', async () => {
    const outcome = await run('grapple it', [PLAYER, GOBLIN, OGRE]);

    expect(outcome).toEqual({ declared: false, reason: 'no_target_actor' });
    expect(requestPlayerCheckRoll).not.toHaveBeenCalled();
    expect(executeAuthoritativeCombatIntent).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      '[CombatCheck] mid-combat check not resolved',
      expect.objectContaining({ reason: 'no_target_actor' }),
    );
  });

  it('a hostile that is already down is not a candidate', async () => {
    await run('grapple it', [PLAYER, { ...GOBLIN, currentHitPoints: 0 }, OGRE]);

    expect(executeAuthoritativeCombatIntent).toHaveBeenCalledWith(
      'encounter-1',
      expect.objectContaining({ checkKind: 'grapple', targetId: OGRE.id }),
      'dm',
      undefined,
      'typed',
    );
  });

  it('"break free" names no target: with two hostiles it still posts an escape', async () => {
    await run('break free of the grapple', [PLAYER, GOBLIN, OGRE]);

    expect(executeAuthoritativeCombatIntent).toHaveBeenCalledWith(
      'encounter-1',
      { type: 'check', actorId: PLAYER.id, checkKind: 'escape', d20: 12 },
      'dm',
      undefined,
      'typed',
    );
  });

  it('an engine refusal comes back as the reason, not as a thrown turn', async () => {
    vi.mocked(executeAuthoritativeCombatIntent).mockRejectedValue(
      new CombatIntentRefusedError('The Apprentice (medium) cannot shove Ogre (huge).', 422, {
        reason: 'check_target_too_large',
      }),
    );

    const outcome = await run('shove the goblin', [PLAYER, GOBLIN]);

    expect(outcome).toEqual({
      declared: true,
      reason: 'refused',
      message: 'The Apprentice (medium) cannot shove Ogre (huge).',
    });
  });

  it('publishes the returned engine check result to the matching roll', async () => {
    vi.mocked(requestPlayerCheckRoll).mockResolvedValue({
      d20: 12,
      rollId: 'engine-check-integration',
    });
    vi.mocked(executeAuthoritativeCombatIntent).mockResolvedValue({
      kind: 'shove',
      success: false,
      actorRoll: { d20: 12, modifier: 3, total: 15 },
      opposedBy: 16,
    });
    await run('shove the goblin', [PLAYER, GOBLIN]);
    expect(engineRollOutcome('engine-check-integration')).toEqual({
      rollId: 'engine-check-integration',
      kind: 'check',
      d20: 12,
      bonus: 3,
      total: 15,
      success: false,
      isCritical: false,
    });
  });

  it('a failure that is not a refusal still throws', async () => {
    vi.mocked(executeAuthoritativeCombatIntent).mockRejectedValue(new Error('network down'));

    await expect(run('shove the goblin', [PLAYER, GOBLIN])).rejects.toThrow('network down');
  });
});

it('#1010 shows the engine Athletics modifier for a shover, including hydrated scores and proficiency', () => {
  expect(
    skillCheckModifierFor(
      { abilityScores: { strength: { modifier: 2 }, dexterity: { modifier: 0 } } },
      'shove',
    ),
  ).toBe(2);
  expect(
    skillCheckModifierFor(
      { abilityScores: { str: 10, dex: 18 }, skillProficiencies: ['Athletics'], level: 1 },
      'shove',
    ),
  ).toBe(2);
});

describe('#1017 uses full scores, the named skill, and the participant level', () => {
  it('adds level-5 Athletics proficiency to grapple', () => {
    expect(
      skillCheckModifierFor(
        {
          abilityScores: { strength: { score: 18, modifier: 4 } },
          skillProficiencies: ['Athletics'],
          level: 5,
        },
        'grapple',
      ),
    ).toBe(7);
  });

  it('uses the better proficient Athletics or Acrobatics escape check', () => {
    expect(
      skillCheckModifierFor(
        {
          abilityScores: {
            strength: { score: 14, modifier: 2 },
            dexterity: { score: 18, modifier: 4 },
          },
          skillProficiencies: ['Acrobatics'],
          level: 5,
        },
        'escape',
      ),
    ).toBe(7);
  });

  it('adds Stealth proficiency to a full Dexterity score for hide', () => {
    expect(
      skillCheckModifierFor(
        {
          abilityScores: { dexterity: { score: 14, modifier: 2 } },
          skillProficiencies: ['Stealth'],
          level: 5,
        },
        'hide',
      ),
    ).toBe(5);
  });

  it('uses the requested Charisma skill for persuasion', () => {
    expect(
      skillCheckModifierFor(
        {
          abilityScores: { charisma: { score: 14, modifier: 2 } },
          skillProficiencies: ['Persuasion'],
          level: 5,
        },
        'parley',
        'persuade',
      ),
    ).toBe(5);
  });
});
