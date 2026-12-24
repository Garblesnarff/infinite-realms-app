import { isRaging } from './combat-turn-flags.js';
import { hasDangerSense } from './hero-save-features.js';
import { rollD20 } from '../../lib/dice.js';

export async function rollCombatSavingThrow(
  encounterId: string,
  participantId: string,
  ability: string,
  disadvantage = false,
): Promise<number> {
  const dexterity = ability === 'dex' || ability === 'dexterity';
  if (dexterity && (await hasDangerSense(participantId))) return rollD20(true);
  const strength = ability === 'str' || ability === 'strength';
  return rollD20(strength && (await isRaging(encounterId, participantId)), disadvantage);
}
