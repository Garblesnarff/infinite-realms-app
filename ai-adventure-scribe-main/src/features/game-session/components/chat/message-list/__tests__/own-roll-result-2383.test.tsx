/**
 * #2383: a roll by "/roll" or the dice button says its number: in the words that the DM reads, in
 * the saved row, and in the story after a reload. The real command handler, the real save queue
 * and the real story row; the DM is a stub and the dice faces are fixed at the rng.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DAMAGE_ROLL_PLAYER_SAVE,
  OWN_ROLL_PLAYER_SAVE,
} from '../../../../../../../shared/test-fixtures/dice-roll-player-save';
import { engineLineFromDiceRoll } from '../engine-line-model';

import type { ChatMessage, MessageContext } from '@/types/game';

import { useMessageCommandHandler } from '@/features/game-session/components/game/message/use-message-command-handler';
import {
  CONTEXT_FIELD_ON_SAVE,
  persistableContext,
  useMessageQueue,
} from '@/hooks/use-message-queue';
import { rollDie } from '@/utils/rng';

const sendMessage = vi.fn(async (_message: ChatMessage) => {});
const getAIResponse = vi.fn();
const { saveSessionMessages } = vi.hoisted(() => ({ saveSessionMessages: vi.fn() }));

vi.mock('@/services/user-data-api', () => ({ userDataApi: { saveSessionMessages } }));
vi.mock('uuid', () => ({ v4: () => '23830000-0000-4000-8000-000000000001' }));
vi.mock('@/utils/rng', () => ({ rollDie: vi.fn() }));
vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({ state: { character: null } }),
}));
vi.mock('@/contexts/MemoryContext', () => ({
  useMemoryContext: () => ({ extractMemories: vi.fn() }),
}));
vi.mock('@/contexts/MessageContext', () => ({
  useMessageContext: () => ({ sendMessage, messages: [] }),
}));
vi.mock('@/hooks/use-ai-response', () => ({ useAIResponse: () => ({ getAIResponse }) }));

/** The row that the command writes in the story. */
const roll = async (command: string, faces: number[]): Promise<ChatMessage> => {
  vi.mocked(rollDie).mockReset();
  for (const face of faces) vi.mocked(rollDie).mockReturnValueOnce(face);
  const { result } = renderHook(() =>
    useMessageCommandHandler({ sessionId: 's-2383', updateGameSessionState: vi.fn() }),
  );
  await result.current.handleDiceCommand(command);
  return sendMessage.mock.calls[0]![0];
};

beforeEach(() => {
  vi.clearAllMocks();
  getAIResponse.mockResolvedValue({ text: 'The DM answers.', sender: 'dm' });
  saveSessionMessages.mockResolvedValue({ messages: [] });
});

describe("the player's own roll says its number (#2383)", () => {
  it.each([
    ['/roll 1d20', [17], 'Rolled 1d20: 17'],
    ['/roll 1d20+3', [17], 'Rolled 1d20+3: 17 + 3 = 20'],
    ['/r d20-5', [2], 'Rolled 1d20-5: 2 - 5 = -3'],
    ['/roll 2d6', [4, 5], 'Rolled 2d6: 4 + 5 = 9'],
    ['/roll 2d6-1', [4, 5], 'Rolled 2d6-1: 4 + 5 - 1 = 8'],
    ['/roll d100', [57], 'Rolled 1d100: 57'],
    ['/roll 1d20+3 adv', [4, 17], 'Rolled 1d20+3 with advantage (4 and 17): 17 + 3 = 20'],
    ['/roll 1d20 dis', [4, 17], 'Rolled 1d20 with disadvantage (4 and 17): 4'],
    ['/roll 2d6 adv', [4, 5], 'Rolled 2d6: 4 + 5 = 9'],
    ['/roll 1d20+2 "Initiative"', [15], 'Rolled 1d20+2: 15 + 2 = 17 for Initiative'],
    ['/roll 100d6+3', Array<number>(100).fill(3), 'Rolled 100d6+3: 300 + 3 = 303'],
  ])('%s', async (command, faces, words) => {
    const row = await roll(command, faces);
    expect(row.text).toBe(words);
    // The DM gets the same words.
    expect(getAIResponse.mock.calls[0]![0].at(-1).text).toBe(words);
  });

  it.each(['/roll 0d6', '/roll 999d999', '/roll 1d7', '/roll 1d20+3 to look for traps'])(
    '%s rolls nothing and says why',
    async (command) => {
      const row = await roll(command, []);
      expect(row.sender).toBe('system');
      expect(row.text).toMatch(/must be|outside|Invalid/);
      expect(getAIResponse).not.toHaveBeenCalled();
    },
  );

  it('saves the dice, and the row reads the same after a reload', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(OWN_ROLL_PLAYER_SAVE.timestamp));
    const row = await roll('/roll 1d20+3 adv', [4, 17]);
    const client = new QueryClient();
    const { result } = renderHook(() => useMessageQueue('session-1'), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await act(async () => {
      await result.current.messageMutation.mutateAsync(row);
    });
    vi.useRealTimers();

    const body = saveSessionMessages.mock.calls[0]![1];
    expect(body).toStrictEqual(OWN_ROLL_PLAYER_SAVE);
    const reloaded = (JSON.parse(JSON.stringify(body)) as { context: MessageContext }).context;
    expect(engineLineFromDiceRoll(reloaded.diceRoll!).math).toBe('17 + 3 = 20');
  });

  it('leaves the answer to a roll request as it was: the server has its verdict', () => {
    const { diceRoll } = OWN_ROLL_PLAYER_SAVE.context;
    for (const context of [
      { rollRequestId: DAMAGE_ROLL_PLAYER_SAVE.context.rollRequestId, diceRoll },
      { diceRoll: { ...diceRoll, requestType: 'check' } },
    ])
      expect(persistableContext({ text: '', sender: 'player', context })).not.toHaveProperty(
        'diceRoll',
      );
  });
});

describe('no context field is lost in silence (#2383)', () => {
  const sample: Record<keyof typeof CONTEXT_FIELD_ON_SAVE, unknown> = {
    location: 'mill',
    emotion: 'calm',
    intent: 'query',
    combat_transition: 'start',
    combatEngineBlocks: [{}],
    engineCards: [{}],
    combatEnded: true,
    tellsThroughRowId: 'row',
    storyReplyId: 'row',
    tellsThroughSequence: 4,
    rollRequests: [{}],
    actionOptions: ['Go'],
    narration_segments: [{ type: 'dm', text: 'Rain.' }],
    scene_spec: true,
    previouslyOn: true,
    handouts: [{}],
    diceRoll: OWN_ROLL_PLAYER_SAVE.context.diceRoll,
    combatData: { type: 'summary' },
  };
  const saved = (context: MessageContext): string =>
    JSON.stringify(persistableContext({ text: 'Rain.', sender: 'dm', context }));

  it.each(Object.entries(CONTEXT_FIELD_ON_SAVE))('%s is %s', (field, decision) => {
    const changes = saved({ [field]: sample[field as keyof typeof sample] }) !== saved({});
    expect(changes).toBe(decision === 'saved');
  });
});
