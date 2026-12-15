/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * #2047 defect 3: a player's turn passed with no action. A typed move ("I close in on it") comes
 * back from the DM as a declared `move` for the player. The engine moves the token and tells the
 * DM to "keep the action unused", but the client then crossed the turn boundary and sent
 * `end_turn` for the player with source 'dm', so the turn ended with the Action never spent.
 *
 * Moving does not end a turn (SRD 5.1, "Movement and Position"). The movement-only result already
 * keeps the player on their turn; a declared move must do the same.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { resolveDeclaredCombatActions } from '../combat-resolution-step';

vi.mock('@/services/ai-service', () => ({
  AIService: {
    chatWithDM: vi.fn(async (): Promise<{ text: string }> => ({ text: 'You close the distance.' })),
  },
}));

const PLAYER_ID = '8eeac28d-0000-4000-8000-000000000011';
const NPC_ID = 'b962bd05-0000-4000-8000-000000000012';
const PARTICIPANTS = [
  { id: PLAYER_ID, name: 'Rook', participantType: 'player' },
  { id: NPC_ID, name: 'The Jersey Devil', participantType: 'monster' },
];

/** The declared move, in the shape `combat-action-executor` turns into a `move` intent. */
const playerMove = {
  actor_id: PLAYER_ID,
  action_type: 'move' as const,
  target_ids: [],
  weapon_id: null,
  spell_id: null,
  slot_level: null,
  movement_feet: 30,
  x: 7,
  y: 4,
};

describe('a declared player move keeps the turn (#2047)', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.clearAllMocks();
  });

  it('sends the move and no end_turn: the Action is still the player’s to spend', async () => {
    globalThis.fetch = vi.fn(async (_url: any, init?: any) => {
      const body = JSON.parse(init?.body ?? '{}');
      if (body.intent?.type === 'move') {
        // The server's move result: the token moved, nothing was claimed.
        return {
          ok: true,
          status: 200,
          json: async () => ({
            result: { applied: true, action: 'move', path: [{ x: 7, y: 4 }], interrupted: false },
          }),
        } as any;
      }
      return { ok: true, status: 200, json: async () => ({ result: {} }) } as any;
    }) as unknown as typeof fetch;

    await resolveDeclaredCombatActions({
      encounterId: 'encounter-1',
      combatActions: [playerMove],
      declarationText: 'You close the distance.',
      aiContext: { gameState: { isInCombat: true } },
      conversationHistory: [],
      participants: PARTICIPANTS,
      playerInputOrigin: 'typed',
      playerMessage: 'I move closer to it.',
    });

    const types = (globalThis.fetch as any).mock.calls
      .map((call: any) => JSON.parse(call[1]?.body ?? '{}').intent?.type)
      .filter(Boolean);
    expect(types).toContain('move');
    expect(types).not.toContain('end_turn');
  });

  // A move a reaction stopped (the blow can down the hero) or a move that recorded an exit is
  // not a plain step: the turn still ends, so the death-save flow and the creatures run.
  it.each([
    ['stopped by a reaction', { applied: true, action: 'move', path: [], interrupted: true }],
    [
      'that left the fight',
      { applied: true, action: 'move', path: [], interrupted: false, exit: 'fled' },
    ],
  ])('a move %s still ends the turn', async (_label, moveResult) => {
    globalThis.fetch = vi.fn(async (_url: any, init?: any) => {
      const body = JSON.parse(init?.body ?? '{}');
      if (body.intent?.type === 'move') {
        return { ok: true, status: 200, json: async () => ({ result: moveResult }) } as any;
      }
      return { ok: true, status: 200, json: async () => ({ result: {} }) } as any;
    }) as unknown as typeof fetch;

    await resolveDeclaredCombatActions({
      encounterId: 'encounter-1',
      combatActions: [playerMove],
      declarationText: 'You move.',
      aiContext: { gameState: { isInCombat: true } },
      conversationHistory: [],
      participants: PARTICIPANTS,
      playerInputOrigin: 'typed',
      playerMessage: 'I run for the door.',
    });

    const types = (globalThis.fetch as any).mock.calls
      .map((call: any) => JSON.parse(call[1]?.body ?? '{}').intent?.type)
      .filter(Boolean);
    expect(types).toEqual(['move', 'end_turn']);
  });
});
