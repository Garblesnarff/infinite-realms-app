/**
 * Which d20 faces make a weapon attack critical, and the words that say why (#2261, 2014 SRD 5.1).
 *
 * The Champion's Improved Critical (level 3) and Superior Critical (level 15) widen the range of
 * weapon attacks only; spell attacks stay at 20. The wider range makes a HIT critical. It does not
 * make a miss a hit: only a natural 20 hits whatever the AC is.
 */

/** The lowest kept d20 face that makes a weapon hit critical, from the hero's Champion level. */
export function weaponCriticalFrom(championLevel: number): number {
  if (championLevel >= 15) return 18;
  return championLevel >= 3 ? 19 : 20;
}

/** "CRITICAL HIT", with the reason when the die was not a 20. */
export function criticalHitWords(result: {
  d20?: number;
  autoCritReason?: 'unconscious' | 'paralyzed';
  criticalBy?: 'Champion';
}): string {
  if (result.autoCritReason) return `CRITICAL HIT (the target is ${result.autoCritReason})`;
  if (result.criticalBy) return `CRITICAL HIT (critical on ${result.d20}: ${result.criticalBy})`;
  return 'CRITICAL HIT';
}
