import { BLESSED_HEALER, DISCIPLE_OF_LIFE, SUPREME_HEALING } from './class-healing-features';

/** A creature of a group heal that the spell passed over, and why: "dead", "out of reach". */
export interface HealingPassedOver {
  passedOver: string;
}

/** What one creature got from a healing spell (#2271). The engine fills it; both lines read it. */
export interface HealingRestored {
  /** The dice of the slot, e.g. "2d8". */
  dice: string;
  modifier: number;
  /** Dice and modifier together, before Disciple of Life and the cap at the creature's maximum. */
  rolled: number;
  /** The hit points the creature really regained. */
  restored: number;
  /** The creature was at 0 hit points and is awake again. */
  woke?: boolean;
  /** Life cleric 1: hit points on top of `rolled`. */
  disciple?: number;
  /** Life cleric 17: the dice are at their highest. */
  supreme?: boolean;
  /** Life cleric 6: what the caster got back. It stands on one creature of the cast only. */
  blessedHealer?: { name: string; restored: number; newHp: number };
}

export type HealingOutcome = HealingRestored | HealingPassedOver;

/** The roll as the player reads it: "2d8 + 3 = 12". */
export const healingRollText = ({ dice, modifier, rolled, supreme }: HealingRestored): string =>
  `${dice}${modifier ? ` ${modifier < 0 ? '-' : '+'} ${Math.abs(modifier)}` : ''} = ${rolled}${supreme ? `, ${SUPREME_HEALING}` : ''}`;

const pointsOf = (points: number): string => `${points} hit point${points === 1 ? '' : 's'}`;

/**
 * "Bram regains 6 hit points (1d8 + 3 = 9) and is now at 14 HP. Bram wakes up." The engine line and
 * the DM's fact use the same words. `newHp` is left out for a creature whose hit points are hidden.
 */
export function healingSentence(target: string, healing: HealingOutcome, newHp?: number): string {
  if ('passedOver' in healing) return `${target} gets nothing: ${healing.passedOver}.`;
  const now = newHp === undefined ? '' : ` and is now at ${newHp} HP`;
  const woke = healing.woke ? ` ${target} wakes up.` : '';
  const disciple = healing.disciple ? ` (+${healing.disciple} ${DISCIPLE_OF_LIFE})` : '';
  const own = healing.blessedHealer;
  const blessed = own
    ? ` ${own.name} regains ${pointsOf(own.restored)} (${BLESSED_HEALER}) and is now at ${own.newHp} HP.`
    : '';
  return `${target} regains ${pointsOf(healing.restored)} (${healingRollText(healing)})${disciple}${now}.${woke}${blessed}`;
}
