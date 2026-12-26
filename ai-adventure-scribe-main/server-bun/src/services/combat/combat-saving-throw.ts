import { isRaging } from './combat-turn-flags.js';
import { isLuckySeat } from './hero-race.js';
import { rollD20Pair } from '../../lib/dice.js';

/** The d20 that counts, the other one with advantage or disadvantage, and a Halfling's second try. */
export async function rollSavingThrowDice(
  encounterId: string,
  participantId: string,
  ability: string,
  disadvantage = false,
  advantage = false,
): Promise<ReturnType<typeof rollD20Pair>> {
  const strength = ability === 'str' || ability === 'strength';
  return rollD20Pair(
    advantage || (strength && (await isRaging(encounterId, participantId))),
    disadvantage,
    await isLuckySeat(participantId),
  );
}

export async function rollCombatSavingThrow(
  ...save: Parameters<typeof rollSavingThrowDice>
): Promise<number> {
  return (await rollSavingThrowDice(...save)).kept;
}
