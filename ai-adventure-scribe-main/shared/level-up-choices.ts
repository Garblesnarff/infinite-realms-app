import { getSrdSpellQuotas } from './srd-class-data';

/**
 * Subclass choice level mapping
 * Most classes choose subclass at level 3, but some differ
 */
export const SUBCLASS_CHOICE_LEVELS: Record<string, number> = {
  Barbarian: 3,
  Bard: 3,
  Cleric: 1, // Chooses Divine Domain at 1st level
  Druid: 2, // Chooses Druid Circle at 2nd level
  Fighter: 3,
  Monk: 3,
  Paladin: 3,
  Ranger: 3,
  Rogue: 3,
  Sorcerer: 1, // Chooses Sorcerous Origin at 1st level
  Warlock: 1, // Chooses Otherworldly Patron at 1st level
  Wizard: 2, // Chooses Arcane Tradition at 2nd level
};

const ASI_LEVELS = [4, 8, 12, 16, 19];
const EXTRA_ASI_LEVELS: Record<string, number[]> = { Fighter: [6, 14], Rogue: [10] };
/** 2014 Eldritch Knight and Arcane Trickster: the levels where spells known rise. */
const THIRD_CASTER_SPELL_LEVELS = [3, 4, 7, 8, 10, 11, 13, 14, 16, 19, 20];

/**
 * #2213: true when reaching `newLevel` in one class gives the player an ability score, feat,
 * subclass or new spell to choose. The Level Up button does not make those choices (#2232).
 */
export function levelUpOwesChoice(
  className: string,
  newLevel: number,
  subclassName?: string | null,
): boolean {
  if (ASI_LEVELS.includes(newLevel) || EXTRA_ASI_LEVELS[className]?.includes(newLevel)) return true;
  if (!subclassName && SUBCLASS_CHOICE_LEVELS[className] === newLevel) return true;
  if (subclassName === 'Eldritch Knight' || subclassName === 'Arcane Trickster') {
    return THIRD_CASTER_SPELL_LEVELS.includes(newLevel);
  }
  // Cleric and druid prepare from the whole list; their one other choice is a cantrip at 10.
  if ((className === 'Cleric' || className === 'Druid') && newLevel === 10) return true;
  return (
    getSrdSpellQuotas(className, newLevel, 0).known >
    getSrdSpellQuotas(className, newLevel - 1, 0).known
  );
}
