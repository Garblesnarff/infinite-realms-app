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
export function rollD20(advantage = false, disadvantage = false, lucky = false): number {
  return rollD20Pair(advantage, disadvantage, lucky).kept;
}

/**
 * The kept d20 and, when advantage or disadvantage rolled a second die, that die too.
 * `rollD20` discards the second die, which is why a disadvantaged attack could only ever
 * show one d20 in the log (#263 CB-028): the transcript needs both dice and the kept one.
 * `lucky` is a Halfling's roll (#2327): `again` says that a 1 was rolled again.
 */
export function rollD20Pair(
  advantage = false,
  disadvantage = false,
  lucky = false,
): { kept: number; other?: number; again?: true } {
  const rolled = [rollDie(20), ...(advantage === disadvantage ? [] : [rollDie(20)])];
  const { faces, again } = lucky
    ? rollOneAgain(rolled, () => rollDie(20))
    : { faces: rolled, again: false };
  const [kept, other] = [...faces].sort((a, b) => (advantage ? b - a : a - b));
  return {
    kept: kept!,
    ...(other === undefined ? {} : { other }),
    ...(again ? { again } : {}),
  };
}
