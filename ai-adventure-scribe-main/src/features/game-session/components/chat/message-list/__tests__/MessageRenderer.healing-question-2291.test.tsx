/**
 * #2291: the engine asks whom a healing spell is for. The row is a system line, and its choices are
 * buttons as the DM's options are: each one at once, and a tap sends exactly the text that the
 * server reads.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HEALING_QUESTION } from '../../../../../../../shared/test-fixtures/healing-question-2291';
import { MessageRenderer } from '../MessageRenderer';

import type { ChatMessage } from '@/types/game';

import { conversationHistoryFrom } from '@/hooks/ai/conversation-history';

vi.mock('@/contexts/CombatContext', () => ({
  useCombat: () => ({ state: { isInCombat: false, activeEncounter: null } }),
  useOptionalCombat: () => ({ state: { isInCombat: false, activeEncounter: null } }),
}));

const row = (text: string): ChatMessage => ({
  text,
  sender: 'system',
  context: { intent: 'combat_pending_intent' },
});

const show = async (message: ChatMessage, isLatestMessage = true) => {
  const send = vi.fn().mockResolvedValue(undefined);
  render(
    <MessageRenderer
      message={message}
      messageId="question"
      groupIndex={0}
      msgIndex={0}
      isFirstInGroup
      isLastInGroup
      isPlayer={false}
      isDM={false}
      isCompanion={false}
      expandedMessages={new Set()}
      setExpandedMessages={vi.fn() as never}
      imageByMessage={{}}
      generatingFor={new Set()}
      genErrorByMessage={{}}
      onGenerateScene={vi.fn().mockResolvedValue(undefined)}
      onOptionSelect={send}
      isLatestMessage={isLatestMessage}
    />,
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  return send;
};

describe('the question about a healing spell (#2291)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('shows the question one time and all choices at once, and a tap sends the text', async () => {
    const send = await show(row(HEALING_QUESTION.line));
    expect(screen.getByText('Who gets Cure Wounds? Nothing is spent yet.')).toBeInTheDocument();
    for (const choice of HEALING_QUESTION.choices) {
      expect(screen.getByRole('button', { name: new RegExp(`${choice}$`) })).toBeEnabled();
      expect(screen.getAllByText(choice)).toHaveLength(1);
    }
    for (const button of screen.getAllByRole('button')) fireEvent.click(button);
    expect(send.mock.calls).toEqual([[HEALING_QUESTION.choices[0]]]);
  });

  it('an answered question stays readable, and its buttons are off', async () => {
    const send = await show(row(HEALING_QUESTION.line), false);
    for (const button of screen.getAllByRole('button')) {
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('a name with "You" in it stays as it is', async () => {
    const choice = 'I cast Cure Wounds on Your Grace.';
    const send = await show(
      row(`Who gets Cure Wounds? Nothing is spent yet.\n\nA. ${choice}\nB. I do not cast it.`),
    );
    fireEvent.click(screen.getByRole('button', { name: /Your Grace/ }));
    expect(send).toHaveBeenCalledWith(choice);
  });

  it('another system line gets no buttons', async () => {
    await show(row('A. Cure Wounds: 1st-level slot spent, 1 of 2 left.'));
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('after the tap the DM still reads the first message of the player', () => {
    const history = conversationHistoryFrom([
      { text: HEALING_QUESTION.playerInput, sender: 'player' },
      row(HEALING_QUESTION.line),
      { text: HEALING_QUESTION.choices[0], sender: 'player' },
    ]);
    expect(history.map(({ content }) => content)).toEqual([
      HEALING_QUESTION.playerInput,
      HEALING_QUESTION.line,
      HEALING_QUESTION.choices[0],
    ]);
  });
});
