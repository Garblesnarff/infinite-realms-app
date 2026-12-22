/**
 * #2133: an action-bar action that ends the fight announces it once, so the DM can tell the end.
 * The hook and its executors are real; only `fetch` is stubbed, with the intent route's shapes.
 */
import { renderHook, act, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useCombatLegalActions, type LegalAction } from '../use-combat-legal-actions';

import { askPlayerForAttackDie } from '@/services/combat/player-attack-roll';

vi.mock('@/services/combat/player-attack-roll', () => ({ askPlayerForAttackDie: vi.fn() }));
vi.mock('@/services/combat/player-movement-remaining', () => ({
  actorMovementRemaining: vi.fn(async () => 30),
}));
vi.mock('@/features/game-session/contexts/inspiration-armed-context', () => ({
  useInspirationArmed: () => ({ armed: false, arm: vi.fn(), disarm: vi.fn() }),
}));
const smite = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('@/contexts/CombatContext', () => ({
  useCombat: () => ({
    state: {
      isInCombat: true,
      activeEncounter: {
        id: 'enc-1',
        sessionId: 'session-1',
        currentTurnParticipantId: 'pc-1',
        currentRound: 1,
        smiteChoice: smite.current,
        participants: [
          { id: 'pc-1', name: 'Hero', participantType: 'player' },
          { id: 'ape-1', name: 'Ape', participantType: 'monster' },
        ],
      },
    },
    refreshCombatState: vi.fn(),
  }),
}));

const ATTACK = {
  type: 'attack',
  label: 'Greataxe',
  weaponId: 'greataxe',
  targetIds: ['ape-1'],
} as LegalAction;
const FLEE = { type: 'flee', label: 'Flee' } as LegalAction;
const END_TURN = { type: 'end_turn', label: 'End turn' } as LegalAction;
const VICTORY = '⚙️ Engine: Combat ended — the last hostile was defeated.';

async function run(
  action: LegalAction | 'smite',
  result: Record<string, unknown>,
): Promise<ReturnType<typeof vi.fn>> {
  vi.mocked(askPlayerForAttackDie).mockResolvedValue({ d20: 15, autoRolled: false } as never);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const path = String(url);
    if (path.includes('/legal-actions'))
      return {
        ok: true,
        json: async () => ({ actorId: 'pc-1', actions: [ATTACK] }),
      } as Response;
    if (path.includes('/status'))
      return { ok: true, json: async () => ({ encounter: { version: 1 } }) } as Response;
    return { ok: true, json: async () => ({ accepted: true, result }) } as Response;
  });
  const onFightEnded = vi.fn();
  const hook = renderHook(() =>
    useCombatLegalActions({
      enabled: true,
      onSendMessage: vi.fn(async () => {}),
      onSendText: vi.fn(async () => {}),
      onFightEnded,
    }),
  );
  await waitFor(() => expect(hook.result.current.actions).toHaveLength(1));
  await act(async () => {
    if (action === 'smite') await hook.result.current.chooseSmite(1);
    else await hook.result.current.runAction(action);
  });
  return onFightEnded;
}

describe('an action that ends the fight (#2133)', () => {
  afterEach(() => {
    smite.current = undefined;
    vi.restoreAllMocks();
  });

  const hit = { hit: true, d20: 15, finalDamage: 15, targetNewHp: 0 };
  const won = { combatEnded: true, endedReason: 'last_hostile_defeated' };

  it('announces a killing blow once, with the engine end line', async () => {
    const ended = await run(ATTACK, { ...hit, ...won });
    expect(ended.mock.calls).toEqual([[VICTORY]]);
  });

  it('announces a killing blow made with a Divine Smite choice', async () => {
    smite.current = { id: 'smite-1', targetId: 'ape-1', slotLevels: [1] };
    const ended = await run('smite', { ...hit, ...won });
    expect(ended.mock.calls).toEqual([[VICTORY]]);
  });

  it('announces a flee that ends the fight', async () => {
    const ended = await run(FLEE, {
      exit: 'fled',
      combatEnded: true,
      endedReason: 'abandoned',
    });
    expect(ended.mock.calls).toEqual([
      ['⚙️ Engine: Combat ended — the party broke off and left the fight.'],
    ]);
  });

  it("announces a fight that ended in the creatures' turns after the action", async () => {
    const ended = await run(END_TURN, {
      npcTurns: { results: [], combatEnded: true, endedReason: 'player_down_stable' },
    });
    expect(ended.mock.calls).toEqual([
      ['⚙️ Engine: Combat ended — the party was knocked out but stable.'],
    ]);
  });

  it.each([
    ['an open fight', ATTACK, hit],
    [
      'a lost fight, which has its own end screen',
      END_TURN,
      { npcTurns: { results: [], combatEnded: true, endedReason: 'party_defeated' } },
    ],
    [
      'a fight something else had already ended',
      ATTACK,
      { ...won, encounterAlreadyConcluded: true },
    ],
  ])('says nothing for %s', async (_name, action, result) => {
    expect(await run(action as LegalAction, result)).not.toHaveBeenCalled();
  });
});
