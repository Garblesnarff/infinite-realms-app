import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAIResponse } from '../use-ai-response';

import type * as AiServiceModule from '@/services/ai-service';
import type { ChatMessage } from '@/types/game';

import { AIService } from '@/services/ai-service';
import { userDataApi } from '@/services/user-data-api';

/**
 * #2356: the second try of a reply that tells a roll the wrong way, through the real hook, the real
 * log reader and writer, and the real rule. The session row is a stand-in that keeps the log, as the
 * server does (`roll-log-kept-2356.real-db.test.ts` proves that on the real route).
 */
const row = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));

vi.mock('@/hooks/ai/dm-actions-handler', () => ({
  handleDmActionsAndTransitions: vi.fn(async (params: { result: { text: string } }) => ({
    result: params.result,
    responseText: params.result.text,
    narrationSegments: [],
    isInCombat: false,
    activeEncounter: null,
  })),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ userPlan: 'pro' }) }));
vi.mock('@/contexts/CombatContext', () => ({
  useCombat: () => ({
    state: { isInCombat: false, activeEncounter: null },
    refreshCombatState: vi.fn(async () => null),
  }),
}));
vi.mock('@/contexts/GameContext', () => ({
  useGame: () => ({
    state: { currentPhase: 'exploration', diceRollQueue: { pendingRolls: [] } },
    setGamePhase: vi.fn(),
  }),
}));
vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({ state: { character: null } }),
}));
vi.mock('@/services/user-data-api', () => ({
  userDataApi: {
    getSessionContext: vi.fn(),
    getSession: vi.fn(async () => ({ session_state: row.state })),
    updateSession: vi.fn(async (_id: string, body: { session_state: Record<string, unknown> }) => {
      row.state = body.session_state;
    }),
    getTacticalMapContext: vi.fn(),
    detectDeclaredAttack: vi.fn(),
  },
}));
vi.mock('@/services/roll-manager', () => ({ RollManager: { recordRollResult: vi.fn() } }));
vi.mock('@/services/ai-service', async (importOriginal) => {
  const actual = await importOriginal<typeof AiServiceModule>();
  return {
    isRollOutcomeStale: actual.isRollOutcomeStale,
    AIService: { chatWithDM: vi.fn(), lastRequestId: vi.fn(() => 'req-1') },
  };
});
vi.mock('@/services/memory-manager', () => ({
  MemoryManager: { getRelevantMemories: vi.fn().mockResolvedValue([]) },
}));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

type DmReply = Awaited<ReturnType<typeof AIService.chatWithDM>>;
const dm = vi.mocked(AIService.chatWithDM);
const reply = (text: string): DmReply =>
  ({ text, options: [], narrationSegments: [], dice_rolls: [], roll_requests: [] }) as DmReply;

const rolled = (success: boolean, retried = false): ChatMessage[] => [
  {
    text: 'Make a Stealth check.',
    sender: 'dm',
    timestamp: new Date(Date.now() - 60_000).toISOString(),
  },
  {
    text: `Stealth check to slip past the guard: 12 ${success ? 'success' : 'fail'}`,
    sender: 'player',
    context: {
      intent: 'dice_roll',
      // The saved row that Retry sends again has no dice on it.
      ...(retried
        ? {}
        : {
            diceRoll: {
              total: 12,
              dc: success ? 10 : 15,
              success,
              requestType: 'check',
              description: 'Stealth check to slip past the guard',
            },
          }),
    },
  } as ChatMessage,
];
const play = async (messages: ChatMessage[]): Promise<string> => {
  const { result } = renderHook(() => useAIResponse());
  return (await result.current.getAIResponse(messages, 'session-2356')).text;
};

/** Replies that follow the verdict. None of them may be sent back. */
const RIGHT = {
  failed: [
    'You fail. A twig snaps and the guard turns his lantern on you.',
    'You fail to slip past. "Who goes there?" the guard calls.',
    'The attempt fails, and the guard steps into your path.',
    'Your boot scrapes the stone. The guard is on his feet at once.',
    'Halfway across, a loose tile gives you away.',
    'The guard sees you. He does not shout yet.',
    'You are unsuccessful; the guard blocks the arch with his spear.',
    'It does not work. The lantern swings round and finds your face.',
    'You do not succeed. The guard whistles for his partner.',
    'You almost make it before the dog begins to bark.',
    'You trip, but you manage to catch your breath behind a barrel.',
    'The guard successfully spots you and raises the alarm.',
    'He succeeds in cutting off your way back.',
    'No luck. "Come out where I can see you," the guard says.',
    'You never had a chance: the gravel is loud as rain.',
    'The guard laughs. "Better men have tried that."',
    'You freeze too late. His eyes are already on you.',
  ],
  succeeded: [
    'You succeed. The guard yawns and looks the other way.',
    'You slip past the guard like a draught under a door.',
    'You manage to slip past the guard while he fills his pipe.',
    'The guard fails to notice you.',
    'The guard misses you by an arm’s length and walks on.',
    'You are successful; the arch is behind you now.',
    'Not a sound. The yard lies open before you.',
    'The guard scratches his neck and hums. You are already gone.',
    'You pass so close that you smell the onions on his breath.',
    'His lantern swings wide and shows only the empty wall.',
    'It works. On the far side, a cart hides you from the gate.',
    'Your steps fall between the strokes of the bell, and nobody turns.',
    'The dog lifts its head, sniffs, and goes back to sleep.',
    'Fail here and they would hang you, but the guard only coughs.',
    'You miss your old boots, but the bare feet are silent.',
    'The guard tries the door you left, and fails to open it.',
    'You reach the stair without a word from anyone.',
  ],
};
/** Replies that tell the opposite. Each one gets one second try. */
const WRONG = {
  failed: [
    'You succeed. The guard yawns and looks the other way.',
    'You succeeded in crossing the yard, and nobody turned.',
    'You manage to slip past the guard while he fills his pipe.',
    'You successfully slip past the guard.',
    'You lose your cap, but succeed in slipping past.',
  ],
  succeeded: [
    'You fail. A twig snaps and the guard turns his lantern on you.',
    'You failed to slip past, and the guard is on his feet.',
    'You are unsuccessful in your stealth; the guard blocks the arch.',
  ],
};
const CASES = [
  { verdict: 'failed' as const, success: false },
  { verdict: 'succeeded' as const, success: true },
];

describe('a reply that tells the roll the wrong way gets one second try (#2356)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    row.state = {};
    vi.mocked(userDataApi.getSessionContext).mockResolvedValue({
      id: 'session-2356',
      campaign_id: 'camp-1',
      character_id: 'char-1',
      campaign: { id: 'camp-1', name: 'Camp' },
      character: { id: 'char-1', name: 'Rook' },
    } as never);
  });

  for (const { verdict, success } of CASES) {
    it(`a roll that ${verdict}: a right reply is never sent back`, async () => {
      expect(RIGHT[verdict].length).toBeGreaterThan(15);
      for (const text of RIGHT[verdict]) {
        dm.mockReset().mockResolvedValueOnce(reply(text));
        expect([text, await play(rolled(success)), dm.mock.calls.length]).toEqual([text, text, 1]);
      }
    });

    it(`a roll that ${verdict}: a wrong reply is sent back once, and the second is used`, async () => {
      for (const text of WRONG[verdict]) {
        const second = RIGHT[verdict][0]!;
        dm.mockReset().mockResolvedValueOnce(reply(text)).mockResolvedValueOnce(reply(second));
        expect([text, await play(rolled(success))]).toEqual([text, second]);
        expect(dm).toHaveBeenCalledTimes(2);
        // Only the turn itself carries the player's dice; the second try names the violation.
        expect(dm.mock.calls[0]![0]).toMatchObject({ isDiceRollMessage: true });
        expect(dm.mock.calls[1]![0].narrationViolation).toBeTruthy();
      }
    });
  }

  it('a Retry of the roll is checked too, and its request stays as it was', async () => {
    dm.mockRejectedValueOnce(new Error('no answer'));
    await expect(play(rolled(false))).rejects.toThrow();

    dm.mockReset()
      .mockResolvedValueOnce(reply(WRONG.failed[0]!))
      .mockResolvedValueOnce(reply(RIGHT.failed[0]!));
    expect(await play(rolled(false, true))).toBe(RIGHT.failed[0]);
    expect(dm).toHaveBeenCalledTimes(2);
    // Without this the prompt of a Retry would get `lastRollOutcome`, which it never had.
    expect(dm.mock.calls[0]![0]).not.toHaveProperty('isDiceRollMessage');
  });
});
