/**
 * Combat participants, monster attacks, dice rolls, and per-turn actions.
 */

import type {
  CharacterResources,
  ClassFeature,
  RacialTrait,
  SpellSlotConfig,
  SpellSlotLevel,
} from './combat-features';
import type {
  ActionType,
  Condition,
  CoverInfo,
  DamageType,
  FightingStyle,
  ObscurementLevel,
  ReactionOpportunity,
  VisionInfo,
} from './combat-mechanics';
import type { SpellMark } from '../../shared/fight-effects';
import type { Equipment } from '@/data/equipmentOptions';

// ===========================
// Combat Participants
// ===========================

export interface CombatParticipant {
  id: string;
  name: string;
  /** Bible heading to show players when it differs from `name` (the DM's label; #2398). */
  displayName?: string;
  participantType: 'player' | 'enemy' | 'npc' | 'monster';
  /** The server's authored disposition (ally, friend, hostile). The engine skips allies for distance (#153). */
  disposition?: string;
  /** Engine-supplied health tier; absent when the server has no current status. */
  healthCondition?: 'unharmed' | 'wounded' | 'bloodied' | 'near death';
  characterId?: string;
  raging?: boolean;
  /** Live spells on this participant, from the engine (#2271): "Held", "Bane". */
  spellMarks?: SpellMark[];
  characterClass?: string;
  level?: number;

  // Visual assets (from campaign chunks)
  portraitUrl?: string;
  assetKey?: string;

  // Combat stats
  maxHitPoints: number;
  currentHitPoints: number;
  temporaryHitPoints: number;
  armorClass: number;
  magicAttackBonus?: number;
  magicDamageBonus?: number;
  magicSaveBonus?: number;
  magicAbilityBonuses?: Partial<
    Record<
      'strength' | 'dexterity' | 'constitution' | 'intelligence' | 'wisdom' | 'charisma',
      number
    >
  >;
  magicSpecialProperties?: string[];
  initiative: number;
  initiativeBonus?: number;
  abilityScores?: {
    strength?: { modifier?: number };
    dexterity?: { modifier?: number };
    constitution?: { modifier?: number; savingThrow?: boolean };
  };
  skillProficiencies?: string[];
  speed: number;

  // Turn tracking
  actionTaken: boolean;
  attackSwingsRemaining?: number;
  bonusActionTaken: boolean;
  reactionTaken: boolean;
  movementUsed: number;

  // Foundry VTT integration
  position?: { x: number; y: number; sceneId: string };
  tokenId?: string;
  movementRemaining: number;

  // Reaction tracking
  reactionOpportunities: ReactionOpportunity[];

  // Combat state
  conditions: Condition[];
  deathSaves: {
    successes: number;
    failures: number;
  };
  isStable?: boolean;
  isDead?: boolean;
  isUnconscious?: boolean;
  /** `false` once the server has taken the participant out of the initiative order. */
  isActive?: boolean;

  // Weapon tracking
  mainHandWeapon?: Equipment;
  offHandWeapon?: Equipment;

  // Class features
  classFeatures?: ClassFeature[];
  resources?: CharacterResources;
  isRaging?: boolean; // Track if Barbarian is currently raging
  activeConcentration?: string | null;

  // Feats
  /** Mirrors `Character.feats`: a list of feat ids from `src/data/featOptions.ts` (e.g. 'mobile'). */
  feats?: string[];

  // Spellcasting
  spellSlots?: Record<SpellSlotLevel, SpellSlotConfig>;
  preparedSpells?: string[];

  // Damage resistances, immunities, and vulnerabilities
  damageResistances: DamageType[];
  damageImmunities: DamageType[];
  damageVulnerabilities: DamageType[];

  // Fighting styles
  fightingStyles?: FightingStyle[];

  // Racial traits
  racialTraits?: RacialTrait[];

  // Vision and stealth
  visionTypes?: VisionInfo[];
  obscurement?: ObscurementLevel;
  isHidden?: boolean;
  stealthCheckBonus?: number;
  stealthDisadvantage?: boolean;

  // Cover (used for AC calculation - see utils/fightingStyles.ts getTotalAC)
  cover?: CoverInfo;

  // Monster data for detected enemies
  monsterData?: {
    type: string;
    challengeRating: string;
    alignment: string;
    specialAbilities: string[];
    attacks: MonsterAttack[];
    /** Ordered attack names for the creature's Multiattack action. */
    multiattackSequence?: string[];
    savingThrowBonuses?: Record<string, number>;
    hasLegendaryActions?: boolean;
  };
}

export interface MonsterAttack {
  name: string;
  attackBonus: number;
  damageRoll: string; // "1d8+3"
  damageType: DamageType;
  reach: number;
  description: string;
}

// ===========================
// Combat Actions & Rolls
// ===========================

export interface DiceRoll {
  dieType: number; // d4, d6, d8, d10, d12, d20
  count: number;
  modifier: number;
  results: number[]; // All dice rolled (for advantage/disadvantage, includes all dice)
  keptResults: number[]; // Which dice were actually used
  total: number;
  advantage?: boolean;
  disadvantage?: boolean;
  critical?: boolean;
  naturalRoll?: number; // The natural die result before modifiers (for critical detection)
  /** Existing narrative-roll verdict, when a DC was supplied. */
  checkSuccess?: boolean;
  isRageBonus?: boolean; // Marks a roll that already includes a Barbarian rage bonus
}

export interface CombatAction {
  id: string;
  encounterId: string;
  participantId: string;
  targetParticipantId?: string;

  // Turn tracking
  round: number;
  turnOrder: number;

  // Action details
  actionType: ActionType;
  description: string;
  /** Class feature name for use_class_feature actions (e.g. 'rage'); set by use-combat-mechanics (#453). */
  featureUsed?: string;

  // Spell-specific information
  spellName?: string;
  spellLevel?: number;
  components?: {
    verbal?: boolean;
    somatic?: boolean;
    material?: boolean;
    materialDescription?: string;
    materialCost?: number;
    materialConsumed?: boolean;
  };

  // Dice rolls made
  attackRoll?: DiceRoll;
  damageRolls?: DiceRoll[];
  savingThrows?: DiceRoll[];

  // Results
  hit?: boolean;
  damageDealt?: number;
  damageType?: DamageType;
  conditionsApplied?: Condition[];

  // Supplementary state-change details (damage/heal side effects)
  effects?: {
    newHitPoints?: number;
    unconscious?: boolean;
    concentrationLost?: boolean;
    revivedFromUnconscious?: boolean;
  };

  // Narrative (from AI DM)
  dmNarration?: string;

  timestamp: Date;
}
