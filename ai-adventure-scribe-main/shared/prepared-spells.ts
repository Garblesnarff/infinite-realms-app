import { findSrdClass, getSrdSpellQuotas } from './srd-class-data';

/**
 * #2327: whether a class prepares from its whole class list (2014: cleric, druid, paladin). A wizard
 * prepares from the spellbook only, and the other casters know their spells.
 */
export function preparesFromClassList(className: string | null | undefined): boolean {
  const spellcasting = findSrdClass(className)?.spellcasting;
  return Boolean(
    spellcasting?.preparedSpellsFormula && spellcasting.knownSpellsFormula !== 'wizard-spellbook',
  );
}

/** How many spells the hero can prepare; null for a class that prepares none. */
export function preparedSpellLimit(
  className: string | null | undefined,
  level: number,
  abilityModifier: number,
): number | null {
  if (!findSrdClass(className)?.spellcasting?.preparedSpellsFormula) return null;
  return getSrdSpellQuotas(className, level, abilityModifier).prepared;
}
