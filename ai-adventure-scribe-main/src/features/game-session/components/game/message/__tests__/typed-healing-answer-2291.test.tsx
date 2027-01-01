/**
 * #2291: a typed answer under the engine's question about a healing spell is the tap on that choice.
 * The real `handleSendMessage`; the send queue is stubbed, so the test reads what would be sent.
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { typedHealingChoice } from '../../../../../../../shared/healing-choices';
import { HEALING_QUESTION } from '../../../../../../../shared/test-fixtures/healing-question-2291';
import { useMessageHandlerLogic } from '../use-message-handler-logic';

const { sent, chat } = vi.hoisted(() => ({
  sent: vi.fn(async () => {}),
  chat: { messages: [] as Array<{ text: string; sender: string }> },
}));

vi.mock('@/contexts/MessageContext', () => ({
  useMessageContext: () => ({
    messages: chat.messages,
    messagesReady: true,
    sendMessage: vi.fn(),
    updateMessage: vi.fn(),
  }),
}));
vi.mock('@/contexts/MemoryContext', () => ({
  useMemoryContext: () => ({ extractMemories: vi.fn() }),
}));
vi.mock('@/contexts/GameContext', () => ({
  useGame: () => ({ processAiResponse: vi.fn(), state: { isInCombat: false } }),
}));
vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({ state: { character: { id: 'char-1', name: 'Adda Vale' } } }),
}));
vi.mock('@/hooks/use-ai-response', () => ({
  useAIResponse: () => ({ getAIResponse: vi.fn() }),
}));
vi.mock('../use-message-send-queue', () => ({
  useMessageSendQueue: () => ({
    handleSendMessage: sent,
    isSending: false,
    actualSendMessageRef: { current: null },
  }),
}));
vi.mock('../../session/SessionValidator', () => ({
  useSessionValidator: () => async () => true,
}));
vi.mock('../use-held-entry-recovery', () => ({
  useHeldEntryRecovery: () => {},
  playerMessageIsStillNewest: async () => true,
}));

const question = { text: HEALING_QUESTION.line, sender: 'system' };
const type = async (typed: string): Promise<void> => {
  const { result } = renderHook(() =>
    useMessageHandlerLogic({
      sessionId: 'session-1',
      campaignId: null,
      characterId: 'char-1',
      turnCount: 0,
      updateGameSessionState: async () => {},
    }),
  );
  await act(() => result.current.handleSendMessage(typed));
};

describe('a typed answer to the question about a healing spell (#2291)', () => {
  beforeEach(() => sent.mockClear());

  it('under the question, "Bram" sends the choice', async () => {
    chat.messages = [question];
    await type('Bram');
    expect(sent).toHaveBeenCalledWith(HEALING_QUESTION.choices[0], undefined);
  });

  it.each([
    ['another line is newer', [question, { text: 'The door opens.', sender: 'dm' }], 'Bram'],
    ['the player wrote the lines', [{ ...question, sender: 'player' }], 'Bram'],
    ['other words', [question], 'I ask Bram how he feels.'],
  ])('%s: the words go as they are', async (_name, messages, typed) => {
    chat.messages = messages;
    await type(typed);
    expect(sent).toHaveBeenCalledWith(typed, undefined);
  });

  const [bram, myself, outside, no] = HEALING_QUESTION.choices;
  it.each([
    ['Bram', bram],
    ['bram stone.', bram],
    ['A', bram],
    ['a.', bram],
    ['1', bram],
    ['myself', myself],
    ['me', myself],
    ['2', myself],
    ['someone outside the party', outside],
    ['C', outside],
    ['I do not cast it', no],
    ['4', no],
    [myself, myself],
    ['5', null],
    ['E', null],
    ['party', null],
    ['Marta', null],
    ['Bram and me', null],
    ['', null],
    ['...', null],
    ['the', null],
  ])('"%s" is %s', (typed, choice) => {
    expect(typedHealingChoice(HEALING_QUESTION.line, typed)).toBe(choice);
  });

  it('a word that fits two choices is a new message, and a full stop in a name is no problem', () => {
    const line = [
      'Who gets Cure Wounds? Nothing is spent yet.',
      '',
      'A. I cast Cure Wounds on Dr. Voss.',
      'B. I cast Cure Wounds on Bram Stone.',
      'C. I cast Cure Wounds on Bram Oak.',
      'D. I do not cast it.',
    ].join('\n');
    expect(typedHealingChoice(line, 'Bram')).toBeNull();
    expect(typedHealingChoice(line, 'Oak')).toBe('I cast Cure Wounds on Bram Oak.');
    expect(typedHealingChoice(line, 'Dr. Voss')).toBe('I cast Cure Wounds on Dr. Voss.');
  });
});
