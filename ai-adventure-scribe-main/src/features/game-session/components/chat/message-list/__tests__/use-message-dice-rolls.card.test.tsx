import { render, screen, renderHook, act } from '@testing-library/react';
import { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { useMessageDiceRolls } from '../use-message-dice-rolls';

import { DiceRollMessage } from '@/components/game/DiceRollMessage';
import { useGame } from '@/contexts/GameContext';

vi.mock('@/contexts/GameContext', () => ({ useGame: vi.fn() }));
vi.mock('@/hooks/combat/use-player-roll-host', () => ({
  settleCombatAttackRoll: vi.fn(() => false),
  settleCombatCheckRoll: vi.fn(() => false),
  settleCombatInitiativeRoll: vi.fn(() => false),
}));
vi.mock('@/services/combat/player-roll-bridge', () => ({
  hasPendingPlayerRoll: vi.fn(() => false),
  markDeathSavePromptDismissed: vi.fn(),
}));
vi.mock('@/lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/utils/error-handler', () => ({ handleAsyncError: vi.fn() }));

describe('roll card from the real useMessageDiceRolls producer (#2588)', () => {
  const onSendFullMessage = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  // A saving throw with a symbolic formula is queued with rollConfig.modifier 0 (the popup adds
  // the character's bonus when it rolls), so the total holds a +5 the config does not.
  it('prints the modifier inside the total for a +5 save with natural 13', async () => {
    const roll = {
      id: 'roll-1',
      status: 'pending',
      requestType: 'save',
      description: 'Dexterity saving throw',
      rollConfig: {
        dieType: 20,
        count: 1,
        modifier: 0,
        abilityModifier: 'dex',
        advantage: false,
        disadvantage: false,
      },
    };
    vi.mocked(useGame).mockReturnValue({
      state: { diceRollQueue: { currentRollId: 'roll-1', pendingRolls: [roll] } },
      getCurrentDiceRoll: vi.fn(() => roll),
      completeDiceRoll: vi.fn(),
      cancelDiceRoll: vi.fn(),
      clearBatch: vi.fn(),
    } as never);

    const { result } = renderHook(() =>
      useMessageDiceRolls({ onSendMessage: vi.fn(), onSendFullMessage }),
    );
    await act(async () => {
      await result.current.handleManualResult(18, { naturalRoll: 13 });
    });

    const context = onSendFullMessage.mock.calls[0][1];
    render(<DiceRollMessage data={context.diceRoll} />);
    expect(screen.getByTestId('roll-breakdown')).toHaveTextContent(
      'Natural 13 + Modifier +5 = Total 18',
    );
  });

  // #2134: the tray flash after a check must show the natural die and the real bonus.
  it('flashes natural 14 and -1 for an INT check totalling 13', async () => {
    const roll = {
      id: 'roll-2134',
      status: 'pending',
      requestType: 'check',
      description: 'Investigation check',
      rollConfig: { dieType: 20, count: 1, modifier: 0, advantage: false, disadvantage: false },
    };
    // A small stateful queue, so completing the roll re-renders the hook as GameContext does.
    vi.mocked(useGame).mockImplementation(() => {
      const [queue, setQueue] = useState({
        currentRollId: 'roll-2134' as string | null,
        pendingRolls: [roll] as unknown[],
      });
      return {
        state: { diceRollQueue: queue },
        getCurrentDiceRoll: () => roll,
        completeDiceRoll: (_id: string, done: unknown) =>
          setQueue({
            currentRollId: null,
            pendingRolls: [{ ...roll, status: 'completed', result: done }],
          }),
        cancelDiceRoll: vi.fn(),
        clearBatch: vi.fn(),
      } as never;
    });

    const { result } = renderHook(() =>
      useMessageDiceRolls({ onSendMessage: vi.fn(), onSendFullMessage }),
    );
    await act(async () => {
      await result.current.handleManualResult(13, { naturalRoll: 14 });
    });

    expect(result.current.completedRoll).toMatchObject({ die: 14, modifier: -1, total: 13 });
  });
});
