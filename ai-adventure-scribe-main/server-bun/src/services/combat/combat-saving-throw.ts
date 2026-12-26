import { isRaging } from './combat-turn-flags.js';
import { isLuckySeat } from './hero-race.js';
import { LUCKY_WORDS } from '../../../../shared/lucky';
import { hasNaturalOne, rollD20Pair, withLuck, type D20Dice } from '../../lib/dice.js';

/** The d20 that counts, the other one with advantage or disadvantage, and a Halfling's second try. */
export async function rollSavingThrowDice(
  encounterId: string,
  participantId: string,
  ability: string,
  disadvantage = false,
  advantage = false,
): Promise<D20Dice> {
  const strength = ability === 'str' || ability === 'strength';
  const better = advantage || (strength && (await isRaging(encounterId, participantId)));
  const dice = rollD20Pair(better, disadvantage);
  // Only a 1 asks who rolled it, so an area spell on eight creatures reads nothing more.
  return hasNaturalOne(dice) && (await isLuckySeat(participantId)) ? withLuck(dice, better) : dice;
}

/** "rolled 17 and 4", "Lucky: a 1 was rolled again": what the save line says about its dice. */
export const saveDiceWords = ({ kept, other, again }: D20Dice): string[] => [
  ...(other === undefined ? [] : [`rolled ${kept} and ${other}`]),
  ...(again ? [LUCKY_WORDS] : []),
];

export async function rollCombatSavingThrow(
  ...save: Parameters<typeof rollSavingThrowDice>
): Promise<number> {
  return (await rollSavingThrowDice(...save)).kept;
}
