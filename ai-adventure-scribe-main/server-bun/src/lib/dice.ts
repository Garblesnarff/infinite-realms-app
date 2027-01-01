import { rollDie } from './rng.js';
import { rollOneAgain } from '../../../shared/lucky';

/**
 * Server-owned dice primitives.
 *
 * Keeping the d20 roll here makes narrative and combat rolls use the same
 * engine-owned source of randomness. Advantage and disadvantage intentionally
 * preserve the combat resolver's existing semantics, including the normal-roll
 * result when both flags are set.
 */
export function rollD20(advantage = false, disadvantage = false): number {
  return rollD20Pair(advantage, disadvantage).kept;
}

/**
 * The kept d20 and, when advantage or disadvantage rolled a second die, that die too.
 * `rollD20` discards the second die, which is why a disadvantaged attack could only ever
 * show one d20 in the log (#263 CB-028): the transcript needs both dice and the kept one.
 */
export interface D20Dice {
  kept: number;
  other?: number;
  /** A Halfling's 1 was rolled again (#2327). */
  again?: true;
}

export function rollD20Pair(advantage = false, disadvantage = false): D20Dice {
  const first = rollDie(20);
  if (advantage === disadvantage) return { kept: first };
  const second = rollDie(20);
  return advantage
    ? { kept: Math.max(first, second), other: Math.min(first, second) }
    : { kept: Math.min(first, second), other: Math.max(first, second) };
}

export const hasNaturalOne = (dice: D20Dice): boolean => dice.kept === 1 || dice.other === 1;

/** #2327: the same dice after Lucky. The caller asks first if the roller is a Halfling. */
export function withLuck(dice: D20Dice, advantage: boolean): D20Dice {
  const { faces, again } = rollOneAgain(
    [dice.kept, ...(dice.other === undefined ? [] : [dice.other])],
    () => rollDie(20),
  );
  if (!again) return dice;
  const [kept, other] = [...faces].sort((a, b) => (advantage ? b - a : a - b));
  return { kept: kept!, ...(other === undefined ? {} : { other }), again };
}
