/**
 * Life cleric features that change a healing spell of level 1 or higher (#2261, 2014 SRD 5.1).
 * Each level is the hero's Cleric level, 0 without the Life Domain.
 */
export const DISCIPLE_OF_LIFE = 'Disciple of Life';
export const BLESSED_HEALER = 'Blessed Healer';
export const SUPREME_HEALING = 'Supreme Healing';

/** Life 1: each creature that the spell heals regains this much more. */
export function discipleOfLifeBonus(lifeLevel: number, slotLevel: number): number {
  return lifeLevel >= 1 && slotLevel >= 1 ? 2 + slotLevel : 0;
}

/** Life 6: what the cleric regains when the spell restores hit points to another creature. */
export function blessedHealerHitPoints(lifeLevel: number, slotLevel: number): number {
  return lifeLevel >= 6 && slotLevel >= 1 ? 2 + slotLevel : 0;
}

/** Life 17: the healing dice are not rolled. Each one counts as its highest number. */
export function hasSupremeHealing(lifeLevel: number): boolean {
  return lifeLevel >= 17;
}
