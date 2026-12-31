import { act, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChatInput } from '../../ChatInput';
import { MessageListContainer } from '../MessageListContainer';

import {
  type CombatEntryOutcome,
  requestCombatEntryConfirmation,
  settlePendingCombatEntryConfirmation,
} from '@/services/combat/combat-entry-confirmation-bridge';

vi.mock('@/contexts/CombatContext', () => ({
  useCombat: () => ({
    state: { activeEncounter: null },
    refreshCombatState: vi.fn(),
  }),
}));

// The roll prompt on the card reads the hero; this card needs none.
vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({ state: { character: null }, dispatch: vi.fn() }),
  useOptionalCharacter: () => undefined,
}));

vi.mock('@/contexts/GameContext', () => ({
  useGame: () => ({
    state: { diceRollQueue: { pendingRolls: [] } },
    processAiResponse: vi.fn(),
  }),
}));

vi.mock('../use-message-dice-rolls', () => ({
  useMessageDiceRolls: () => ({
    currentRoll: null,
    batchProgress: null,
    rollRequest: null,
    handleManualResult: vi.fn(),
    handleCancelRoll: vi.fn(),
    lastRollRef: { current: null },
  }),
}));

vi.mock('@/hooks/combat/use-player-roll-host', () => ({ usePlayerRollHost: vi.fn() }));
vi.mock('../MessageRenderer', () => ({ MessageRenderer: () => null }));

const SPEC = {
  actorLabel: 'The Storyteller',
  combatantLabels: ['Vance'],
  initiativeRoll: null,
  initiativeModifier: 2,
};

describe('MessageListContainer combat entry hit testing', () => {
  afterEach(() => {
    settlePendingCombatEntryConfirmation(false);
    vi.restoreAllMocks();
    Reflect.deleteProperty(document, 'elementFromPoint');
  });

  it('keeps the Roll initiative hit target above the composer and dice popup anchor', async () => {
    let confirmationPromise: Promise<CombatEntryOutcome> | undefined;

    render(
      <div>
        <MessageListContainer
          messages={[]}
          messagesRef={createRef<HTMLDivElement>()}
          expandedMessages={new Set()}
          setExpandedMessages={vi.fn()}
          imageByMessage={{}}
          generatingFor={new Set()}
          genErrorByMessage={{}}
          onGenerateScene={vi.fn().mockResolvedValue(undefined)}
          onOptionSelect={vi.fn().mockResolvedValue(undefined)}
          onSendMessage={vi.fn().mockResolvedValue(undefined)}
          onSendFullMessage={vi.fn().mockResolvedValue(undefined)}
          sessionId="session-1"
        />
        <div data-testid="composer">
          <ChatInput onSendMessage={vi.fn()} isDisabled={false} />
        </div>
      </div>,
    );

    await act(async () => {
      confirmationPromise = requestCombatEntryConfirmation(SPEC);
    });

    const overlay = await screen.findByTestId('combat-entry-confirmation-overlay');
    const composer = screen.getByTestId('composer');
    const start = screen.getByRole('button', { name: 'Roll initiative' });
    vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue({
      top: 100,
      right: 700,
      bottom: 300,
      left: 100,
      width: 600,
      height: 200,
      x: 100,
      y: 100,
      toJSON: () => ({}),
    });
    vi.spyOn(composer, 'getBoundingClientRect').mockReturnValue({
      top: 320,
      right: 800,
      bottom: 600,
      left: 0,
      width: 800,
      height: 280,
      x: 0,
      y: 320,
      toJSON: () => ({}),
    });
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: vi.fn().mockReturnValue(start),
    });

    const startRect = start.getBoundingClientRect();
    const elementAtStart = document.elementFromPoint(startRect.left + 1, startRect.top + 1);
    expect(elementAtStart).toBe(start);
    expect(overlay.parentElement).toHaveAttribute('data-testid', 'roll-tray');
    expect(overlay).not.toHaveClass('fixed', 'absolute', 'sticky');
    expect(overlay.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      composer.getBoundingClientRect().top,
    );

    if (!elementAtStart)
      throw new Error('No element found at the Roll initiative button coordinates');
    fireEvent.click(elementAtStart);
    if (!confirmationPromise) throw new Error('Combat entry confirmation was not requested');
    await expect(confirmationPromise).resolves.toBe('confirmed');
  });
});
