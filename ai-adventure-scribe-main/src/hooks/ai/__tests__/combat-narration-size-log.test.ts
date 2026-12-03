/*
 * #905: the narration request logs its own size. Drives the real resolveDeclaredCombatActions for
 * a typed Fire Bolt (fetch stubbed with the shared engine-result fixture) and checks that the one
 * narration request logs one COMBAT_NARRATION_PAYLOAD_BYTES line, whose size is the byte length of
 * the exact message chatWithDM received.
 */
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/explicit-function-return-type */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PLAYER_SPELL_ATTACK_HITS } from '../../../../shared/test-fixtures/engine-results';

vi.mock('@/services/ai-service', () => ({
  AIService: {
    chatWithDM: vi.fn(
      async (): Promise<{ text: string; narrationSegments: any[] }> => ({
        text: 'The fire flies.',
        narrationSegments: [],
      }),
    ),
  },
}));

vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/services/combat/player-spell-cast', () => ({
  askPlayerForSpellCast: vi.fn(async () => ({ d20: 17, autoRolled: false, movementOnly: false })),
}));

const { resolveDeclaredCombatActions } = await import('../combat-resolution-step');
const { AIService } = await import('@/services/ai-service');
const { default: logger } = await import('@/lib/logger');

const PLAYER_ID = '8eeac28d-0000-4000-8000-000000000001';
const NPC_ID = 'b962bd05-0000-4000-8000-000000000002';
const PARTICIPANTS = [
  { id: PLAYER_ID, name: 'Rook', participantType: 'player' },
  { id: NPC_ID, name: 'Professor Umeboshi', participantType: 'monster' },
];

const engineResult = {
  ...PLAYER_SPELL_ATTACK_HITS,
  actorId: PLAYER_ID,
  actorName: 'Rook',
  targetId: NPC_ID,
  targetName: 'Professor Umeboshi',
  spellName: 'Fire Bolt',
};

const typedCast = {
  actor_id: PLAYER_ID,
  action_type: 'cast_spell' as const,
  target_ids: [NPC_ID],
  spell_id: 'fire-bolt',
  slot_level: null,
  weapon_id: null,
  movement_feet: 0,
};

const chatWithDM = (AIService as any).chatWithDM as ReturnType<typeof vi.fn>;

const resolve = () =>
  resolveDeclaredCombatActions({
    encounterId: 'encounter-1',
    combatActions: [typedCast],
    declarationText: 'I cast Fire Bolt at Professor Umeboshi.',
    aiContext: { sessionId: 'session-1', gameState: { isInCombat: true } },
    conversationHistory: [],
    participants: PARTICIPANTS,
    playerInputOrigin: 'typed',
    playerMessage: 'I cast Fire Bolt at Professor Umeboshi',
  });

describe('combat narration size log (#905)', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    chatWithDM.mockResolvedValue({ text: 'The fire flies.', narrationSegments: [] });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const stubFetch = () => {
    globalThis.fetch = vi.fn(async (_url: any, init?: any) => {
      const body = JSON.parse(init?.body ?? '{}');
      if (body.intent?.type === 'spell') {
        return { ok: true, status: 200, json: async () => ({ result: engineResult }) } as any;
      }
      if (body.intent?.type === 'end_turn') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            result: { currentParticipant: { id: NPC_ID, name: 'Professor Umeboshi' } },
          }),
        } as any;
      }
      return { ok: true, status: 200, json: async () => ({ result: {} }) } as any;
    }) as unknown as typeof fetch;
  };

  it('logs exactly one COMBAT_NARRATION_PAYLOAD_BYTES per narration request', async () => {
    stubFetch();
    await resolve();
    const payloadLogs = [
      ...(logger.info as any).mock.calls,
      ...(logger.warn as any).mock.calls,
    ].filter((c: any[]) => c[0] === 'COMBAT_NARRATION_PAYLOAD_BYTES');
    expect(chatWithDM).toHaveBeenCalledTimes(1);
    expect(payloadLogs).toHaveLength(1);
    const sentMessage: string = chatWithDM.mock.calls[0][0].message;
    expect(JSON.parse(sentMessage).authoritativeCombatResults[0].engineFact).toBeTruthy();
    expect(payloadLogs[0][1]).toEqual({
      sessionId: 'session-1',
      requestBytes: Buffer.byteLength(sentMessage),
      budgetBytes: 12_000,
      overBudget: false,
      gateRetry: false,
    });
  });
});
