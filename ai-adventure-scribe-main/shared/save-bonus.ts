/**
 * A hero's or a creature's own saving throw bonus: ability, and proficiency (#2281, 2014 SRD 5.1).
 * Class features and spells come on top.
 */
import { abilityModifier } from './ability-modifier';
import { proficiencyBonus } from './proficiency-bonus';
import { findSrdClass } from './srd-class-data';

/** "DEX", "dex" and "Dexterity" name one ability. */
const abilityKey = (ability: string): string => ability.trim().toLowerCase().slice(0, 3);

/**
 * Proficiency in one save. A stored list is the whole list. A premade hero has none stored: his
 * class gives him two, and the sheet shows them.
 */
export function isSaveProficient(
  stored: readonly string[] | null | undefined,
  className: string | null | undefined,
  ability: string,
): boolean {
  const list = stored?.length ? stored : (findSrdClass(className)?.savingThrowProficiencies ?? []);
  return list.some((entry) => abilityKey(entry) === abilityKey(ability));
}

export interface SaveProfile {
  level: number;
  /** A hero's class. Absent for a creature. */
  className?: string | null;
  scores: Record<string, number>;
  savingThrowProficiencies: readonly string[];
  /** The numbers a stat block prints. They already hold everything. */
  saveBonuses?: Record<string, number>;
}

export function saveBonusOf(profile: SaveProfile, ability: string): number {
  const key = abilityKey(ability);
  const printed = Object.entries(profile.saveBonuses ?? {}).find(
    ([name]) => abilityKey(name) === key,
  );
  if (printed) return printed[1];
  return (
    abilityModifier(profile.scores[key] ?? 10) +
    (isSaveProficient(profile.savingThrowProficiencies, profile.className, ability)
      ? proficiencyBonus(profile.level)
      : 0)
  );
}
