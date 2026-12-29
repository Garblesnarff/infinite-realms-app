/**
 * Class Features System Type Definitions
 *
 * Type-safe interfaces for D&D 5E class features including feature library,
 * character features, subclass tracking, and feature usage.
 */

import { SUBCLASS_CHOICE_LEVELS } from '../../../shared/level-up-choices';

/**
 * Feature usage type - how the feature is activated
 */
export type FeatureUsageType = 'passive' | 'action' | 'bonus_action' | 'reaction' | 'limited_use';

/**
 * Rest type - when feature uses are restored
 */
export type RestType = 'at_will' | 'short_rest' | 'long_rest' | 'other';

/**
 * Class feature from the library
 */
export interface ClassFeature {
  id: string;
  className: string;
  subclassName: string | null;
  featureName: string;
  levelAcquired: number;
  description: string;
  mechanicalEffects: string | null;
  usageType: FeatureUsageType | null;
  usesPerRest: RestType | null;
  usesCount: number | null;
  createdAt: Date;
}

/**
 * Feature granted to a character
 */
export interface CharacterFeature {
  id: string;
  characterId: string;
  featureId: string;
  usesRemaining: number | null;
  isActive: boolean;
  acquiredAtLevel: number;
  createdAt: Date;
  // Joined data from class_features_library
  feature?: ClassFeature;
}

/**
 * Character's subclass choice
 */
export interface CharacterSubclass {
  id: string;
  characterId: string;
  className: string;
  subclassName: string;
  chosenAtLevel: number;
  createdAt: Date;
}

/**
 * Subclass choice information
 */
export interface SubclassChoice {
  className: string;
  subclassName: string;
  level: number;
}

/**
 * Feature usage log entry
 */
export interface FeatureUsageLog {
  id: string;
  characterId: string;
  featureId: string;
  sessionId: string | null;
  usedAt: Date;
  context: string | null;
  createdAt: Date;
}

/**
 * Input for granting a feature to a character
 */
export interface GrantFeatureInput {
  characterId: string;
  featureId: string;
  acquiredAtLevel: number;
  userId?: string;
}

/**
 * Input for using a feature
 */
export interface UseFeatureInput {
  characterId: string;
  featureId: string;
  context?: string;
  sessionId?: string;
  // #1233: the slot level to spend (Divine Smite) and the option to apply (Metamagic /
  // Flexible Casting). Absent, the variable-cost features refuse as before.
  slotLevel?: number;
  option?: string;
  userId?: string;
}

/**
 * Result of using a feature
 */
export interface UseFeatureResult {
  success: boolean;
  usesRemaining: number;
  effect: string;
  message: string;
}

/**
 * Input for restoring features after rest
 */
export interface RestoreFeaturesInput {
  characterId: string;
  restType: 'short' | 'long';
  userId?: string;
}

/**
 * Result of restoring features
 */
export interface RestoreFeaturesResult {
  featuresRestored: string[];
  restoredCount: number;
}

/**
 * Input for setting a character's subclass
 */
export interface SetSubclassInput {
  characterId: string;
  className: string;
  subclassName: string;
  userId?: string;
}

/**
 * Result of setting a subclass
 */
export interface SetSubclassResult {
  subclass: string;
  newFeatures: ClassFeature[];
  /** What the subclass adds to the maximum (Draconic Resilience). */
  hitPointsGained: number;
  message: string;
}

/**
 * Query parameters for getting features library
 */
export interface GetFeaturesLibraryParams {
  className?: string;
  subclass?: string;
  level?: number;
}

/**
 * Available subclasses for a class
 */
export interface AvailableSubclasses {
  className: string;
  subclasses: string[];
}

/**
 * Character features with usage information
 */
export interface CharacterFeaturesWithUsage {
  features: CharacterFeature[];
  usesRemaining: Record<string, number>;
  /** #2261: the counts the sheet shows, by sheet key (`rage`, `ki`, `lay_on_hands`...). */
  counts?: Record<string, { currentUses: number; maxUses: number }>;
  /** #2261: why Arcane or Natural Recovery cannot be used now, or null. Only for its owners. */
  slotRecoveryBlocked?: string | null;
  /** #2261: what the player picked inside a feature, by feature name. Absent without a pick. */
  picks?: Record<string, string[]>;
}

/**
 * Feature usage history query params
 */
export interface FeatureUsageHistoryParams {
  characterId: string;
  featureId?: string;
  sessionId?: string;
  limit?: number;
  userId?: string;
}

/**
 * Subclass choice level mapping. Owned by shared/level-up-choices.ts.
 */
export { SUBCLASS_CHOICE_LEVELS };

/**
 * Available subclasses by class (PHB only)
 */
export const AVAILABLE_SUBCLASSES: Record<string, string[]> = {
  Fighter: ['Champion', 'Battle Master', 'Eldritch Knight'],
  Rogue: ['Thief', 'Assassin', 'Arcane Trickster'],
  Wizard: [
    'School of Evocation',
    'School of Abjuration',
    'School of Conjuration',
    'School of Divination',
    'School of Enchantment',
    'School of Illusion',
    'School of Necromancy',
    'School of Transmutation',
  ],
  Cleric: [
    'Life Domain',
    'War Domain',
    'Knowledge Domain',
    'Light Domain',
    'Nature Domain',
    'Tempest Domain',
    'Trickery Domain',
  ],
  Barbarian: ['Path of the Berserker', 'Path of the Totem Warrior'],
  Bard: ['College of Lore', 'College of Valor'],
  Druid: ['Circle of the Land', 'Circle of the Moon'],
  Monk: ['Way of the Open Hand', 'Way of Shadow', 'Way of the Four Elements'],
  Paladin: ['Oath of Devotion', 'Oath of the Ancients', 'Oath of Vengeance'],
  Ranger: ['Hunter', 'Beast Master'],
  Sorcerer: ['Draconic Bloodline', 'Wild Magic'],
  Warlock: ['The Archfey', 'The Fiend', 'The Great Old One'],
};
