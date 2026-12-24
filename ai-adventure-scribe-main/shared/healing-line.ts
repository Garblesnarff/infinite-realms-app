/** What one creature got from a healing spell (#2271). The engine fills it; both lines read it. */
export interface HealingOutcome {
  /** The dice of the slot, e.g. "2d8". */
  dice: string;
  modifier: number;
  /** Dice and modifier together, before the cap at the creature's maximum. */
  rolled: number;
  /** The hit points the creature really regained. */
  restored: number;
  /** The creature was at 0 hit points and is awake again. */
  woke?: boolean;
}

/** The roll as the player reads it: "2d8 + 3 = 12". */
export const healingRollText = ({ dice, modifier, rolled }: HealingOutcome): string =>
  `${dice}${modifier ? ` ${modifier < 0 ? '-' : '+'} ${Math.abs(modifier)}` : ''} = ${rolled}`;

/**
 * "Bram regains 6 hit points (1d8 + 3 = 9) and is now at 14 HP. Bram wakes up." The engine line and
 * the DM's fact use the same words. `newHp` is left out for a creature whose hit points are hidden.
 */
export function healingSentence(target: string, healing: HealingOutcome, newHp?: number): string {
  const amount = `${healing.restored} hit point${healing.restored === 1 ? '' : 's'}`;
  const now = newHp === undefined ? '' : ` and is now at ${newHp} HP`;
  const woke = healing.woke ? ` ${target} wakes up.` : '';
  return `${target} regains ${amount} (${healingRollText(healing)})${now}.${woke}`;
}
