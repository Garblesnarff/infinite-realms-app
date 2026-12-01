/*
 * Coverage proof for #1391 (passes on main). The path #1786 covers: the response to a typed
 * cast's intent POST is lost after the server ran it, and fetchWithAuth retries. The retry
 * carries the same x-request-id and the same body, so the server replays the stored response
 * instead of casting again, and the DM is told about one cast. The server half (a same-id retry
 * replays, it does not re-execute) is proved by dash-intent.real-db.test.ts; the claim in
 * intents.ts runs before executeCombatIntent for every intent type, a cast included.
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

describe('typed cast single delivery (#1391)', () => {
  const originalFetch = globalThis.fetch;
  let spellPostCount = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    spellPostCount = 0;
    chatWithDM.mockResolvedValue({ text: 'The fire flies.', narrationSegments: [] });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const stubFetch = (dropFirst: boolean) => {
    globalThis.fetch = vi.fn(async (_url: any, init?: any) => {
      const body = JSON.parse(init?.body ?? '{}');
      if (body.intent?.type === 'spell') {
        spellPostCount += 1;
        if (dropFirst && spellPostCount === 1) {
          throw new TypeError('Failed to fetch');
        }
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

  it('a) dropped intent response retried with same id delivers the typed cast once', async () => {
    stubFetch(true);
    await resolve();
    const fetchMock = globalThis.fetch as any;
    const spellCalls = fetchMock.mock.calls.filter((c: any) => {
      try {
        return JSON.parse(c[1]?.body ?? '{}').intent?.type === 'spell';
      } catch {
        return false;
      }
    });
    expect(spellCalls).toHaveLength(2);
    const ids = spellCalls.map((c: any) => c[1].headers['x-request-id']);
    expect(ids[0]).toBe(ids[1]);
    expect(String(ids[0])).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    const bodies = spellCalls.map((c: any) => c[1].body);
    expect(bodies[0]).toBe(bodies[1]);
    const told = JSON.parse(chatWithDM.mock.calls[0][0].message);
    expect(told.authoritativeCombatResults).toHaveLength(1);
    expect(told.authoritativeCombatResults[0].action.action_type).toBe('cast_spell');
    expect(told.authoritativeCombatResults[0].engineFact).toBeTruthy();
    expect(told.refusedActions).toBeUndefined();
  }, 10000);

  it('b) no drop: one cast-intent POST, one cast entry', async () => {
    stubFetch(false);
    await resolve();
    const fetchMock = globalThis.fetch as any;
    const spellCalls = fetchMock.mock.calls.filter((c: any) => {
      try {
        return JSON.parse(c[1]?.body ?? '{}').intent?.type === 'spell';
      } catch {
        return false;
      }
    });
    expect(spellCalls).toHaveLength(1);
    const told = JSON.parse(chatWithDM.mock.calls[0][0].message);
    expect(told.authoritativeCombatResults).toHaveLength(1);
    expect(told.authoritativeCombatResults[0].action.action_type).toBe('cast_spell');
  });
});
