/**
 * #2327: Lucky in the dice tray. The real prompt, dice and hook; only the d20 faces are chosen.
 */
import { NumberGenerator } from '@dice-roller/rpg-dice-roller';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LUCKY_WORDS } from '../../../../shared/lucky';
import { DiceRollRequest } from '../DiceRollRequest';

import type { RollRequest } from '@/types/roll-request';

import { CharacterProvider, useCharacter } from '@/contexts/CharacterContext';
import { DiceEngine } from '@/services/dice/DiceEngine';
import { resolveRace } from '@/utils/character/data-transformers';

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1' } }),
  useOptionalAuth: () => null,
}));
vi.mock('@/features/game-session/components/dice/dice-3d-code', () => ({
  useDice3D: () => null,
  loadDice3D: async () => undefined,
}));

/** The next d20s fall on these faces. */
const fall = (...faces: number[]): void => {
  vi.spyOn(NumberGenerator.generator, 'integer').mockImplementation(() => {
    const face = faces.shift();
    if (face === undefined) throw new Error('one die more than the test expects');
    return face;
  });
};

const score = { score: 10, modifier: 0, savingThrow: false };
const Hero = ({ race }: { race: string }): null => {
  const { state, dispatch } = useCharacter();
  if (!state.character) {
    dispatch({
      type: 'SET_CHARACTER',
      character: {
        id: 'h',
        name: 'Pip',
        level: 1,
        race: resolveRace(race),
        abilityScores: {
          strength: score,
          dexterity: score,
          constitution: score,
          intelligence: score,
          wisdom: score,
          charisma: score,
        },
      },
    } as never);
  }
  return null;
};

describe('Lucky in the dice tray (#2327)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const roll = async (
    race: string,
    request: Partial<RollRequest>,
  ): Promise<{ onResult: ReturnType<typeof vi.fn>; text: string }> => {
    const onResult = vi.fn().mockResolvedValue(true);
    render(
      <CharacterProvider>
        <Hero race={race} />
        <DiceRollRequest
          request={{ type: 'check', formula: '1d20', purpose: 'Strength check', ...request }}
          onResult={onResult}
        />
      </CharacterProvider>,
    );
    fireEvent.click(document.querySelector('[data-roll-button]')!);
    await act(async () => void (await vi.advanceTimersByTimeAsync(1600)));
    const text = screen.queryByTestId('roll-breakdown')?.textContent ?? '';
    await act(async () => void (await vi.advanceTimersByTimeAsync(3000)));
    return { onResult, text };
  };

  it.each<Partial<RollRequest>>([
    { type: 'check', purpose: 'Strength check' },
    { type: 'save', purpose: 'Strength save' },
    { type: 'attack', formula: '1d20+3', engineOwned: true, purpose: 'Dagger' },
  ])('a Halfling rolls the 1 of a $type again', async (request) => {
    fall(1, 14);
    const { onResult, text } = await roll('Halfling', request);
    expect(text).toContain('Natural 14');
    expect(text).toContain(`. ${LUCKY_WORDS}.`);
    // One die goes to the engine: the one that counts.
    expect(onResult.mock.calls[0][1]).toMatchObject({ naturalRoll: 14, results: [14] });
  });

  it('a Human keeps his 1', async () => {
    fall(1);
    const { onResult, text } = await roll('Human', {});
    expect(text).not.toContain('Lucky');
    expect(onResult.mock.calls[0][1]).toMatchObject({ naturalRoll: 1 });
  });

  it('a 1 on a damage die stays', async () => {
    fall(1);
    const { onResult } = await roll('Halfling', { type: 'damage', formula: '1d4' });
    expect(onResult.mock.calls[0][0]).toBe(1);
  });

  it('a number that the player types is not changed', async () => {
    fall();
    const onResult = vi.fn().mockResolvedValue(true);
    render(
      <CharacterProvider>
        <Hero race="Halfling" />
        <DiceRollRequest
          request={{ type: 'check', formula: '1d20', purpose: 'Strength check' }}
          onResult={onResult}
        />
      </CharacterProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /enter my own roll/i }));
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '1' } });
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /submit/i })));
    expect(onResult).toHaveBeenCalledWith(1);
  });
});

describe('Lucky beside advantage (#2327)', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['a 1 after a 1 stands', {}, [1, 1], 1, 4, true],
    ['advantage: the 1 is rolled again', { advantage: true }, [1, 8, 15], 15, 18, true],
    ['advantage: only one of two', { advantage: true }, [1, 1, 6], 6, 9, true],
    ['disadvantage: the 1 is rolled again', { disadvantage: true }, [12, 1, 9], 9, 12, true],
    ['disadvantage: only one of two', { disadvantage: true }, [1, 1, 20], 1, 4, true],
    ['no 1', { advantage: true }, [2, 3], 3, 6, undefined],
  ])('%s', (_name, edge, faces, natural, total, lucky) => {
    fall(...faces);
    const result = DiceEngine.roll('1d20+3', { ...edge, lucky: true });
    expect(result).toMatchObject({ naturalRoll: natural, total, modifiers: 3 });
    expect(result.lucky).toBe(lucky);
    expect(result.critical).toBe(natural === 20);
    expect(result.rolls).toHaveLength(Object.keys(edge).length ? 2 : 1);
  });
});
