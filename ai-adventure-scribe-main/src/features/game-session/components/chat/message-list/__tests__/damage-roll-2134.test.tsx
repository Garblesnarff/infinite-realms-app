/**
 * #2134: a popup damage roll, from the real dice engine through the real popup hook and the
 * real settle hook to the engine row and the tray flash.
 */
import { act, render, renderHook, screen } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { engineLineFromDiceRoll } from '../engine-line-model';
import { useMessageDiceRolls } from '../use-message-dice-rolls';

import { DiceRollResultFlash } from '@/components/game/DiceRollResultFlash';
import { useGame } from '@/contexts/GameContext';
import { useDiceRollRequest } from '@/hooks/game/use-dice-roll-request';
import { DiceEngine } from '@/services/dice/DiceEngine';

vi.mock('@/contexts/GameContext', () => ({ useGame: vi.fn() }));
vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({ state: { character: null } }),
  useOptionalCharacter: () => null,
}));
vi.mock('@/features/game-session/hooks/use-inspiration-spend', () => ({
  useInspirationSpend: () => ({ armed: false, disarm: vi.fn(), spendInspiration: vi.fn() }),
}));
vi.mock('@/hooks/combat/use-player-roll-host', () => ({
  settleCombatAttackRoll: vi.fn(() => false),
  settleCombatCheckRoll: vi.fn(() => false),
  settleCombatInitiativeRoll: vi.fn(() => false),
}));
vi.mock('@/services/combat/player-roll-bridge', () => ({
  hasPendingPlayerRoll: vi.fn(() => false),
  markDeathSavePromptDismissed: vi.fn(),
}));

const onSendFullMessage = vi.fn();

const settle = async (formula: string) => {
  const rolled = DiceEngine.roll(formula);
  const roll = {
    id: 'damage-2134',
    status: 'pending',
    requestType: 'damage',
    description: 'Greatsword damage',
    rollConfig: { dieType: 6, count: 2, modifier: 0, advantage: false, disadvantage: false },
  };
  vi.mocked(useGame).mockImplementation(() => {
    const [queue, setQueue] = useState({
      currentRollId: roll.id as string | null,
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
  const { result } = renderHook(() => {
    const host = useMessageDiceRolls({ onSendMessage: vi.fn(), onSendFullMessage });
    const popup = useDiceRollRequest({
      request: { type: 'damage', formula, purpose: roll.description },
      onResult: host.handleManualResult,
    });
    return { host, popup };
  });
  await act(async () => {
    await result.current.popup.handleDiceRollComplete(rolled);
  });
  const row = engineLineFromDiceRoll(onSendFullMessage.mock.calls[0]![1].diceRoll);
  const { completedRoll, completedRollNatural } = result.current.host;
  return { rolled, row, flash: { ...completedRoll!, natural: completedRollNatural } };
};

describe('popup damage roll (#2134)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('adds up both dice and the bonus in the row and the flash', async () => {
    const { rolled, row, flash } = await settle('2d6+2');
    const sum = `${rolled.rolls.map((face) => face.value).join(' + ')} + 2 = ${rolled.total}`;

    expect(row.math).toBe(sum);
    render(<DiceRollResultFlash {...flash} />);
    expect(screen.getByTestId('dice-roll-result')).toHaveTextContent(sum);
    expect(screen.queryByText('natural')).not.toBeInTheDocument();
  });

  it('shows one die and its bonus, not the total twice', async () => {
    const { rolled, row } = await settle('1d8+3');

    expect(row.math).toBe(`${rolled.rolls[0]!.value} + 3 = ${rolled.total}`);
  });

  it('labels the natural d20 face in the flash', () => {
    render(<DiceRollResultFlash die={14} modifier={-1} total={13} natural />);

    expect(screen.getByText('natural')).toBeInTheDocument();
    expect(screen.getByTestId('dice-roll-result')).toHaveTextContent('14 − 1 = 13');
  });
});
