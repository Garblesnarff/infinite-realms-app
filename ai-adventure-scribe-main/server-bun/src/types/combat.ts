/**
 * Combat System Type Definitions
 *
 * Type-safe interfaces for D&D 5E combat initiative and turn order system
 */

import type { PendingCombatIntent } from '../../../db/schema/index';
import type { DamageRoll } from '../../../shared/damage-parts';
import type { HealingOutcome } from '../../../shared/healing-line';
import type { ConcentrationCheckResult } from '../services/combat/concentration-service.js';
import type { ConfirmedSmiteHit } from '../services/combat/smite-choice.js';
import type { EntitySize } from '../tactical/types.js';

/**
 * @openapi
 * components:
 *   schemas:
 *     CombatEncounter:
 *       type: object
 *       properties:
 *         id:
 *           type: string
 *           format: uuid
 *         sessionId:
 *           type: string
 *           format: uuid
 *         startedAt:
 *           type: string
 *           format: date-time
 *         endedAt:
 *           type: string
 *           format: date-time
 *           nullable: true
 *         currentRound:
 *           type: integer
 *           minimum: 1
 *         currentTurnOrder:
 *           type: integer
 *           minimum: 0
 *         status:
 *           type: string
 *           enum: [active, paused, completed]
 *         createdAt:
 *           type: string
 *           format: date-time
 *         updatedAt:
 *           type: string
 *           format: date-time
 *
 *     CombatParticipant:
 *       type: object
 *       properties:
 *         id:
 *           type: string
 *           format: uuid
 *         encounterId:
 *           type: string
 *           format: uuid
 *         characterId:
 *           type: string
 *           format: uuid
 *           nullable: true
 *         npcId:
 *           type: string
 *           format: uuid
 *           nullable: true
 *         name:
 *           type: string
 *         initiative:
 *           type: integer
 *         initiativeModifier:
 *           type: integer
 *         turnOrder:
 *           type: integer
 *         isActive:
 *           type: boolean
 *         hpCurrent:
 *           type: integer
 *           nullable: true
 *         hpMax:
 *           type: integer
 *           nullable: true
 *         conditions:
 *           type: array
 *           items:
 *             type: string
 *
 *     CombatState:
 *       type: object
 *       properties:
 *         encounter:
 *           $ref: '#/components/schemas/CombatEncounter'
 *         participants:
 *           type: array
 *           items:
 *             $ref: '#/components/schemas/CombatParticipant'
 *         turnOrder:
 *           type: array
 *           items:
 *             type: object
 *             properties:
 *               participant:
 *                 $ref: '#/components/schemas/CombatParticipant'
 *               isCurrent:
 *                 type: boolean
 *               hasGone:
 *                 type: boolean
 *         currentParticipant:
 *           allOf:
 *             - $ref: '#/components/schemas/CombatParticipant'
 *           nullable: true
 *
 *     AttackResult:
 *       type: object
 *       properties:
 *         hit:
 *           type: boolean
 *         d20:
 *           type: integer
 *         attackBonus:
 *           type: integer
 *         targetAC:
 *           type: integer
 *         totalAttackRoll:
 *           type: integer
 *         damage:
 *           type: integer
 *         damageType:
 *           type: string
 *           enum: [acid, bludgeoning, cold, fire, force, lightning, necrotic, piercing, poison, psychic, radiant, slashing, thunder]
 *         finalDamage:
 *           type: integer
 *         targetNewHp:
 *           type: integer
 *         targetIsConscious:
 *           type: boolean
 *         targetIsDead:
 *           type: boolean
 *         targetCondition:
 *           type: string
 *           enum: [unharmed, wounded, bloodied, near death]
 *         isCritical:
 *           type: boolean
 *         autoRolled:
 *           type: boolean
 *         effectiveResistance:
 *           type: boolean
 *         effectiveVulnerability:
 *           type: boolean
 *         effectiveImmunity:
 *           type: boolean
 *
 *     ParticipantCondition:
 *       type: object
 *       properties:
 *         id:
 *           type: string
 *           format: uuid
 *         participantId:
 *           type: string
 *           format: uuid
 *         conditionId:
 *           type: string
 *           format: uuid
 *         conditionName:
 *           type: string
 *         durationType:
 *           type: string
 *           enum: [rounds, minutes, hours, until_save, permanent]
 *         durationValue:
 *           type: integer
 *           nullable: true
 *         saveDc:
 *           type: integer
 *           nullable: true
 *         saveAbility:
 *           type: string
 *           enum: [strength, dexterity, constitution, intelligence, wisdom, charisma]
 *           nullable: true
 *         appliedAtRound:
 *           type: integer
 *         expiresAtRound:
 *           type: integer
 *           nullable: true
 *         sourceDescription:
 *           type: string
 *           nullable: true
 *         isActive:
 *           type: boolean
 *
 *     DamageResult:
 *       type: object
 *       properties:
 *         participantId:
 *           type: string
 *           format: uuid
 *         originalDamage:
 *           type: integer
 *         modifiedDamage:
 *           type: integer
 *         tempHpLost:
 *           type: integer
 *         hpLost:
 *           type: integer
 *         newCurrentHp:
 *           type: integer
 *         newTempHp:
 *           type: integer
 *         isConscious:
 *           type: boolean
 *         isDead:
 *           type: boolean
 *         wasResisted:
 *           type: boolean
 *         wasVulnerable:
 *           type: boolean
 *         wasImmune:
 *           type: boolean
 *         massiveDamage:
 *           type: boolean
 *
 *     HealingResult:
 *       type: object
 *       properties:
 *         participantId:
 *           type: string
 *           format: uuid
 *         healingAmount:
 *           type: integer
 *         healingApplied:
 *           type: integer
 *         overheal:
 *           type: integer
 *         newCurrentHp:
 *           type: integer
 *         wasRevived:
 *           type: boolean
 *         isConscious:
 *           type: boolean
 *
 *     DeathSaveResult:
 *       type: object
 *       properties:
 *         participantId:
 *           type: string
 *           format: uuid
 *         roll:
 *           type: integer
 *           minimum: 1
 *           maximum: 20
 *         isSuccess:
 *           type: boolean
 *         isCritical:
 *           type: boolean
 *         successes:
 *           type: integer
 *           minimum: 0
 *           maximum: 3
 *         failures:
 *           type: integer
 *           minimum: 0
 *           maximum: 3
 *         isStabilized:
 *           type: boolean
 *         isDead:
 *           type: boolean
 *         wasRevived:
 *           type: boolean
 *         newCurrentHp:
 *           type: integer
 */

/**
 * Combat encounter status
 */
export type CombatStatus = 'active' | 'paused' | 'completed';

/**
 * Why an encounter stopped. Every terminal transition names one of these, and the name is
 * stored on the row, reported in telemetry, and turned into the sentence the DM narrates.
 *
 * The closed set is the point. Run 18 ended an encounter through the one path that recorded
 * nothing at all, and "completed" was then indistinguishable from a victory. There is no
 * member of this union meaning "no reason given".
 */
export type CombatEndReason =
  /** The last hostile went down. A victory. */
  | 'last_hostile_defeated'
  /** No member of the party is standing, dying or stable. A TPK; the hero is dead. */
  | 'party_defeated'
  /**
   * Nobody on the party's side is standing or dying and at least one player is stable (SRD 5.1:
   * unconscious, no longer rolling, back on 1 HP after 1d4 hours). Not a death: the encounter
   * ends, the engine rolls the hours and wakes them, and the DM narrates the aftermath.
   */
  | 'player_down_stable'
  /** The DM's `combat_transition: "end"` — the fiction moved on while combatants still stood. */
  | 'dm_ended_scene'
  /** A client asked for this encounter to end outright. */
  | 'ended_by_request'
  /** A client abandoned this encounter. */
  | 'abandoned'
  /**
   * The player yielded: the party surrendered on the player's own declaration (#262).
   * The fight ends on the player's terms — not a defeat, not a flight. Distinct from
   * `abandoned` so the end line can name the surrender instead of a breaking-off.
   */
  | 'player_surrendered'
  /**
   * Nobody came back. The session saw no player or DM event for `IDLE_ENCOUNTER_HOURS`, so the
   * hourly sweep (#2556) closed the fight rather than leaving it `active` forever.
   */
  | 'ended_idle';

/**
 * Participant type discriminator
 */
export type ParticipantType = 'character' | 'npc' | 'other';

/**
 * Combat encounter representing an active combat session
 */
export interface CombatEncounter {
  id: string;
  sessionId: string;
  startedAt: Date;
  endedAt: Date | null;
  currentRound: number;
  currentTurnOrder: number;
  status: string; // CombatStatus but stored as text in DB
  version: number;
  pendingIntent: PendingCombatIntent | null;
  location: string | null;
  difficulty: string | null;
  experienceAwarded: number | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Input for creating a new combat encounter
 */
export interface CreateCombatEncounterInput {
  sessionId: string;
  status?: CombatStatus;
}

/**
 * Combat participant in an encounter
 * Note: HP and conditions are tracked separately in combatParticipantStatus
 */
export interface CombatParticipant {
  position?: { x: number; y: number; sceneId: string };
  id: string;
  encounterId: string;
  characterId: string | null;
  characterClass?: string | null;
  characterLevel?: number | null;
  characterClassLevels?: unknown;
  npcId: string | null;
  name: string;
  initiative: number;
  initiativeModifier: number;
  turnOrder: number;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  participantType: string;
  creatureType?: string | null;
  /** NULL means unset. 10 is a legal unarmored AC, not a sentinel. */
  armorClass: number | null;
  maxHp: number;
  speed: number;
  resourcesRound: number;
  actionUsed: boolean;
  bonusActionUsed: boolean;
  reactionUsed: boolean;
  isDodging: boolean;
  isDisengaged: boolean;
  /** Encounter-only memory; the authored NPC disposition is never rewritten. */
  provoked?: boolean;
  /** Authored disposition copied onto the server combat view for NPC turn decisions. */
  disposition?: string;
  /** #374: the monster's XP, persisted at seating for exact 2014 awards (NULL for players/NPCs). */
  xpValue?: number | null;
  /** #374: which rung supplied the XP (SRD catalog id or bible key), for auditing. */
  monsterRef?: string | null;
}

/**
 * Input for creating a combat participant
 */
export interface CreateParticipantInput {
  encounterId: string;
  characterId?: string | null;
  npcId?: string | null;
  /**
   * SRD catalog id (e.g. `srd:bandit`) from a structured DM combat start. Input-only:
   * it resolves a stat block server-side and is never persisted or used as a database
   * key, so a hallucinated value degrades to generic NPC stats instead of corrupting data.
   */
  monsterId?: string | null;
  name: string;
  initiativeModifier: number;
  /** Input-only natural d20; only the explicit player entry path supplies this. */
  initiativeRoll?: number;
  hpCurrent?: number | null;
  hpMax?: number | null;
  /** Prose-entry context used once to ground an NPC identity/loadout; never persisted. */
  sceneDescription?: string | null;
  sceneEntityName?: string | null;
  source?: string | null;
}

/**
 * Initiative roll result
 */
export interface InitiativeRoll {
  participantId: string;
  roll: number;
  modifier: number;
  total: number;
}

/**
 * Turn order entry with participant details
 */
export interface TurnOrderEntry {
  participant: CombatParticipant;
  isCurrent: boolean;
  hasGone: boolean;
}

/**
 * Complete combat state with all participants
 */
export interface CombatState {
  encounter: CombatEncounter;
  participants: CombatParticipant[];
  turnOrder: TurnOrderEntry[];
  currentParticipant: CombatParticipant | null;
  /**
   * Tactical size per participant id, resolved from the SRD stat block at start time.
   * `combat_participants` stores no monster reference, so this is the only way the size
   * survives from stat-block resolution to tactical map generation.
   */
  participantSizes?: Record<string, EntitySize>;
}

/**
 * Input for rolling initiative
 */
export interface RollInitiativeInput {
  participantId: string;
  roll?: number; // Optional, will be auto-rolled if not provided
}

/**
 * Input for adding participants to combat
 */
export interface AddParticipantsInput {
  participants: CreateParticipantInput[];
  surpriseRound?: boolean;
}

/**
 * Combat condition effect
 */
export interface CombatCondition {
  name: string;
  duration?: number; // rounds, undefined = until removed
  description?: string;
}

/**
 * Result of advancing turn
 */
export interface AdvanceTurnResult {
  previousParticipant: CombatParticipant | null;
  currentParticipant: CombatParticipant;
  newRound: boolean;
  roundNumber: number;
  /** Engine facts from the turn that just ended, in order (e.g. a Rage that ended with it). */
  engineLines?: string[];
}

// ==========================================
// Attack & Damage Resolution Types
// Work Unit 1.4a
// ==========================================

/**
 * Damage Types (D&D 5E)
 */
export type DamageType =
  | 'acid'
  | 'bludgeoning'
  | 'cold'
  | 'fire'
  | 'force'
  | 'lightning'
  | 'necrotic'
  | 'piercing'
  | 'poison'
  | 'psychic'
  | 'radiant'
  | 'slashing'
  | 'thunder';

/**
 * Attack Types
 */
export type AttackType = 'melee' | 'ranged' | 'spell';

/**
 * Creature combat statistics
 */
export interface CreatureStats {
  id: string;
  characterId?: string;
  npcId?: string;
  armorClass: number;
  resistances: DamageType[];
  vulnerabilities: DamageType[];
  immunities: DamageType[];
  conditionImmunities: string[];
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Input for creating creature stats
 */
export interface CreateCreatureStatsInput {
  characterId?: string;
  npcId?: string;
  armorClass: number;
  resistances?: DamageType[];
  vulnerabilities?: DamageType[];
  immunities?: DamageType[];
  conditionImmunities?: string[];
}

/**
 * Weapon attack definition
 */
export interface WeaponAttack {
  id: string;
  characterId: string;
  name: string;
  attackBonus: number;
  damageDice: string;
  damageBonus: number;
  damageType: DamageType;
  properties: string[];
  description?: string;
  createdAt: Date;
}

/**
 * Input for creating a weapon attack
 */
export interface CreateWeaponAttackInput {
  characterId: string;
  name: string;
  attackBonus: number;
  damageDice: string;
  damageBonus: number;
  damageType: DamageType;
  properties?: string[];
  description?: string;
}

/**
 * Input for resolving an attack
 */
export interface AttackRollInput {
  knockout?: boolean;
  reckless?: boolean;
  expectedVersion: number;
  attackerId: string;
  targetId: string;
  weaponId?: string;
  attackType: AttackType;
  advantage?: boolean;
  disadvantage?: boolean;
  /**
   * The natural d20 the player rolled in the dice popup, already reduced to a single kept die
   * when the rules granted advantage or disadvantage. Absent means the engine rolls, which is
   * how every monster attack resolves and how a player attack resolves when the popup was
   * cancelled or abandoned.
   */
  providedD20?: number;
  /**
   * Both dice the popup rolled, `[kept, dropped]`, when advantage or disadvantage put two dice
   * on the table (#263 CB-028). Lets the log name both dice and the kept one; absent for a
   * hand-entered die, which has no dropped face.
   */
  providedD20Rolls?: [number, number];
  /**
   * An opportunity attack: a reaction provoked on somebody else's turn (#2580). It skips the
   * current-turn gate and claims the attacker's Reaction rather than their Action, which is the
   * only difference from an ordinary attack the rules make.
   */
  isReaction?: boolean;
  /**
   * #1362: the spell slot level a Paladin spends on Divine Smite if this melee attack hits.
   * The slot is spent only on a hit, after the hit is known; a miss spends nothing. Absent
   * means no Smite.
   */
  divineSmiteSlotLevel?: number;
  offerSmite?: { classLevels: unknown };
  confirmedSmiteHit?: ConfirmedSmiteHit;
  /**
   * #1639: the off-hand attack of Two-Weapon Fighting. It is a bonus action, not the Attack action, and
   * its damage takes no ability modifier unless that modifier is negative.
   */
  offHand?: boolean;
}

/**
 * What an attack would be, answered before it happens.
 *
 * Every number here is one the player is shown beside the die they are about to roll, so it is
 * deliberately the engine's own arithmetic rather than anything the client could approximate:
 * `attackBonus` is what will be added to the die, `targetAc` what it must beat after cover, and
 * `advantage`/`disadvantage` whether two dice are rolled at all.
 */
export interface AttackProposal {
  legal: boolean;
  refusal: string | null;
  weaponName: string;
  attackBonus: number;
  bless?: boolean;
  targetAc: number;
  baseAc: number;
  coverBonus: number;
  /** Cover level as the tactical engine grades it (0 = none), not a label. */
  cover: number | null;
  advantage: boolean;
  disadvantage: boolean;
  /** Short player-facing reasons behind each advantage source, so the popup can show why. */
  advantageSources: string[];
  /** Short player-facing reasons behind each disadvantage source, so the popup can show why. */
  disadvantageSources: string[];
}

/**
 * Result of an attack resolution
 */
export interface AttackResult {
  hit: boolean;
  /** #1637: Sneak Attack's rolled damage and its dice (e.g. "2d6"), when the rider applied. */
  sneakAttackDamage?: number;
  sneakAttackDice?: string;
  /** The kept natural d20 face used for this attack, when the result came from an attack roll. */
  d20?: number;
  /**
   * Both d20 faces when advantage or disadvantage rolled a second die: `[kept, dropped]`.
   * Present only when the engine rolled two dice, so the log can show both and name the kept
   * one (#263 CB-028). A player-supplied die arrives as a single kept face.
   */
  d20Rolls?: [number, number];
  /** Whether the attack was rolled with advantage / disadvantage (2014 5e). */
  advantage?: boolean;
  disadvantage?: boolean;
  /** The engine's attack modifier, kept beside the die so the total can be audited. */
  attackBonus?: number;
  /**
   * #728 (house rule): the pack bonus included in `attackBonus` when a mook attacked with
   * other standing mooks (+1 per extra mook, max +3). Present only when greater than 0.
   */
  mookGroupBonus?: number;
  targetAC: number;
  /** Seated armor class before cover. Present when the line should explain the bonus. */
  baseAc?: number;
  /** `targetAC - baseAc`. Half cover is 2, three-quarters is 5. */
  coverBonus?: number;
  /** Tactical cover grade. 1 half, 2 three-quarters. */
  cover?: number | null;
  totalAttackRoll: number;
  damage?: number;
  damageType?: DamageType;
  /** The damage dice as they fell, one entry for the weapon or spell and one for each rider (#2134). */
  damageRolls?: DamageRoll[];
  /** What was done to the whole hit when a rider added dice: "Whole hit limited to 7". */
  damageRollsNote?: string;
  damageBeforeResistances?: number;
  effectiveResistance: boolean;
  effectiveVulnerability: boolean;
  effectiveImmunity: boolean;
  finalDamage: number;
  targetNewHp?: number;
  targetIsConscious?: boolean;
  targetIsDead?: boolean;
  /** Death-save failures added because the target was struck at 0 HP (5e: one, two on a crit). */
  deathSaveFailuresAdded?: number;
  /** The target's death-save failure tally after those failures were added. */
  deathSavesFailures?: number;
  /** True when this blow's overflow past 0 HP reached the target's maximum: instant death. */
  instantDeath?: boolean;
  /** Damage left over after the target reached 0 HP on this hit, and the maximum it is judged against. */
  damageOverflow?: number;
  hpMaximum?: number;
  /** True when a melee blow within 5 ft on an unconscious target hit automatically as a critical. */
  autoCritOnDowned?: boolean;
  /** Why the hit is critical when the die is not a natural 20: the target's condition (#2640). */
  autoCritReason?: 'unconscious' | 'paralyzed';
  /** The feature that made a hit critical on a die below 20 (#2261). */
  criticalBy?: 'Champion';
  /** Authoritative condition tier after damage; numeric HP stays private to engine/UI state. */
  targetCondition?: 'unharmed' | 'wounded' | 'bloodied' | 'near death';
  isCritical: boolean;
  isNaturalOne: boolean;
  isNaturalTwenty: boolean;
  /**
   * True when the engine rolled the attack die rather than the player. Surfaced rather than
   * inferred so the log can say "(auto-rolled)": a player who walked away from the popup must
   * be able to see that the die was not theirs, and never suspect hidden dice.
   */
  autoRolled?: boolean;
  /**
   * #974: the round this attack resolved in, the `round_number` its damage row carries. The
   * client labels the engine line with it rather than with its own, possibly stale, round.
   */
  round?: number;
  /** Engine-only transcript facts produced during this resolution. */
  transcriptLines?: string[];
  /** What a class feature did on this hit or save, in one sentence each (#2261). */
  featureLine?: string;
  /** What Bane took off this attack roll (#2271). */
  baneDie?: number;
  /** The spell gives an effect and no damage (`shared/fight-effects.ts`). */
  spellEffect?: { applied: boolean };
  /**
   * #709: the concentration check this hit forced on a concentrating target
   * (2014: CON save, DC max(10, half damage)). Present only when the target
   * was concentrating when the damage landed.
   */
  concentration?: ConcentrationCheckResult;
  /** What the armed Metamagic option did to this cast, and its price (#2261). */
  metamagicLine?: string;
  /** Spell-resolution facts used to build the authoritative DM engine line. */
  spellName?: string;
  /** #2271: what a healing spell gave this creature. */
  healing?: HealingOutcome;
  saveAbility?: string;
  saveRoll?: number;
  /** The class features inside the save: "+3 Aura of Protection; advantage: Danger Sense" (#2261). */
  saveFeatures?: string;
  /** What a condition or Bane does to the save (#2271). */
  saveConditions?: string;
  saveDC?: number;
  saved?: boolean;
  autoHit?: boolean;
  /** Each beam at this target, in order, when there was more than one. This result holds the total. */
  strikes?: AttackResult[];
  /** Which strike this is: "beam 2 of 3", or "2 darts" when several creatures share them. */
  strikeLabel?: string;
  /** The strike's place in the cast, from 1. A result that holds several has none. */
  strikeIndex?: number;
  /** Beams that had no target left: "1 beam not used: no named target is left." */
  spellNote?: string;
}

/**
 * Input for spell attack resolution
 */
export interface SpellAttackInput {
  knockout?: boolean;
  expectedVersion: number;
  casterId: string;
  targetIds: string[];
  spellId?: string;
  spellName: string;
  slotLevel?: number | null;
  /** The player's kept natural d20 for attack-roll spells; absent means the engine rolls. */
  d20?: number;
  /** Both dice the popup rolled, `[kept, dropped]` (#263 CB-028). */
  d20Rolls?: [number, number];
  /** #1233: a known Metamagic option applied to this cast; the engine spends its points. */
  metamagic?: string;
  /** What the caster chose for the spell: the word of Command (#2271). */
  spellOption?: string;
  /** Where an area spell starts on the board. The board chose its targets (#2271). */
  areaOrigin?: { x: number; y: number };
  /** The foes among the targets of that area. Heightened Spell takes one of them. */
  areaFoeIds?: string[];
}

/**
 * Result of spell attack resolution
 */
export interface SpellAttackResult {
  results: AttackResult[];
}

/**
 * Input for hit check calculation
 */
export interface HitCheckInput {
  attackRoll: number;
  attackBonus: number;
  targetAC: number;
  advantage?: boolean;
  disadvantage?: boolean;
  /**
   * Bless's rolled 1d4 (#902), added to the total when the attacker is blessed. The d20
   * face alone still decides natural 1 / natural 20 — Bless never turns a natural 1 into
   * a hit or a 19 into a crit (2014).
   */
  blessDie?: number;
  /** Bane's rolled 1d4, taken off the total (#2271). The face alone still decides a 1 or a 20. */
  baneDie?: number;
  /** The lowest face that makes a hit critical: 20, or lower for a Champion's weapon (#2261). */
  criticalFrom?: number;
}

/**
 * Result of hit check
 */
export interface HitCheckResult {
  hit: boolean;
  totalAttackRoll: number;
  targetAC: number;
  isNaturalOne: boolean;
  isNaturalTwenty: boolean;
  isCritical: boolean;
}

/**
 * Input for damage calculation
 */
export interface DamageCalculationInput {
  damageDice: string;
  damageBonus: number;
  damageType: DamageType;
  isCritical?: boolean;
  resistances?: DamageType[];
  vulnerabilities?: DamageType[];
  immunities?: DamageType[];
  damageRoll?: number;
  /** Dice of the same size that a critical hit adds beside the doubled ones: Savage Attacks (#2327). */
  criticalExtraDice?: number;
  /**
   * Called once per weapon damage die, including the extra dice on a critical.
   * Great Weapon Fighting uses it to reroll a 1 or a 2. Absent, the face stands.
   */
  adjustDamageDie?: (face: number, sides: number) => number;
  /** Called once with every rolled die, in order. Empowered Spell rolls the lowest again (#2261). */
  adjustDamageDice?: (faces: number[], sides: number) => number[];
}

/**
 * Result of damage calculation
 */
export interface DamageCalculationResult {
  baseDamage: number;
  damageBeforeResistances: number;
  effectiveResistance: boolean;
  effectiveVulnerability: boolean;
  effectiveImmunity: boolean;
  finalDamage: number;
  damageType: DamageType;
  /** The dice as they fell; no faces for flat damage. Absent when no damage was rolled (#2134). */
  roll?: DamageRoll;
}

// ==========================================
// Conditions System Types
// Work Unit 1.3a
// ==========================================

/**
 * Duration type for conditions
 */
export type ConditionDurationType = 'rounds' | 'minutes' | 'hours' | 'until_save' | 'permanent';

/**
 * Saving throw abilities
 */
export type SaveAbility =
  | 'strength'
  | 'dexterity'
  | 'constitution'
  | 'intelligence'
  | 'wisdom'
  | 'charisma';

/**
 * Advantage type for rolls
 */
export type AdvantageType = 'advantage' | 'disadvantage' | 'normal';

/**
 * Mechanical effects that a condition can impose
 */
export interface MechanicalEffects {
  // Attack rolls
  attack_rolls?: AdvantageType;
  attacks_against?: AdvantageType;
  attacks_against_melee?: AdvantageType;
  attacks_against_ranged?: AdvantageType;
  attacks_against_within_5ft?: 'critical_on_hit';

  // Ability checks
  ability_checks?: AdvantageType;
  ability_checks_sight?: 'auto_fail';
  ability_checks_hearing?: 'auto_fail';

  // Saving throws
  saving_throws_str?: AdvantageType | 'auto_fail';
  saving_throws_dex?: AdvantageType | 'auto_fail';
  saving_throws_con?: AdvantageType | 'auto_fail';
  saving_throws_int?: AdvantageType | 'auto_fail';
  saving_throws_wis?: AdvantageType | 'auto_fail';
  saving_throws_cha?: AdvantageType | 'auto_fail';
  dexterity_saves?: AdvantageType;

  // Movement
  speed?: number;
  movement?: 'cannot_move_closer' | 'crawl_only' | number;
  speed_bonuses_negated?: boolean;

  // Actions and reactions
  actions?: 'none';
  reactions?: 'none';

  // Special properties
  speech?: boolean | 'faltering';
  awareness?: boolean;
  drops_held_items?: boolean;
  prone?: boolean;
  hiding?: 'heavily_obscured';

  // Damage and resistance
  resistance?: 'all_damage';
  immunity?: 'poison_disease';

  // Social
  cannot_attack_charmer?: boolean;
  social_checks_by_charmer?: AdvantageType;

  // Additional custom effects (allow for extensibility)
  [key: string]: string | number | boolean | undefined;
}

/**
 * A condition from the conditions library
 */
export interface ConditionLibraryEntry {
  id: string;
  name: string;
  description: string;
  mechanicalEffects: string; // JSON string
  iconName: string | null;
  createdAt: Date;
}

/**
 * A condition from the library with parsed mechanical effects
 */
export interface Condition extends Omit<ConditionLibraryEntry, 'mechanicalEffects'> {
  mechanicalEffects: MechanicalEffects;
}

/**
 * A condition applied to a specific participant
 */
export interface ParticipantCondition {
  id: string;
  participantId: string;
  conditionId: string;
  durationType: ConditionDurationType;
  durationValue: number | null;
  saveDc: number | null;
  saveAbility: SaveAbility | null;
  appliedAtRound: number;
  expiresAtRound: number | null;
  sourceDescription: string | null;
  isActive: boolean;
  createdAt: Date;
}

/**
 * A participant condition with full condition details
 */
export interface ParticipantConditionWithDetails extends ParticipantCondition {
  condition: Condition;
}

/**
 * Input for creating a new participant condition
 */
export interface NewParticipantCondition {
  participantId: string;
  conditionId: string;
  durationType: ConditionDurationType;
  durationValue?: number | null;
  saveDc?: number | null;
  saveAbility?: SaveAbility | null;
  appliedAtRound: number;
  expiresAtRound?: number | null;
  sourceDescription?: string | null;
  isActive?: boolean;
}

/**
 * Request to apply a condition to a participant
 */
export interface ApplyConditionRequest {
  participantId: string;
  conditionName: string;
  durationType: ConditionDurationType;
  durationValue?: number;
  saveDc?: number;
  saveAbility?: SaveAbility;
  source?: string;
}

/**
 * Response after applying a condition
 */
export interface ApplyConditionResponse {
  success: boolean;
  condition: ParticipantConditionWithDetails;
  warnings?: string[];
}

/**
 * Request to attempt a saving throw
 */
export interface AttemptSaveRequest {
  saveRoll: number;
}

/**
 * Response after attempting a saving throw
 */
export interface AttemptSaveResponse {
  success: boolean;
  saved: boolean;
  conditionRemoved: boolean;
  message: string;
}

/**
 * Response with active conditions for a participant
 */
export interface GetActiveConditionsResponse {
  participantId: string;
  conditions: ParticipantConditionWithDetails[];
}

/**
 * Response with aggregated mechanical effects for a participant
 */
export interface GetMechanicalEffectsResponse {
  participantId: string;
  aggregatedEffects: MechanicalEffects;
  activeConditions: ParticipantConditionWithDetails[];
}

/**
 * Request to advance condition durations
 */
export interface AdvanceConditionDurationsRequest {
  encounterId: string;
  currentRound: number;
}

/**
 * Response after advancing condition durations
 */
export interface AdvanceConditionDurationsResponse {
  expiredConditions: ParticipantConditionWithDetails[];
  savingThrowsNeeded: Array<{
    participant: CombatParticipant;
    condition: ParticipantConditionWithDetails;
  }>;
}

/**
 * Information about a condition conflict
 */
export interface ConditionConflict {
  existingCondition: ParticipantConditionWithDetails;
  newConditionName: string;
  conflictType: 'duplicate' | 'superseded' | 'incompatible';
  message: string;
}

/**
 * Response after checking for condition conflicts
 */
export interface CheckConditionConflictsResponse {
  hasConflicts: boolean;
  conflicts: ConditionConflict[];
  canApply: boolean;
}

/**
 * Aggregated mechanical effects from multiple conditions
 */
export type AggregatedMechanicalEffects = MechanicalEffects & {
  appliedConditions: string[]; // Names of conditions contributing to effects
};

/**
 * Result of parsing mechanical effects JSON
 */
export interface ParsedMechanicalEffects {
  effects: MechanicalEffects;
  errors: string[];
}

// ==========================================
// HP & Damage Tracking Types
// Work Unit 1.2a
// ==========================================

/**
 * Participant HP and status tracking
 */
export interface ParticipantStatus {
  id: string;
  participantId: string;
  currentHp: number;
  maxHp: number;
  tempHp: number;
  isConscious: boolean;
  deathSavesSuccesses: number;
  deathSavesFailures: number;
  updatedAt: Date;
}

/**
 * Damage log entry
 */
export interface DamageLogEntry {
  id: string;
  encounterId: string;
  participantId: string;
  damageAmount: number;
  damageType: string;
  sourceParticipantId: string | null;
  sourceDescription: string | null;
  roundNumber: number;
  createdAt: Date;
}

/**
 * Result of applying damage to a participant
 */
export interface DamageResult {
  participantId: string;
  originalDamage: number;
  modifiedDamage: number;
  tempHpLost: number;
  hpLost: number;
  newCurrentHp: number;
  newTempHp: number;
  isConscious: boolean;
  isDead: boolean;
  wasResisted: boolean;
  wasVulnerable: boolean;
  wasImmune: boolean;
  massiveDamage: boolean;
  /** Damage left over after the target reached 0 HP on this hit; 0 when it did not drop. */
  overflow?: number;
  /** True when this damage ended a live Rage (the Barbarian fell to 0 HP or unconscious). */
  rageEnded?: boolean;
  /** #1635: present when Relentless Endurance dropped the target to 1 HP instead of 0. */
  relentlessEnduranceLine?: string;
  /** #2261: what Dark One's Blessing gave the source, when this damage brought the target to 0. */
  darkOnesBlessingLine?: string;
  /** The target's hit point maximum when the hit landed (the number `overflow` is judged against). */
  hpMaximum?: number;
  deathSaveFailuresAdded: number;
  newDeathSavesFailures: number;
  /** The success tally after this hit: a fresh drop, or a stable creature hit, resets it. */
  newDeathSavesSuccesses?: number;
  /**
   * What the target actually took after the per-hit safety cap, before temp HP absorbed any
   * of it. Optional so pre-existing constructions of this shape stay valid; every result the
   * engine produces carries it.
   */
  damageDealt?: number;
  /**
   * Present only when the per-hit cap rewrote this hit. Its absence is the assertion that the
   * damage reported is the damage rolled. See `MAX_SINGLE_HIT_FRACTION_OF_MAX_HP`.
   */
  damageCap?: {
    reason: 'per_hit_fraction' | 'critical_overkill_from_full_hp';
    rawDamage: number;
    cappedTo: number;
    fraction?: number;
    maxHp?: number;
  };
}

/**
 * Result of healing a participant
 */
export interface HealingResult {
  participantId: string;
  healingAmount: number;
  healingApplied: number;
  overheal: number;
  newCurrentHp: number;
  wasRevived: boolean;
  isConscious: boolean;
}

/**
 * Result of a death save roll
 */
export interface DeathSaveResult {
  participantId: string;
  roll: number;
  isSuccess: boolean;
  isCritical: boolean;
  successes: number;
  failures: number;
  isStabilized: boolean;
  isDead: boolean;
  wasRevived: boolean;
  newCurrentHp: number;
  /** A Halfling's natural 1 that the engine rolled again (#2327). */
  lucky?: boolean;
}

/**
 * Options for applying damage
 */
export interface ApplyDamageOptions {
  knockout?: boolean;
  damageAmount: number;
  damageType?: DamageType;
  sourceParticipantId?: string;
  sourceDescription?: string;
  ignoreResistances?: boolean;
  ignoreImmunities?: boolean;
  isCriticalHit?: boolean;
  /**
   * Whether the target is a player character. Decides whether the per-hit damage cap applies:
   * the cap protects a player from losing a campaign to one roll, and monsters have no
   * equivalent stake. Supplied by `CombatHPService.applyDamage` from the participant row, not
   * by callers, so no call site can forget it.
   */
  targetIsPlayer?: boolean;
  /**
   * #728 (house rule): a mook has no HP track. Any damage it takes from a hit or a failed save
   * drops it to 0. Set from the participant row by CombatHPService.applyDamage.
   */
  targetIsMook?: boolean;
  /**
   * The target succeeded on a saving throw against this damage (#810). A mook that saves
   * does not drop even when the halved damage lands. Set by callers that resolve saves.
   */
  saveSucceeded?: boolean;
  /**
   * Skip the per-hit cap. For damage that is not an attack roll (a hazard, a trap, a DM-resolved
   * blow): the cap exists to keep one monster roll from ending a run, and applying a different
   * number than the one the source named would be a silent HP change (#2622).
   */
  uncapped?: boolean;
}

/**
 * Result of a stabilization attempt
 */
export interface StabilizationResult {
  participantId: string;
  success: boolean;
  dc: number;
  roll: number;
  modifier: number;
  total: number;
  isStabilized: boolean;
  message: string;
}
