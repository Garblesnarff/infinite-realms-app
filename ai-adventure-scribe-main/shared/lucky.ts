/**
 * Halfling Luck (#2327, 2014 SRD 5.1): a natural 1 on an attack, a check or a save is rolled again one
 * time, and the new number counts, also when it is a 1. With two d20s only one of them is rolled again.
 */
export function rollOneAgain(
  faces: readonly number[],
  roll: () => number,
): { faces: number[]; again: boolean } {
  const index = faces.indexOf(1);
  if (index < 0) return { faces: [...faces], again: false };
  const next = roll();
  return { faces: faces.map((face, at) => (at === index ? next : face)), again: true };
}

/** Why a roll has another number than the first die, in each line and card. */
export const LUCKY_WORDS = 'Lucky: a 1 was rolled again';
