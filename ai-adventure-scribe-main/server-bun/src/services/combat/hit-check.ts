/**
 * Hit Check Module
 *
 * Pure functions for D&D 5E attack hit/miss determination.
 * No database access - all logic is deterministic based on inputs.
 *
 * @module server/services/combat/hit-check
 */

import type { HitCheckInput, HitCheckResult } from '../../types/combat.js';

/**
 * Check if an attack hits the target
 *
 * Rules:
 * - Natural 1 always misses (even if total would hit)
 * - Natural 20 always hits and is a critical
 * - A hit from `criticalFrom` up is a critical too (the Champion's 19); a miss stays a miss
 * - Advantage = roll 2d20, take higher
 * - Disadvantage = roll 2d20, take lower
 * - Advantage + Disadvantage = cancel out (straight roll)
 */
export function checkHit(input: HitCheckInput): HitCheckResult {
  const {
    attackRoll,
    attackBonus,
    targetAC,
    advantage: _advantage,
    disadvantage: _disadvantage,
    blessDie = 0,
    baneDie = 0,
    criticalFrom = 20,
  } = input;

  // Determine if this is a natural 1 or natural 20
  const isNaturalOne = attackRoll === 1;
  const isNaturalTwenty = attackRoll === 20;

  // Calculate total attack roll (the d4 of Bless and of Bane counts toward the total, never toward the face)
  const totalAttackRoll = attackRoll + attackBonus + blessDie - baneDie;

  // Natural 1 always misses
  if (isNaturalOne) {
    return {
      hit: false,
      totalAttackRoll,
      targetAC,
      isNaturalOne: true,
      isNaturalTwenty: false,
      isCritical: false,
    };
  }

  // Natural 20 always hits and is a critical
  if (isNaturalTwenty) {
    return {
      hit: true,
      totalAttackRoll,
      targetAC,
      isNaturalOne: false,
      isNaturalTwenty: true,
      isCritical: true,
    };
  }

  // Normal hit check
  const hit = totalAttackRoll >= targetAC;

  return {
    hit,
    totalAttackRoll,
    targetAC,
    isNaturalOne: false,
    isNaturalTwenty: false,
    isCritical: hit && attackRoll >= criticalFrom,
  };
}

/**
 * Why a hit is critical when the die did not make it so (#2640): the target is unconscious or
 * paralyzed within 5 ft. A natural 20 is critical on its own and keeps its plain wording, so a 20
 * has no reason to give. `undefined` when the automatic-critical rule is not what made the crit.
 */
export function autoCritReason(
  targetConditions: string[] | undefined,
  naturalRoll: number,
  isCritical: boolean,
): 'unconscious' | 'paralyzed' | undefined {
  if (!isCritical || naturalRoll === 20 || !targetConditions) return undefined;
  const names = targetConditions.map((condition) => condition.toLowerCase());
  if (names.includes('unconscious')) return 'unconscious';
  if (names.includes('paralyzed')) return 'paralyzed';
  return undefined;
}

/**
 * D&D 5E Auto-Crit Detection
 *
 * Per PHB: Attacks against paralyzed or unconscious creatures
 * are automatic critical hits if the attacker is within 5 feet.
 *
 * @param targetConditions - Array of condition names on the target
 * @param distanceInFeet - Distance to target (undefined = assume melee/within 5ft)
 * @returns true if the attack should be an automatic critical hit
 */
export function checkAutoCrit(targetConditions?: string[], distanceInFeet?: number): boolean {
  if (!targetConditions || targetConditions.length === 0) {
    return false;
  }

  // D&D 5E conditions that grant auto-crit within 5ft
  const autoCritConditions = ['paralyzed', 'unconscious'];

  // Check if target has any auto-crit conditions
  const hasAutoCritCondition = targetConditions.some((condition) =>
    autoCritConditions.includes(condition.toLowerCase()),
  );

  if (!hasAutoCritCondition) {
    return false;
  }

  // Auto-crit only applies within 5ft
  // If distance not specified, assume melee range (within 5ft)
  const isWithin5Feet = distanceInFeet === undefined || distanceInFeet <= 5;

  return isWithin5Feet;
}
