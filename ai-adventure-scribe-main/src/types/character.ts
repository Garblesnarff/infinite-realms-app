import { hasToughFeat } from '../../shared/level-1-hit-points';
import { hasMobileFeat } from '../../shared/srd-race-speed-data';

import type { OptionSelection } from './enhancement-options';
import type { Condition, DamageType, VisionInfo, ObscurementLevel } from '@/types/combat';

import { serializePersonalityEnvelope } from '@/utils/character/personality-envelope';

export interface Ability {
  score: number;
  modifier: number;
  savingThrow: boolean;
}

export interface AbilityScores {
  strength: Ability;
  dexterity: Ability;
  constitution: Ability;
  intelligence: Ability;
  wisdom: Ability;
  charisma: Ability;
}

export interface CharacterRace {
  id: string;
  name: string;
  description: string;
  abilityScoreIncrease: Partial<Record<keyof AbilityScores, number>>;
  speed: number;
  traits: string[];
  languages: string[];
  /** Skill proficiencies the race itself grants (e.g. a half-orc's Menacing). */
  skillProficiencies?: string[];
  subraces?: Subrace[];
  backgroundImage?: string;
  heightRange?: [number, number];
  weightRange?: [number, number];
}

export interface Spell {
  id: string;
  name: string;
  level: number;
  school: string;
  casting_time: string;
  range_text: string;
  components: string;
  // Detailed component breakdown
  components_verbal?: boolean;
  components_somatic?: boolean;
  components_material?: boolean;
  material_components?: string;
  material_cost_gp?: number;
  material_consumed?: boolean;
  duration: string;
  description: string;
  higher_level_text?: string;
  damage?: string;
  /** How many creatures a healing spell heals with one cast. */
  healing_targets?: number;
  ritual?: boolean;
  concentration?: boolean;
  // Preparation requirements
  is_prepared?: boolean;
  alwaysPrepared?: boolean; // For certain class features
  preparationRequirement?: string; // Special preparation requirements
  source_feature?: string;
}

export interface Subrace {
  id: string;
  name: string;
  description: string;
  abilityScoreIncrease: Partial<Record<keyof AbilityScores, number>>;
  traits: string[];
  speed?: number;
  languages?: string[];
  cantrips?: string[];
  spells?: string[]; // Racial spells gained at higher levels
  // Optional background image for UI cards
  backgroundImage?: string;
  bonusCantrip?: {
    source: 'any' | 'wizard' | 'cleric' | 'druid' | 'bard' | 'sorcerer' | 'warlock';
    count: number;
  }; // For High Elf wizard cantrip, etc.
  weaponProficiencies?: string[];
  armorProficiencies?: string[];
}

export interface ClassFeature {
  id: string;
  name: string;
  description: string;
  choices?: {
    name: string;
    options: string[];
    description?: string;
  };
}

export interface SubclassFeature extends ClassFeature {
  level: number;
}

export interface CharacterSubclass {
  id: string;
  name: string;
  description: string;
  features: SubclassFeature[];
  /** Armor proficiencies the subclass grants on top of the class list (e.g. Life Domain heavy armor). */
  armorProficiencies?: string[];
  /**
   * Spells the subclass always has prepared, keyed by the character level at
   * which they are gained (cleric domain spells: the key is the cleric level
   * whose spell slots they use). They never count against the prepared cap.
   */
  domainSpells?: Record<number, string[]>;
}

export interface CharacterClass {
  id: string;
  name: string;
  description: string;
  hitDie: number;
  primaryAbility: keyof AbilityScores;
  savingThrowProficiencies: (keyof AbilityScores)[];
  skillChoices: string[];
  numSkillChoices: number;
  // Optional background image for class selection cards
  backgroundImage?: string;
  spellcasting?: {
    ability: keyof AbilityScores;
    cantripsKnown: number;
    spellsKnown?: number;
    ritualCasting?: boolean;
    spellbook?: boolean;
    pactMagic?: boolean;
  };
  classFeatures: ClassFeature[];
  subclasses: CharacterSubclass[];
  armorProficiencies: string[];
  weaponProficiencies: string[];
  toolProficiencies?: string[];
  /** Languages the class itself grants (e.g. Druidic for druids). */
  languages?: string[];
}

export interface CharacterBackground {
  id: string;
  name: string;
  description: string;
  skillProficiencies: string[];
  toolProficiencies: string[];
  languages: number;
  equipment: string[];
  feature: {
    name: string;
    description: string;
  };
  suggestedPersonalityTraits?: string[];
  suggestedIdeals?: string[];
  suggestedBonds?: string[];
  suggestedFlaws?: string[];
}

// ===========================
// Character Sharing & Permissions
// ===========================

/**
 * Sharing mode for characters
 */
export enum SharingMode {
  PRIVATE = 'private',
  VIEW_ONLY = 'view_only',
  CAN_EDIT = 'can_edit',
  CO_OWNER = 'co_owner',
}

/**
 * Permission level for character access
 */
export enum PermissionLevel {
  VIEWER = 'viewer',
  EDITOR = 'editor',
  OWNER = 'owner',
}

/**
 * Character permission entry
 */
export interface CharacterPermission {
  id: string;
  characterId: string;
  userId: string;
  permissionLevel: PermissionLevel;
  grantedBy: string; // User ID who granted permission
  grantedAt: string; // ISO timestamp
  expiresAt?: string; // Optional expiration timestamp
  canShare?: boolean; // Can this user share with others
}

/**
 * Character folder for organization
 */
export interface CharacterFolder {
  id: string;
  userId: string;
  campaignId?: string;
  name: string;
  description?: string;
  color?: string; // Hex color for folder
  icon?: string; // Icon identifier
  parentFolderId?: string; // For nested folders
  characterIds: string[];
  sharingMode: SharingMode;
  createdAt: string;
  updatedAt: string;
}

/**
 * #2701: the character sheet's save callback. The sheet's managers call this
 * with the edited character; it persists the changed fields through the
 * character update API and resolves true when the write landed (false when it
 * failed — the caller then shows the error instead of its success toast).
 */
export type CharacterSheetUpdateFn = (updatedCharacter: Character) => Promise<boolean>;

export interface Character {
  id?: string;
  /**
   * #2327: the id that a new hero of the wizard gets. It stays the same when the player presses
   * Complete Character again, so a lost answer does not make a second hero.
   */
  newHeroId?: string;
  /** #2327: what each try to save the hero sent (`storedHeroText`), or 'changed' when two differ. */
  newHeroSent?: string;
  user_id?: string;
  campaign_id?: string | null;
  name?: string;
  gender?: 'male' | 'female';
  age?: number;
  height?: number;
  weight?: number;
  eyes?: string;
  skin?: string;
  hair?: string;
  description?: string;
  race?: CharacterRace | null;
  subrace?: Subrace | null;
  class?: CharacterClass | null;
  /** Chosen subclass from `character_subclasses` (#1019). */
  subclassName?: string;
  /** Feature names from `character_features`, in acquired-level order (#1019). */
  grantedFeatureNames?: string[];
  level?: number;
  background?: CharacterBackground | null;
  abilityScores?: AbilityScores;
  // Racial ability choices (e.g., Half-Elf chooses 2 abilities for +1)
  racialAbilityChoices?: {
    halfElf?: [string, string]; // Two abilities chosen for +1 bonus
    variantHuman?: [string, string]; // Two abilities chosen for +1 bonus
  };
  experience?: number;
  alignment?: string;
  personalityTraits?: string[];
  ideals?: string[];
  bonds?: string[];
  flaws?: string[];
  // Enhancement system integration
  enhancementSelections?: OptionSelection[];
  enhancementEffects?: {
    traits?: string[];
    skillBonus?: string[];
    abilityBonus?: Record<string, number>;
    languages?: string[];
    equipment?: string[];
    resistances?: string[];
    expertise?: string[];
  };
  // Inspiration System
  inspiration?: boolean;
  personalityNotes?: string;
  // Enhanced personality integration
  personalityIntegration?: {
    activeTraits: string[];
    inspirationTriggers: string[];
    lastInspiration?: string;
    inspirationHistory: Array<{
      date: string;
      trigger: string;
      source: 'trait' | 'ideal' | 'bond' | 'flaw' | 'dm';
      description: string;
    }>;
  };
  conditions?: Condition[];
  /**
   * #709: the spell the character is concentrating on, from the server's
   * `character_concentration` row (GET /v1/characters/:id overlays it). Null
   * when not concentrating. This is the server-side state; the legacy
   * client-managed `activeConcentration` is separate.
   */
  concentration?: { spellName: string; spellId: string | null } | null;
  equipment?: string[];
  selectedEquipmentOptionIndex?: number; // Tracks which equipment option was selected (for UI feedback)
  skillProficiencies?: string[];
  racialSkillChoices?: string[];
  expertiseProficiencies?: string[];
  toolProficiencies?: string[];
  savingThrowProficiencies?: (keyof AbilityScores)[];
  languages?: string[];
  remainingAbilityPoints?: number;
  /** UI-only method used to validate the selected ability-score rules. */
  abilityScoreMethod?: 'pointBuy' | 'standardArray' | 'roll';
  // Spellcasting
  cantrips?: string[];
  knownSpells?: string[];
  preparedSpells?: string[];
  // #2710: kebab-case ids of prepared spells, for the save path.
  // preparedSpells holds names (for GET); this holds ids (for UUID mapping).
  preparedSpellIds?: string[];
  // Advanced Spellcasting Features
  metamagicOptions?: string[];
  /** #1233: envelope keys the sheet does not own, kept verbatim so a save writes them back. */
  personalityEnvelopeExtras?: Record<string, unknown>;
  sorceryPoints?: {
    maximum: number;
    current: number;
  };
  pactMagicSpells?: string[];
  pactSlots?: {
    maximum: number;
    current: number;
    level: number;
  };
  ritualSpells?: string[];
  // New: Spell slot management
  spellSlots?: Record<number, { max: number; current: number }>; // Levels 1-9
  activeConcentration?: string | null; // Currently concentrated spell name
  // Class Features
  classFeatures?: Record<string, any>;
  // Fighting Styles
  fightingStyles?: string[];
  // Feats
  feats?: string[];
  // Hit Points & Hit Dice
  hitPoints?: {
    maximum: number;
    current: number;
    temporary: number;
  };
  hitDice?: {
    total: number;
    remaining: number;
    type: string; // e.g., "d8", "d10"
  };
  // Equipment & Inventory
  inventory?: Array<{
    itemId: string;
    /**
     * Row id the attune route receives (`character_equipment.id` or
     * `inventory_items.id`). The game sheet keeps the item name in `itemId`
     * so weapon and armour resolution stay on the name.
     */
    equipmentId?: string;
    /** #205: the item's display name, loaded from character_equipment.item_name. */
    itemName?: string;
    itemType?: string;
    properties?: Record<string, unknown>;
    description?: string;
    quantity: number;
    weight?: number;
    equipped: boolean;
    // Magic item properties
    isMagic?: boolean;
    magicBonus?: number;
    magicProperties?: string[];
    requiresAttunement?: boolean;
    isAttuned?: boolean;
    attunementRequirements?: string;
    magicItemType?: 'weapon' | 'armor' | 'ring' | 'rod' | 'staff' | 'wand' | 'wondrous';
    magicItemRarity?: 'common' | 'uncommon' | 'rare' | 'very_rare' | 'legendary' | 'artifact';
    magicEffects?: {
      // Combat bonuses
      attackBonus?: number;
      damageBonus?: number;
      acBonus?: number;
      saveBonus?: number;
      // Ability score bonuses
      abilityScoreBonus?: {
        ability: 'strength' | 'dexterity' | 'constitution' | 'intelligence' | 'wisdom' | 'charisma';
        bonus: number;
      };
      // Special effects
      specialProperties?: string[];
      // Spellcasting properties
      spellEffects?: {
        spellName: string;
        spellLevel?: number;
        charges?: number;
        maxCharges?: number;
        rechargeRate?: 'daily' | 'dawn' | 'dusk' | 'weekly' | 'monthly';
      }[];
    };
  }>;
  currency?: {
    cp: number;
    sp: number;
    ep: number;
    gp: number;
    pp: number;
  };
  armorClass?: number;
  equippedArmor?: string;
  equippedShield?: string;
  equippedWeapons?: string[];
  // Character Advancement & Multiclassing
  classLevels?: Array<{
    classId: string;
    className: string;
    level: number;
    hitDie: number;
    features: string[];
  }>;
  levelHistory?: Array<{
    level: number;
    classId: string;
    hitPointsGained: number;
    featuresGained: string[];
    date: string;
  }>;
  // Experience and Level
  totalLevel?: number;
  // Damage Resistances, Immunities, and Vulnerabilities
  damageResistances?: DamageType[];
  damageImmunities?: DamageType[];
  damageVulnerabilities?: DamageType[];
  // Vision and Stealth
  visionTypes?: VisionInfo[];
  obscurement?: ObscurementLevel;
  isHidden?: boolean;
  stealthCheckBonus?: number;
  // New AI-generated fields
  avatar_url?: string;
  image_url?: string;
  /** #1741: the premade's title, shown after the name as "Mara, the Seeker". */
  starter_title?: string | null;
  background_image?: string;
  theme?: string;
  appearance?: string;
  personality_traits?: string;
  personality_notes?: string;
  backstory_elements?: string;
  sessionNotes?: string;
  created_at?: string;
  updated_at?: string;
  // Character stats from character_stats table
  character_stats?:
    | {
        strength?: number;
        dexterity?: number;
        constitution?: number;
        intelligence?: number;
        wisdom?: number;
        charisma?: number;
        max_hit_points?: number;
        current_hit_points?: number;
        armor_class?: number;
        speed?: number;
        temporary_hit_points?: number;
        initiative_bonus?: number;
        is_conscious?: boolean;
        death_saves_successes?: number;
        death_saves_failures?: number;
        /** #2517: the single truth for "dead". */
        vital_state?: string;
        died_at?: string | null;
      }
    | Array<{
        strength?: number;
        dexterity?: number;
        constitution?: number;
        intelligence?: number;
        wisdom?: number;
        charisma?: number;
        max_hit_points?: number;
        current_hit_points?: number;
        armor_class?: number;
        speed?: number;
        temporary_hit_points?: number;
        initiative_bonus?: number;
        is_conscious?: boolean;
        death_saves_successes?: number;
        death_saves_failures?: number;
        /** #2517: the single truth for "dead". */
        vital_state?: string;
        died_at?: string | null;
      }>;
}

// Helper function to transform Character object for Supabase
export function transformCharacterForStorage(character: Character) {
  return {
    id: character.id,
    user_id: character.user_id || '',
    campaign_id: character.campaign_id || null,
    name: character.name || '',
    description: character.description || '',
    race: character.race?.name || '',
    subrace: character.subrace?.name || null,
    class: character.class?.name || '',
    level: character.level || 1,
    background: character.background?.name || null,
    alignment: character.alignment || '',
    experience_points: character.experience || 0,
    avatar_url: character.avatar_url || '',
    image_url: character.image_url || '',
    background_image: character.background_image || '',
    theme: character.theme || '',
    appearance: character.appearance || '',
    personality_traits: character.personality_traits || '',
    // #2701: the sheet persists the trait/ideal/bond/flaw arrays, inspiration
    // state, and any legacy plain-text notes as a JSON envelope in this
    // column. Both writers (this one and buildSheetUpdatePayload) serialize
    // the same envelope — writing the raw `personality_notes` string here
    // would drop the arrays on one path and the legacy text on the other.
    // (No runtime import cycle: data-transformers imports only types from
    // this module.)
    personality_notes: serializePersonalityEnvelope(character),
    backstory_elements: character.backstory_elements || '',
    session_notes: character.sessionNotes || '',
    skill_proficiencies: (character.skillProficiencies || []).join(','),
    expertise_proficiencies: (character.expertiseProficiencies || []).join(','),
    tool_proficiencies: (character.toolProficiencies || []).join(','),
    saving_throw_proficiencies: (character.savingThrowProficiencies || []).join(','),
    languages: character.languages || [],
    cantrips: (character.cantrips || []).join(','),
    known_spells: (character.knownSpells || []).join(','),
    prepared_spells: (character.preparedSpells || []).join(','),
    ritual_spells: (character.ritualSpells || []).join(','),
    // Spell slots are not persisted from the sheet: the engine's
    // character_spell_slots table is the single source of truth (#2598), and
    // every sheet-facing read serves it. Writing the sheet's local view back
    // into the legacy JSONB column is what kept the two stores disagreeing.
    pact_slots: JSON.stringify(character.pactSlots || {}),
    active_concentration: character.activeConcentration || null,
    class_features: JSON.stringify({
      ...character.classFeatures,
      ...(hasToughFeat(character.feats, character.classFeatures)
        ? { 'feat:tough': { name: 'Tough', description: '+2 hit points per level' } }
        : {}),
      ...(hasMobileFeat(character.feats, character.classFeatures) &&
      !hasMobileFeat(undefined, character.classFeatures)
        ? { 'feat:mobile': { name: 'Mobile', description: '+10 feet walking speed' } }
        : {}),
    }),
    // #204: wizard step-12 quirk picks; the loader reads them back into
    // enhancementSelections so the sheet's Enhancements tab shows them.
    enhancement_selections: JSON.stringify(character.enhancementSelections || []),
    // Fighting Styles
    fighting_styles: JSON.stringify(character.fightingStyles || []),
    // #901: the *_pieces columns are integers; never put a fraction on the
    // wire (a resumed draft can still carry a pre-fix fractional balance).
    copper_pieces: Math.floor(character.currency?.cp || 0),
    silver_pieces: Math.floor(character.currency?.sp || 0),
    electrum_pieces: Math.floor(character.currency?.ep || 0),
    gold_pieces: Math.floor(character.currency?.gp || 0),
    platinum_pieces: Math.floor(character.currency?.pp || 0),
    // Damage Resistances, Immunities, and Vulnerabilities
    damage_resistances: JSON.stringify(character.damageResistances || []),
    damage_immunities: JSON.stringify(character.damageImmunities || []),
    damage_vulnerabilities: JSON.stringify(character.damageVulnerabilities || []),
    // Vision and Stealth
    vision_types: JSON.stringify(character.visionTypes || []),
    obscurement: character.obscurement || 'clear',
    is_hidden: character.isHidden || false,
    stealth_check_bonus: character.stealthCheckBonus || 0,
    updated_at: new Date().toISOString(),
  };
}
