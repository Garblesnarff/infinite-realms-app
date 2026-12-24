/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * #2236: the telling of a resolved turn reads the board after the last action. The two contexts
 * follow the tactical-map context route (`server-bun/src/routes/v1/tactical-maps.ts`).
 */
const { chatWithDM, execute, getTelling } = vi.hoisted(() => ({
  chatWithDM: vi.fn(),
  execute: vi.fn(),
  getTelling: vi.fn(),
}));

vi.mock('@/services/ai-service', () => ({ AIService: { chatWithDM } }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/services/user-data-api', async (importOriginal) => {
  const original = await importOriginal<any>();
  return {
    ...original,
    userDataApi: { ...original.userDataApi, getTacticalMapForTelling: getTelling },
  };
});
vi.mock('@/services/combat/combat-action-executor', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  executeStructuredCombatActionWithBoundary: execute,
}));
vi.mock('@/services/combat/player-attack-roll', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  askPlayerForAttackDie: vi.fn().mockResolvedValue({ d20: 15, autoRolled: false }),
}));
vi.mock('@/services/combat/end-turn-already-moved', () => ({
  endTurnUnlessAlreadyMoved: vi.fn().mockResolvedValue({}),
}));
vi.mock('@/services/session-state-service', () => ({
  SessionStateService: { appendRollEvent: vi.fn() },
}));
const { resolveDeclaredCombatActions } = await import('../combat-resolution-step');

const HERO = { id: 'hero-1', name: 'The Hero', participantType: 'player' };
const WOLF = { id: 'wolf-1', name: 'Wolf', participantType: 'monster' };
const BEFORE =
  'bram|Bram@1,4 mv30/30 vs[wolf:40ft/LoS/c0/range]\n<engine_resolved_outcomes>\nWolf missed.\n</engine_resolved_outcomes>';
const AFTER = 'bram|Bram@7,4 mv0/30 vs[wolf:5ft/LoS/c0/melee]';

const tellingState = async (gameState: Record<string, unknown>, sessionId = 'session-1') => {
  await resolveDeclaredCombatActions({
    encounterId: 'enc-1',
    sessionId,
    combatActions: [
      {
        actor_id: HERO.id,
        action_type: 'attack',
        target_ids: [WOLF.id],
        weapon_id: 'greataxe',
        spell_id: null,
        slot_level: null,
        movement_feet: 0,
      },
    ],
    declarationText: 'You swing at the wolf.',
    participants: [HERO, WOLF],
    aiContext: { sessionId, gameState } as any,
    conversationHistory: [],
    turnCount: 3,
  } as any);
  return chatWithDM.mock.calls.at(-1)![0].context.gameState;
};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const declared = { isInCombat: true, tacticalContext: BEFORE, tacticalDeliveryToken: 'token-a' };

describe('the board of the telling (#2236)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    chatWithDM.mockResolvedValue({ text: 'The axe bites deep.' });
    execute.mockResolvedValue({
      boundary: null,
      outcomes: [],
      result: { hit: true, d20: 15, actorName: 'The Hero', targetName: 'Wolf', finalDamage: 9 },
    });
  });

  it('is the one after the last action, without the facts and the token of the declaration', async () => {
    getTelling.mockResolvedValue(reply({ tacticalContext: AFTER, deliveryToken: null }));
    expect(await tellingState(declared)).toEqual({
      isInCombat: true,
      tacticalContext: AFTER,
      resolutionOnly: true,
    });
    expect(getTelling).toHaveBeenCalledTimes(1);
    expect(getTelling.mock.calls[0].slice(0, 2)).toEqual(['session-1', 'hero-1']);
    // It is read after the engine has resolved, not before.
    expect(getTelling.mock.invocationCallOrder[0]).toBeGreaterThan(
      execute.mock.invocationCallOrder[0],
    );
    // The state of the declaration itself is not changed.
    expect(declared.tacticalContext).toBe(BEFORE);
  });

  it('brings the facts that no request has told yet, with their token', async () => {
    getTelling.mockResolvedValue(reply({ tacticalContext: AFTER, deliveryToken: 'token-b' }));
    expect(await tellingState(declared)).toEqual({
      isInCombat: true,
      tacticalContext: AFTER,
      tacticalDeliveryToken: 'token-b',
      resolutionOnly: true,
    });
  });

  it('is only the contract when the fight ended and its last action is not told yet', async () => {
    const contract = '<narration_contract>\n- attack x1\n</narration_contract>';
    getTelling.mockResolvedValue(reply({ tacticalContext: contract, deliveryToken: null }));
    const participants = [{ id: 'wolf-1', name: 'Wolf', hp: 11, conditions: ['prone'] }];
    const old = { ...declared, round: 2, currentTurnPlayerId: 'hero-1', participants };
    expect(await tellingState(old)).toEqual({
      isInCombat: true,
      participants: [{ id: 'wolf-1', name: 'Wolf', conditions: ['prone'] }],
      tacticalContext: contract,
      resolutionOnly: true,
    });
    // The declaration's own state is not changed: later steps of the turn read it.
    expect(old.participants[0].hp).toBe(11);
  });

  it('is gone when the fight has no board left', async () => {
    getTelling.mockResolvedValue(reply({ error: 'No active tactical map' }, 404));
    expect(await tellingState(declared)).toEqual({ isInCombat: true, resolutionOnly: true });
  });

  it.each([
    ['a server error', () => getTelling.mockResolvedValue(reply({}, 500))],
    ['a lost connection', () => getTelling.mockRejectedValue(new Error('offline'))],
  ])('stays the old one after %s, and the turn is told', async (_name, arrange) => {
    arrange();
    expect((await tellingState(declared)).tacticalContext).toBe(BEFORE);
  });

  it('is not asked for when the declaration had no board', async () => {
    expect(await tellingState({ isInCombat: true })).toEqual({
      isInCombat: true,
      resolutionOnly: true,
    });
    expect(getTelling).not.toHaveBeenCalled();
  });
});
