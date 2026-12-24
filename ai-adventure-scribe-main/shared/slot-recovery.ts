import { slotOrdinal } from './slot-ordinal';

/**
 * Arcane Recovery (Wizard 1) and Natural Recovery (Circle of the Land 2), 2014 SRD 5.1 (#2261).
 *
 * After a short rest, once a day, spent spell slots come back. Their levels together are at most
 * half the class level, rounded up, and none is of level 6 or higher. The sheet builds its picker
 * from this module and the server checks the pick with it.
 */
export const SLOT_RECOVERY_FEATURES = [
  { family: 'wizard-arcane-recovery', className: 'Wizard', featureName: 'Arcane Recovery' },
  { family: 'druid-natural-recovery', className: 'Druid', featureName: 'Natural Recovery' },
] as const;
const HIGHEST_SLOT_LEVEL = 5;

export const isSlotRecoveryFamily = (family: string): boolean =>
  SLOT_RECOVERY_FEATURES.some((feature) => feature.family === family);

/**
 * Every full use of the feature on these spent slots, best first: a set of slot levels, highest
 * first, that no further spent slot fits into. Empty when no spent slot can come back.
 */
export function slotRecoveryChoices(
  spentByLevel: Readonly<Record<number, number>>,
  classLevel: number,
): number[][] {
  const choices: number[][] = [];
  const pick = (level: number, budget: number, picked: number[]): void => {
    if (level === 0) {
      const countOf = (each: number) => picked.filter((entry) => entry === each).length;
      const fitsMore = Array.from({ length: Math.min(HIGHEST_SLOT_LEVEL, budget) }).some(
        (_, index) => (spentByLevel[index + 1] ?? 0) > countOf(index + 1),
      );
      if (picked.length > 0 && !fitsMore) choices.push(picked);
      return;
    }
    const most = Math.min(spentByLevel[level] ?? 0, Math.floor(budget / level));
    for (let count = most; count >= 0; count -= 1) {
      pick(level - 1, budget - count * level, [...picked, ...Array<number>(count).fill(level)]);
    }
  };
  pick(HIGHEST_SLOT_LEVEL, Math.ceil(classLevel / 2), []);
  return choices;
}

/** The wire form of a choice: its slot levels, "2+1". */
export const slotRecoveryOption = (levels: readonly number[]): string => levels.join('+');

/** A choice in words: "one 2nd-level slot and one 1st-level slot". */
export function slotRecoveryWords(levels: readonly number[]): string {
  const numbers = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
  const parts = [...new Set(levels)].map((level) => {
    const count = levels.filter((entry) => entry === level).length;
    return `${numbers[count] ?? count} ${slotOrdinal(level)}-level slot${count === 1 ? '' : 's'}`;
  });
  return parts.length < 2
    ? parts.join('')
    : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}
