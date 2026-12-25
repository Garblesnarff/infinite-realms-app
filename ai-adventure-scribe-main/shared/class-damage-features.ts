/**
 * Class features that change what a hit or a save does and need no choice in play (#2261,
 * 2014 SRD 5.1). Each level is the hero's level in that class, 0 without the subclass.
 */
export const DARK_ONES_BLESSING = "Dark One's Blessing";
export const POTENT_CANTRIP = 'Potent Cantrip';

/** Fiend warlock 1: temporary hit points for bringing a hostile creature to 0 hit points. */
export function darkOnesBlessingHitPoints(fiendLevel: number, charismaModifier: number): number {
  return fiendLevel >= 1 ? Math.max(1, charismaModifier + fiendLevel) : 0;
}

/** Evocation wizard 6: a creature that saves against his cantrip still takes half the damage. */
export function hasPotentCantrip(evocationLevel: number): boolean {
  return evocationLevel >= 6;
}
