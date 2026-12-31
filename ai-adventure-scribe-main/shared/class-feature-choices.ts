/**
 * Reading the choices stored in a character's `class_features` JSONB.
 *
 * The creation wizard stores one entry per class feature:
 * `Record<featureId, { name, description, choice? }>` where `choice` is the
 * full option string the player picked (e.g. a sorcerer's
 * `'Draconic Bloodline: Your innate magic comes from draconic magic...'`
 * under `sorcerous-origin`, a cleric's `'Life Domain: ...'` under
 * `divine-domain`). Level-1 derived stats (Draconic Resilience HP/AC) key off
 * that choice, and the browser, the Bun server and the test suites all read
 * it — so the parsing lives here, dependency-free, rather than being copied.
 */

import { SRD_SUBCLASSES } from './level-up-choices';
import { findSrdClass } from './srd-class-data';

export interface ClassFeatureChoiceEntry {
  name?: unknown;
  description?: unknown;
  choice?: unknown;
}

/** The option string chosen for one class feature, or null when none was stored. */
export function getClassFeatureChoice(classFeatures: unknown, featureId: string): string | null {
  if (!classFeatures || typeof classFeatures !== 'object') return null;
  const entry = (classFeatures as Record<string, ClassFeatureChoiceEntry>)[featureId];
  if (!entry || typeof entry !== 'object') return null;
  return typeof entry.choice === 'string' && entry.choice.length > 0 ? entry.choice : null;
}

/**
 * True when the character's Sorcerous Origin choice is Draconic Bloodline —
 * the origin whose level-1 features (Draconic Resilience, Dragon Ancestor)
 * change derived stats.
 */
export function isDraconicBloodline(classFeatures: unknown): boolean {
  const choice = getClassFeatureChoice(classFeatures, 'sorcerous-origin');
  return choice !== null && choice.startsWith('Draconic Bloodline');
}

/**
 * The subclass the wizard recorded in a class feature's choice string, or null.
 * A cleric's `'Life Domain: ...'` under `divine-domain` yields `'Life Domain'`.
 * Only names in `subclassNames` count, so an unrelated choice never matches.
 */
export function subclassFromClassFeatureChoices(
  classFeatures: unknown,
  subclassNames: readonly string[],
): string | null {
  if (!classFeatures || typeof classFeatures !== 'object') return null;
  for (const entry of Object.values(classFeatures)) {
    const choice = (entry as ClassFeatureChoiceEntry | null)?.choice;
    if (typeof choice !== 'string') continue;
    const match = subclassNames.find((name) => choice.startsWith(name));
    if (match) return match;
  }
  return null;
}

const firstLevelSubclass = (
  featureId: string,
  className: 'Cleric' | 'Sorcerer' | 'Warlock',
  words: string,
) => ({
  featureId,
  name: SRD_SUBCLASSES[className],
  option: `${SRD_SUBCLASSES[className]}: ${words}`,
});

/**
 * #2413: the classes that pick a subclass at level 1. Each has the one the game has whole. `option`
 * is what the wizard offers and stores.
 */
export const FIRST_LEVEL_SUBCLASSES = {
  Cleric: firstLevelSubclass(
    'divine-domain',
    'Cleric',
    'You gain heavy armor, healing that restores more, and the spells Bless and Cure Wounds.',
  ),
  Sorcerer: firstLevelSubclass(
    'sorcerous-origin',
    'Sorcerer',
    'Dragon magic is in your blood. You get more hit points, and a higher armor class without armor.',
  ),
  Warlock: firstLevelSubclass(
    'otherworldly-patron',
    'Warlock',
    'Your patron is a fiend. When you defeat a foe, you gain temporary hit points.',
  ),
};

const firstLevelSubclassOf = (className: string | null | undefined) =>
  FIRST_LEVEL_SUBCLASSES[
    findSrdClass(className ?? '')?.name as keyof typeof FIRST_LEVEL_SUBCLASSES
  ];

/** The subclass name in the class's own stored choice, whether or not the game has it. */
export function storedFirstLevelSubclass(
  classFeatures: unknown,
  className: string | null | undefined,
): string | null {
  const own = firstLevelSubclassOf(className);
  const choice = own && getClassFeatureChoice(classFeatures, own.featureId);
  if (!choice) return null;
  // As `isDraconicBloodline` reads it: what follows the name is not part of it.
  return choice.startsWith(own.name) ? own.name : choice.split(':')[0].trim();
}

/**
 * #2413: why a new hero cannot be made with this subclass, in words for the player, or null. The
 * body's `subclass` and the wizard's choice string both count. No subclass at all is allowed: the
 * sheet asks for it.
 */
export function firstLevelSubclassRefusal(
  className: string | null | undefined,
  subclassName: string | null | undefined,
  classFeatures: unknown,
): string | null {
  const own = firstLevelSubclassOf(className);
  if (!own) return null;
  const asked = [subclassName?.trim(), storedFirstLevelSubclass(classFeatures, className)];
  if (asked.every((name) => !name || name === own.name)) return null;
  const hero = findSrdClass(className ?? '')?.name;
  return `A ${hero} in this game can only take ${own.name}. Choose ${own.name} for this hero, then try again.`;
}

/** The class features whose stored choice IS the subclass, for the classes that pick at level 1. */
const SUBCLASS_FEATURE_IDS = Object.values(FIRST_LEVEL_SUBCLASSES).map((own) => own.featureId);

/**
 * True when the creation wizard stored a subclass pick. The wizard offers names the subclass table
 * does not know (a Storm Domain cleric); such a hero has chosen too, so it does not owe a subclass.
 */
export function hasSubclassFeatureChoice(classFeatures: unknown): boolean {
  return SUBCLASS_FEATURE_IDS.some((id) => getClassFeatureChoice(classFeatures, id) !== null);
}
