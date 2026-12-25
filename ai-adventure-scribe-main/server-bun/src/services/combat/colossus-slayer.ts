/**
 * Colossus Slayer on a weapon hit (#2261, 2014 SRD 5.1, Hunter 3): 1d8 more damage of the weapon's
 * type to a creature below its hit point maximum, one time in each turn. The rule is in
 * shared/hunters-prey.ts; this reads the hero, claims the turn and rolls.
 */
import { claimColossusSlayer } from './combat-turn-flags.js';
import { rollDamageFaces } from './damage-calculator.js';
import { splitResistedSneakTotal } from './sneak-attack-rider.js';
import { colossusSlayerDice } from '../../../../shared/hunters-prey';
import { logger } from '../../lib/logger.js';
import { huntersPreyOf } from '../character/hunters-prey.js';

import type { DamageRoll } from '../../../../shared/damage-parts';

export const COLOSSUS_SLAYER = 'Colossus Slayer';

const sumOf = (faces: readonly number[]): number => faces.reduce((total, face) => total + face, 0);

export async function colossusSlayerOnHit(input: {
  encounterId: string;
  attackerId: string;
  characterId: string;
  targetHitPoints: number;
  targetMaxHitPoints: number;
  damageType: string;
  defenses: { resistances: string[]; vulnerabilities: string[]; immunities: string[] };
  isCritical: boolean;
  weaponCalc: { damageBeforeResistances: number; roll?: DamageRoll };
  /** Sneak Attack's dice on the same hit: they share the weapon's damage type. */
  sneakRoll?: DamageRoll;
}): Promise<{ damage: number; dice: string; roll?: DamageRoll } | null> {
  const dice = colossusSlayerDice({ ...(await huntersPreyOf(input.characterId)), ...input });
  if (!dice) return null;
  try {
    if (!(await claimColossusSlayer(input.encounterId, input.attackerId))) return null;
  } catch (error) {
    logger.warn({
      msg: 'COMBAT_COLOSSUS_SLAYER_CLAIM_FAILED',
      encounterId: input.encounterId,
      participantId: input.attackerId,
      error,
    });
    return null;
  }

  // One damage type, so resistance applies one time, to the sum. This part is what the sum gains.
  const faces = rollDamageFaces(dice, false);
  const raw = input.weaponCalc.damageBeforeResistances + sumOf(input.sneakRoll?.faces ?? []);
  const split = splitResistedSneakTotal({
    ...input.defenses,
    weaponRaw: raw,
    riderRaw: sumOf(faces),
    damageType: input.damageType,
  });
  const change = input.weaponCalc.roll?.changes?.[0];
  const changes = change && [
    `together ${raw + sumOf(faces)}`,
    `${change} to ${split.weapon + split.rider}`,
  ];
  return {
    damage: split.rider,
    dice,
    // An immune target takes none of it, so there is no sum to show.
    ...(input.weaponCalc.roll
      ? { roll: { source: COLOSSUS_SLAYER, dice, faces, modifier: 0, ...(changes && { changes }) } }
      : {}),
  };
}
