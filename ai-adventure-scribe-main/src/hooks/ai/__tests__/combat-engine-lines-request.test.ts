/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import mainRequest from './fixtures/combat-narration-request-144.json';
import { buildNpcEngineMessage } from '../../../../shared/npc-engine-message';

/**
 * #144: showing the engine's lines early must not change what the DM is asked. The fixture was
 * captured by running this test against the resolution step as it was before the change.
 */
const { chatWithDM, execute } = vi.hoisted(() => ({
  chatWithDM: vi.fn(),
  execute: vi.fn(),
}));

vi.mock('@/services/ai-service', () => ({ AIService: { chatWithDM } }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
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
const NARRATION = 'The axe bites deep.';

const resolve = () =>
  resolveDeclaredCombatActions({
    encounterId: 'enc-1',
    sessionId: 'session-1',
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
    aiContext: { sessionId: 'session-1', gameState: {} } as any,
    conversationHistory: [],
    turnCount: 3,
  } as any);

/** Everything in the request but the clock-made id and time of the setup entry. */
const requestOf = (params: any) =>
  JSON.parse(
    JSON.stringify(params, (key, value) =>
      key === 'timestamp' || (key === 'id' && String(value).startsWith('resolution-setup-'))
        ? undefined
        : value,
    ),
  );

describe('the narration request with the early engine lines (#144)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    execute.mockResolvedValue({
      boundary: null,
      outcomes: [],
      result: {
        hit: true,
        d20: 15,
        attackBonus: 5,
        totalAttackRoll: 20,
        targetAC: 13,
        actorName: 'The Hero',
        targetName: 'Wolf',
        weaponResolution: { resolved: 'Greataxe' },
        finalDamage: 9,
        damageType: 'slashing',
        targetNewHp: 2,
        targetIsConscious: true,
      },
    });
  });

  it('sends the DM the same narration request as before', async () => {
    chatWithDM.mockResolvedValue({ text: NARRATION });
    await resolve();

    expect(chatWithDM).toHaveBeenCalledTimes(1);
    expect(requestOf(chatWithDM.mock.calls[0][0])).toEqual(mainRequest);
  });

  /**
   * #2160: the server's answer to the player's keyed attack also has the action id, the session id
   * and the action's saved row. The request must be the same text as for the answer without them.
   */
  const answered = async (result: any, creatureRows: any[] = []) => {
    const requests: string[] = [];
    for (const keyed of [false, true]) {
      chatWithDM.mockReset().mockResolvedValue({ text: NARRATION });
      execute.mockImplementation(async (_encounter: string, action: any) => {
        const message = buildNpcEngineMessage(
          [HERO, WOLF],
          1,
          { type: 'attack', actorId: HERO.id, targetId: WOLF.id },
          result,
        );
        const id = action.action_id;
        const own = { id: 'own-row', kind: 'player', actionId: id, ...message };
        const drained = creatureRows.length
          ? { npcTurns: { results: [], round: 1, engineRows: creatureRows } }
          : {};
        const plain = {
          ...result,
          ...drained,
          ...(creatureRows.length ? { engineRows: creatureRows } : {}),
        };
        const withKey = {
          ...result,
          actionId: id,
          engineRows: [own, ...creatureRows],
          sessionId: 'session-1',
          ...drained,
        };
        return { boundary: null, outcomes: [], result: keyed ? withKey : plain };
      });
      await resolve();
      requests.push(JSON.stringify(requestOf(chatWithDM.mock.calls[0][0])));
    }
    return requests;
  };
  const HIT_RESULT = {
    hit: true,
    d20: 15,
    attackBonus: 5,
    totalAttackRoll: 20,
    targetAC: 13,
    actorName: 'The Hero',
    targetName: 'Wolf',
    weaponResolution: { resolved: 'Greataxe' },
    finalDamage: 9,
    damageType: 'slashing',
    targetNewHp: 2,
    targetIsConscious: true,
  };

  it('is the same text when the server saved the row of the blow (#2160)', async () => {
    const [plain, keyed] = await answered(HIT_RESULT);
    expect(keyed).toBe(plain);
    expect(JSON.parse(keyed)).toEqual(mainRequest);
  });

  it('keeps the lines of the creatures the server ran before the blow (#2160)', async () => {
    const [plain, keyed] = await answered(HIT_RESULT, [
      { id: 'wolf-row', kind: 'npc', actionId: 'wolf-1', text: 'The wolf circles.' },
    ]);
    expect(keyed).toBe(plain);
    expect(keyed).toContain('The wolf circles.');
  });
});
