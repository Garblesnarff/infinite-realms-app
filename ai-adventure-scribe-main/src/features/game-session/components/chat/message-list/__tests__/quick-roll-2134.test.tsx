/**
 * #2134: a typed /roll, from the real command handler to the engine row.
 * The DM is a stub; the dice faces are fixed at the rng.
 */
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { engineLineFromDiceRoll } from '../engine-line-model';

import type { ChatMessage } from '@/types/game';

import { useMessageCommandHandler } from '@/features/game-session/components/game/message/use-message-command-handler';
import { rollDie } from '@/utils/rng';

const sendMessage = vi.fn(async (_message: ChatMessage) => {});
const getAIResponse = vi.fn();
const handleAsyncError = vi.fn();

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
vi.mock('@/utils/error-handler', () => ({
  handleAsyncError: (...args: unknown[]) => handleAsyncError(...args),
}));

const roll = async (command: string, faces: number[]): Promise<void> => {
  for (const face of faces) vi.mocked(rollDie).mockReturnValueOnce(face);
  const { result } = renderHook(() =>
    useMessageCommandHandler({ sessionId: 's-2134', updateGameSessionState: vi.fn() }),
  );
  await result.current.handleDiceCommand(command);
};

const rowFor = async (command: string, faces: number[]) => {
  await roll(command, faces);
  return engineLineFromDiceRoll(sendMessage.mock.calls[0]![0].context!.diceRoll!);
};

beforeEach(() => {
  vi.clearAllMocks();
  getAIResponse.mockResolvedValue({ text: 'The DM answers.', sender: 'dm' });
});

describe('quick /roll row (#2134)', () => {
  it.each([
    ['/roll 2d6', [6, 6], '6 + 6 = 12'],
    ['/roll 1d6+2', [4], '4 + 2 = 6'],
    ['/roll 2d6+0', [4, 2], '4 + 2 = 6'],
    ['/roll 2d6-1', [4, 2], '4 + 2 − 1 = 5'],
  ])('%s shows each die', async (command, faces, math) => {
    expect((await rowFor(command, faces)).math).toBe(math);
  });

  it('a d100 has no DC, so it is rolled, not passed or failed', async () => {
    const row = await rowFor('/roll 1d100', [88]);
    expect(row.outcome).toBe('info');
    expect(row.pill).toBe('Rolled');
  });

  it('saves no empty DM reply, and reports no failure for it', async () => {
    getAIResponse.mockResolvedValue({ text: '', sender: 'dm' });
    await roll('/roll 1d100', [20]);

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(handleAsyncError).not.toHaveBeenCalled();
  });

  it('shows the engine notice of a turn that has no DM text', async () => {
    getAIResponse.mockResolvedValue({
      text: '',
      sender: 'dm',
      localNotices: [{ text: 'You cannot rest during a fight.', persist: true }],
    });
    await roll('/roll 1d20', [12]);

    expect(sendMessage.mock.calls[1]![0]).toMatchObject({
      text: 'You cannot rest during a fight.',
      sender: 'system',
      persist: true,
    });
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it('gives the DM the roll once when the chat already holds its unsaved copy', async () => {
    await roll('/roll 1d100', [20]);

    const history = getAIResponse.mock.calls[0]![0] as ChatMessage[];
    const saved = sendMessage.mock.calls[0]![0];
    expect(saved.id).toBeTruthy();
    expect(history.filter((row) => row.id === saved.id)).toHaveLength(1);
  });

  it('says the roll is saved when only the DM answer fails', async () => {
    getAIResponse.mockRejectedValue(new Error('no answer'));
    await roll('/roll 1d100', [20]);

    const text = 'Your roll is saved, but the DM did not answer. You can keep playing.';
    expect(handleAsyncError.mock.calls[0]![1]).toMatchObject({ userMessage: text });
    expect(sendMessage.mock.calls[1]![0]).toMatchObject({
      text,
      context: { intent: 'dice_roll_error' },
    });
  });
});
