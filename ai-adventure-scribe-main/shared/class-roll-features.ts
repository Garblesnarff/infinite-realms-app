/**
 * Class features that change a d20 roll and need no choice in play (#2261, 2014 SRD 5.1).
 * One owner for the story rolls, the fight and the sheet. Each level is the level in that class.
 */
import { proficiencyBonus } from './proficiency-bonus';

export const JACK_OF_ALL_TRADES = 'Jack of All Trades';
export const AURA_OF_PROTECTION = 'Aura of Protection';
export const DANGER_SENSE = 'Danger Sense';

/** How far the aura reaches before Paladin level 18. */
const AURA_FEET = 10;

/**
 * Bard 2: half the proficiency bonus, rounded down, on an ability check that does not already
 * include it. Initiative is a Dexterity check. A save or an attack is not an ability check.
 */
export function jackOfAllTradesBonus(bardLevel: number, characterLevel: number): number {
  return bardLevel >= 2 ? Math.floor(proficiencyBonus(characterLevel) / 2) : 0;
}

/** Paladin 6: the Charisma modifier, minimum +1, on each save in the aura. 0 without the aura. */
export function auraOfProtectionBonus(paladinLevel: number, charismaModifier: number): number {
  return paladinLevel >= 6 ? Math.max(1, charismaModifier) : 0;
}

/** Paladin 18 widens the aura from 10 to 30 feet. */
export function auraOfProtectionFeet(paladinLevel: number): number {
  return paladinLevel >= 18 ? 30 : AURA_FEET;
}

/** The conditions that stop Danger Sense. The last four make a creature incapacitated. */
const DANGER_SENSE_STOPPED_BY = new Set([
  'blinded',
  'deafened',
  'incapacitated',
  'paralyzed',
  'petrified',
  'stunned',
  'unconscious',
]);

/** Barbarian 2: advantage on Dexterity saves against effects he can see. */
export function dangerSenseApplies(
  barbarianLevel: number,
  conditions: readonly string[] = [],
): boolean {
  return (
    barbarianLevel >= 2 &&
    !conditions.some((condition) => DANGER_SENSE_STOPPED_BY.has(condition.toLowerCase()))
  );
}

/** "+3 Aura of Protection" */
export function auraOfProtectionWords(bonus: number): string {
  return `+${bonus} ${AURA_OF_PROTECTION}`;
}
