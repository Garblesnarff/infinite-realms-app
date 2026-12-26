/**
 * Combat Attack Service (Orchestrator)
 *
 * Coordinates D&D 5E attack resolution by delegating to specialized modules:
 * - hit-check: Hit/miss determination and auto-crit detection
 * - damage-calculator: Damage calculation with criticals and dice rolling
 * - resistance-resolver: Resistance/vulnerability/immunity aggregation
 * - data-access: All database queries and ownership verification
 *
 * Public API is unchanged from the original monolithic service.
 *
 * @module server/services/combat/combat-attack-service
 */

/* eslint-disable max-lines */
/* eslint-disable @typescript-eslint/no-explicit-any */

import { logAttackResolution, participantSlug } from './attack-telemetry.js';
import { appliesBlessDie } from './bless-rider.js';
import { mookGroupAttackBonus } from './boss-moves.js';
import {
  coverBonusOf,
  resolveAttackRules,
  weaponAtDistance,
  type AttackRuleResolution,
  type WeaponRuleProfile,
  spellcastingAbilityOf,
} from './combat-rules.js';
import { rollSavingThrowDice, saveDiceWords } from './combat-saving-throw.js';
import {
  activeAlliesOf,
  claimSneakAttack,
  clearHiddenAttacker,
  clearSneakAttackSpent,
  markLightAttack,
  isHiddenAttacker,
  rogueLevelOf,
  classLevelOfCharacter,
  isRaging,
  hasActiveRage,
  markRageActive,
  isReckless,
  isRecklessOnCurrentTurn,
  hasAttackedThisTurn,
  markTurnAttack,
} from './combat-turn-flags.js';
import {
  claimTurnActionAndResolve,
  claimTurnBonusActionAndResolve,
  claimTurnReactionAndResolve,
} from './combat-turn-resources.js';
import { calculateDamage, resolveCriticalHit, rollDamageFaces } from './damage-calculator.js';
import {
  getParticipantWithStats,
  getParticipantsWithStatsBatch,
  getWeaponAttack,
  getCharacterWeapons,
  getCreatureStats,
  getCreatureStatsBatch,
  createWeaponAttack,
  getParticipantAbilityProfile,
  getActiveConditionNames,
  getEquippedWeaponProfile,
  monsterAttackSource,
} from './data-access.js';
import {
  divineSmiteDieCount,
  divineSmiteNotAppliedLine,
  divineSmiteRefusal,
  divineSmiteRefusalText,
} from './divine-smite-rider.js';
import {
  healingObstacle,
  healingRefusal,
  isOfType,
  missingHitPoints,
  lifeClericLevel,
  rollHealingSpell,
} from './healing-spell.js';
import { healthConditionForCombat } from './health-condition.js';
import { EXPEDITIOUS_RETREAT, isBlurred } from './held-self-spell.js';
import { appliesHexRider, hexRiderDice } from './hex-rider.js';
import { autoCritReason, checkHit, checkAutoCrit } from './hit-check.js';
import {
  distantReachFeet,
  empoweredReroll,
  metamagicLine,
  metamagicRefusal,
} from './metamagic-cast.js';
import {
  clearNextAttackMarks,
  readNextAttackMarks,
  type NextAttackMarks,
} from './next-attack-store.js';
import { markPlayerDamageProvocation } from './npc-provocation.js';
import { nonHostileDisposition } from './npc-turn-runner.js';
import { resolveParticipantArmorClass } from './participant-armor-class.js';
import { recklessAttackRefusal } from './reckless-attack-rules.js';
import {
  aggregateResistances,
  RAGE_RESISTANCES,
  withRageResistances,
} from './resistance-resolver.js';
import {
  metamagicOptionsLedger,
  sorceryPointsLedger,
  spendMetamagicPoints,
  spellSlotLedger,
} from './resource-ledger.js';
import { showTargetNumbersForSession } from './session-target-numbers.js';
import { SmiteChoiceRequired } from './smite-choice.js';
import {
  appliesSneakAttackRider,
  SNEAK_ATTACK_ALLY_REACH_FEET,
  sneakAttackDice,
  sneakAttackWeaponQualifies,
  splitResistedSneakTotal,
} from './sneak-attack-rider.js';
import {
  armorBonusOf,
  effectTargetsRefusal,
  isOutlined,
  isUnderMinusDie,
  saveConditionWords,
  saveUnderConditions,
  unaffectedBecause,
} from './spell-effect-rules.js';
import { readSpellEffects } from './spell-effect-store.js';
import { applySpellRider } from './spell-rider.js';
import {
  isDown,
  joinStrikes,
  plannedStrikeTargets,
  spellStrikeCount,
  strikeLabel,
  strikeShareLabel,
  strikeShares,
  strikeTargetsRefusal,
  unusedStrikesNote,
} from './spell-strikes.js';
import { spellTurnRefusal } from './spell-turn-rule.js';
import { markSpellThisTurn, readSpellsThisTurn } from './spell-turn-store.js';
import { loadActiveTacticalMap } from './tactical-map-store.js';
import { UNARMED_STRIKE } from './weapon-catalog.js';
import { abilityModifier } from '../../../../shared/ability-modifier';
import { POTENT_CANTRIP, hasPotentCantrip } from '../../../../shared/class-damage-features';
import { BLESSED_HEALER, blessedHealerHitPoints } from '../../../../shared/class-healing-features';
import { fightEffectSpell } from '../../../../shared/fight-effects.js';
import {
  greatWeaponFightingApplies,
  rerollGreatWeaponFace,
} from '../../../../shared/fighting-style';
import {
  rageDamageBonusAt,
  METAMAGIC_COSTS,
  METAMAGIC_OPTION_LABELS,
} from '../../../../shared/limited-feature-counts';
import { LUCKY_WORDS } from '../../../../shared/lucky';
import {
  isEngineMetamagic,
  isMetamagicOptionId,
  type EngineMetamagicId,
} from '../../../../shared/metamagic-options';
import { selfSpellNote } from '../../../../shared/player-combat-spells';
import { proficiencyBonus } from '../../../../shared/proficiency-bonus';
import { SAVAGE_ATTACKS } from '../../../../shared/racial-traits';
import { saveBonusOf } from '../../../../shared/save-bonus';
import { chooseSpellSlotLevel } from '../../../../shared/spell-slot-choice';
import { weaponCriticalFrom } from '../../../../shared/weapon-critical';
import {
  assessPlayerCombatSpell,
  isPlayerCombatBuffSpell,
  isPlayerCombatHealingSpell,
  isPlayerCombatUtilitySpell,
  isSelfCastSpell,
  resolveCatalogSpell,
} from '../../data/spellData.js';
import { hasNaturalOne, rollD20Pair, type D20Dice } from '../../lib/dice.js';
import { NotFoundError, InternalServerError, BusinessLogicError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { rollDie } from '../../lib/rng.js';
import { checkLineOfSight, getCover, getDistance } from '../../tactical/engine.js';
import { entitySlug } from '../../tactical/identity.js';
import { CombatHPService } from '../combat-hp-service.js';
import { CombatInitiativeService } from '../combat-initiative-service.js';
import { SpellSlotsService } from '../spell-slots-service.js';

import type { ConcentrationCheckResult } from './concentration-service.js';
import type { WeaponAttack, CreatureStats } from '../../../../db/schema/index';
import type { DamageRoll } from '../../../../shared/damage-parts';
import type { CommandWord, FightEffectSpell } from '../../../../shared/fight-effects.js';
import type { Spell } from '../../data/spellData.js';
import type { TacticalMap } from '../../tactical/types.js';
import type {
  AttackRollInput,
  AttackResult,
  HitCheckInput,
  HitCheckResult,
  DamageCalculationInput,
  DamageCalculationResult,
  AttackProposal,
  SpellAttackInput,
  SpellAttackResult,
  CreateWeaponAttackInput,
  DamageType,
  DamageResult,
} from '../../types/combat.js';
import type { UseSpellSlotResult } from '../../types/spell-slots.js';

/**
 * An attack result that also carries Hex's rider damage (#754). Kept local rather than added to
 * the shared AttackResult so this change does not overlap the open boss-moves PR touching
 * types/combat.ts; `hexDamage` is optional and the narration reads it from the result object.
 */
type HexAttackResult = AttackResult & {
  hexDamage?: number;
  divineSmiteDamage?: number;
  /** #1522: the hit split by damage type when Divine Smite added its radiant part. */
  damageParts?: Array<{ damageType: string; amount: number; source?: string; dice?: string }>;
};

/**
 * The dice behind a hit's damage, for the player's card (#2134). The HP layer can take less than the
 * dice said, or no less than 0. With one set of dice that note stands beside its sum. With riders it
 * is about the whole hit, so it stands apart from each of them.
 */
function damageRollFields(
  rolls: Array<DamageRoll | undefined>,
  total: number,
  applied = total,
): { damageRolls?: DamageRoll[]; damageRollsNote?: string } {
  const damageRolls = rolls.filter((roll): roll is DamageRoll => roll !== undefined);
  // Flat damage alone (an unarmed strike) is the total itself.
  if (!damageRolls.some((roll) => roll.faces.length > 0)) return {};
  if (damageRolls.length > 1) {
    const note =
      applied < total
        ? `Whole hit limited to ${applied}`
        : total < 0
          ? 'Whole hit counts as 0'
          : undefined;
    return { damageRolls, ...(note ? { damageRollsNote: note } : {}) };
  }
  if (applied >= total) return { damageRolls };
  const [roll] = damageRolls;
  return {
    damageRolls: [{ ...roll, changes: [...(roll.changes ?? []), `limited to ${applied}`] }],
  };
}

/**
 * Whether the caller supplied a real d20 face. Guards the whole player-rolled path against a
 * client that sends `0`, `NaN`, or a number off the die: those must fall back to the engine's
 * own roll, never be treated as "the player rolled a 0" and silently auto-miss the turn.
 */
function isProvidedD20(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 20;
}

/**
 * The popup's dropped d20, when the client sent a real pair for this roll. The schema already
 * bounds each face to 1-20; the pair is only this roll's when one face is the kept `d20` the
 * client also submitted. Anything else is ignored, and the line shows the single kept die.
 */
function providedDroppedD20(
  providedD20: number | undefined,
  d20Rolls: [number, number] | undefined,
): number | undefined {
  if (!isProvidedD20(providedD20) || !Array.isArray(d20Rolls) || d20Rolls.length !== 2) {
    return undefined;
  }
  const [first, second] = d20Rolls;
  if (!isProvidedD20(first) || !isProvidedD20(second)) return undefined;
  if (first === providedD20) return second;
  if (second === providedD20) return first;
  return undefined;
}

/**
 * The death-save failure fields the damage layer computed for a strike at 0 HP
 * (#2457). Spread onto the attack result only when a failure was actually added,
 * so the client can print the engine line and card for it.
 */
function deathSaveFailureFields(
  hpResult: DamageResult,
  targetParticipantType?: string,
): Pick<
  AttackResult,
  'deathSaveFailuresAdded' | 'deathSavesFailures' | 'instantDeath' | 'damageOverflow' | 'hpMaximum'
> {
  // Monsters die at 0 HP with no death saves (2014 5e): the failure tally, the overflow
  // numbers and the instant-death flag are a player-only concept, so a monster's kill line
  // is just "DEAD", not "FAILED 3 of 3 failures" (#314 CB-075). The flag used to leak for
  // monsters, and damageAtZeroHpPart printed the player-worded massive-damage sentence and
  // FAILED card for them (#570).
  if (targetParticipantType !== 'player') return {};
  return {
    // The numbers behind the verdict, so the engine line can state them (#2640).
    ...((hpResult.overflow ?? 0) > 0
      ? { damageOverflow: hpResult.overflow, hpMaximum: hpResult.hpMaximum }
      : {}),
    ...((hpResult.deathSaveFailuresAdded ?? 0) > 0
      ? {
          deathSaveFailuresAdded: hpResult.deathSaveFailuresAdded,
          deathSavesFailures: hpResult.newDeathSavesFailures,
        }
      : {}),
    // SRD 5.1 instant death: the overflow past 0 HP reached the target's maximum.
    ...(hpResult.massiveDamage ? { instantDeath: true } : {}),
  };
}

type SpellDamageProfile = { damageDice: string; damageBonus: number };

/** Parse the compact damage notation used by the server's spell table. */
function parseSpellDamageNotation(value: string): SpellDamageProfile | null {
  const match = /^(\d+)d(\d+)(?:\s*([+-])\s*(\d+))?$/i.exec(value.trim());
  if (!match) return null;
  const count = Number(match[1]);
  const sides = Number(match[2]);
  const modifier = Number(match[4] ?? 0) * (match[3] === '-' ? -1 : 1);
  return { damageDice: `${count}d${sides}`, damageBonus: modifier };
}

/** The rules of a later beam, without the sources that count for one attack roll only. */
function withoutSpentSources(
  rules: AttackRuleResolution,
  spent: ReadonlyArray<string | null>,
): AttackRuleResolution {
  const stays = (source: string): boolean => !spent.includes(source);
  const advantageSources = rules.advantageSources.filter(stays);
  const disadvantageSources = rules.disadvantageSources.filter(stays);
  const isHelped = advantageSources.length > 0;
  const isHindered = disadvantageSources.length > 0;
  return {
    ...rules,
    advantageSources,
    disadvantageSources,
    advantage: isHelped && !isHindered,
    disadvantage: isHindered && !isHelped,
  };
}

/** Magic Missile's darts at one target, as one damage roll. Each dart keeps its +1. */
function damageOfDarts(dart: SpellDamageProfile, darts: number): SpellDamageProfile {
  const [count, sides] = dart.damageDice.split('d').map(Number);
  return { damageDice: `${count * darts}d${sides}`, damageBonus: dart.damageBonus * darts };
}

/** The farthest distance between two of these creatures on the board, in feet. */
function spreadOf(map: TacticalMap, ids: readonly string[]): number {
  const seated = map.entities.filter((entity) => ids.includes(entity.id));
  return Math.max(0, ...seated.flatMap((from) => seated.map((to) => getDistance(from, to))));
}

/** One roll of a spell at one target. */
interface Strike {
  isFirst: boolean;
  isFirstAtTarget: boolean;
  darts: number;
}

const CREATURE_AREA_SPELL_ID = 'burning-hands';

const castsAsBonusAction = (spell: Spell, metamagic?: string | null): boolean =>
  spell.castingTime.toLowerCase().includes('bonus action') || metamagic === 'quickened';

/**
 * How far a spell reaches a target, in feet. A "Self" area spell reaches as far as its area —
 * Burning Hands' 15-foot cone — because the tactical engine already chose who is inside it. Read
 * as a bare number, "Self" was 0 feet, and every Burning Hands on a board was refused as out of
 * range before a save was rolled (#2304). "Touch" is the 5 feet a melee spell reaches.
 */
function spellReachFeet(spell: {
  range: string;
  attackType?: string;
  areaOfEffect?: { sizeFeet: number };
  attackRangeFeet?: number;
}): number {
  if (spell.attackRangeFeet) return spell.attackRangeFeet;
  const stated = spell.range.match(/\d+/)?.[0];
  if (/^self\b/i.test(spell.range.trim()) && spell.areaOfEffect)
    return Math.max(Number(stated ?? 0), spell.areaOfEffect.sizeFeet);
  if (stated) return Number(stated);
  if (/^touch\b/i.test(spell.range.trim()) || spell.attackType === 'melee') return 5;
  return 0;
}

/**
 * #709: start concentration after a spell cast resolved in combat (2014).
 *
 * The resolve closure handed to claimTurnActionAndResolve throws on every
 * failure mode -- claim/version errors, "produced no combat result", and
 * damage-application failures -- so a returned resolution always represents
 * a spell that was actually cast (a miss still casts; the slot is spent).
 * The resolution-shape check makes that contract explicit and guards against
 * a failure-shaped return, should one ever exist: concentration must never
 * start for a spell that was not cast. Only a PC caster concentrates -- an
 * NPC participant has no character row. Imported lazily so unit tests that
 * mock the DB-facing leaves never load db/client at import time.
 *
 * Returns true when concentration was started.
 */
export async function maybeStartConcentrationOnCast(
  resolution: unknown,
  spell: { id: string; name: string; concentration?: boolean | null },
  characterId: string | null | undefined,
  targets?: string | null | readonly string[],
): Promise<boolean> {
  if (!spell.concentration || !characterId) return false;
  if (!resolution || typeof resolution !== 'object') return false;
  const { startConcentration } = await import('./concentration-service.js');
  await startConcentration(characterId, { name: spell.name, id: spell.id }, targets ?? null);
  return true;
}

/**
 * #709: a combat attack that lands on a player character fires the 2014
 * concentration rule -- a concentrating target that took damage rolls a CON
 * save (DC max(10, half damage)); a failed save ends the spell. Only a PC
 * target concentrates (an NPC participant has no character row). Returns the
 * engine lines for the transcript plus the check result, so the resolution
 * surfaces what happened. Imported lazily so unit tests that mock the
 * DB-facing leaves never load db/client at import time.
 */
export async function checkTargetConcentrationAfterHit(input: {
  target: { characterId?: string | null; name?: string | null };
  /** The damage the HP layer actually took -- the figure the save DC is judged on. */
  damageDealt: number;
  targetIsConscious?: boolean;
  targetIsDead?: boolean;
  sessionId?: string | null;
  /** Test hook: pins the d20 for the concentration save. Production omits it. */
  rollD20Fn?: () => number;
}): Promise<{ lines: string[]; concentration?: ConcentrationCheckResult }> {
  const characterId = input.target.characterId;
  if (!characterId) return { lines: [] };
  const {
    checkConcentrationOnDamage,
    describeConcentrationBroken,
    describeConcentrationMaintained,
  } = await import('./concentration-service.js');
  const concentration = await checkConcentrationOnDamage(characterId, input.damageDealt, {
    rollD20Fn: input.rollD20Fn,
    incapacitated: input.targetIsDead === true || input.targetIsConscious === false,
  });
  if (!concentration.hadConcentration) return { lines: [] };
  const name = input.target.name ?? 'The character';
  const lines: string[] = [];
  if (concentration.dropped && concentration.droppedSpell) {
    lines.push(describeConcentrationBroken(name, concentration.droppedSpell));
  } else if (
    concentration.saveTriggered &&
    concentration.spellName &&
    concentration.total !== undefined &&
    concentration.dc !== undefined
  ) {
    lines.push(
      describeConcentrationMaintained(
        name,
        concentration.spellName,
        concentration.total,
        concentration.dc,
        !input.sessionId || (await showTargetNumbersForSession(input.sessionId)),
        concentration.auraBonus,
        concentration.blessDie,
      ),
    );
  }
  if (lines.length && input.sessionId) {
    const { recordDmTacticalFact } = await import('./tactical-action-service.js');
    for (const line of lines) await recordDmTacticalFact(input.sessionId, line);
  }
  return { lines, concentration };
}

export class CombatAttackService {
  constructor() {
    // No database client needed - using global db instance
  }

  /**
   * The defensive gate behind the intent gateway. It splits the same two failures the gateway
   * does: an actorId that names no participant in this encounter is an unknown reference (404),
   * not a caller acting early (422). Reporting both as a turn error is what sent three separate
   * investigations reading initiative code to diagnose a slug that was never resolved.
   */
  private async assertCurrentTurn(encounterId: string, actorId: string, userId: string) {
    const current = await CombatInitiativeService.getCurrentTurn(encounterId, userId);
    if (current && current.id === actorId) return;
    const actorData = await getParticipantWithStats(actorId, encounterId, userId);
    if (!actorData) throw new NotFoundError('Combat participant', actorId);
    // The current participant's slug is logged beside its id because the slug is the only form
    // the DM ever sees, so an id-only log cannot be matched against what the DM was told.
    const sessionId = actorData.participant.encounter?.sessionId as string | undefined;
    const map = sessionId ? await loadActiveTacticalMap(sessionId) : null;
    const currentEntity = map?.entities.find((entity) => entity.id === current?.id);
    const detail = {
      encounterId,
      actorId,
      currentParticipantId: current?.id ?? null,
      currentParticipantSlug: currentEntity ? entitySlug(currentEntity) : null,
    };
    logger.warn({ msg: 'COMBAT_ATTACK_OUT_OF_TURN', ...detail });
    throw new BusinessLogicError('Actor is not the current-turn participant', detail);
  }

  private abilityModifier(score = 10): number {
    return abilityModifier(score);
  }

  private spellcastingAbility(className?: string | null): string {
    return spellcastingAbilityOf(className);
  }

  private damageDiceForLevel(
    damageByLevel: Record<string, string> | undefined,
    spellLevel: number,
    requestedLevel: number | undefined,
    casterLevel: number,
  ): string | undefined {
    if (!damageByLevel) return undefined;
    const keys = Object.keys(damageByLevel)
      .map(Number)
      .sort((a, b) => a - b);
    const effectiveLevel =
      spellLevel === 0
        ? Math.max(...keys.filter((level) => level <= casterLevel), keys[0] || 1)
        : Math.max(spellLevel, requestedLevel || spellLevel);
    const selected = [...keys].reverse().find((level) => level <= effectiveLevel) ?? keys[0];
    return selected === undefined ? undefined : damageByLevel[String(selected)];
  }

  /**
   * Check if an attack hits the target
   * Delegates to hit-check module.
   */
  checkHit(input: HitCheckInput): HitCheckResult {
    return checkHit(input);
  }

  /**
   * Calculate damage with resistance/vulnerability/immunity
   * Delegates to damage-calculator module.
   */
  calculateDamage(input: DamageCalculationInput): DamageCalculationResult {
    return calculateDamage(input);
  }

  /**
   * Resolve a critical hit
   * Delegates to damage-calculator module.
   */
  resolveCriticalHit(damageDice: string, damageBonus: number, damageRoll?: number): number {
    return resolveCriticalHit(damageDice, damageBonus, damageRoll);
  }

  /**
   * The extra 1d6 necrotic Hex deals to its cursed target on a hit (#754), or 0 when the
   * attacker is not concentrating on Hex or this is not the Hexed participant.
   *
   * The rider is rolled with the same damage calculator as every other term, so necrotic
   * resistance and immunity apply to it on its own rather than to the weapon's damage type.
   * `getConcentration` is imported lazily so the unit tests that mock the database leaves
   * never load db/client at import time.
   */
  private async hexRiderDamage(
    attackerCharacterId: string | null | undefined,
    targetParticipantId: string | null | undefined,
    defenses: ReturnType<typeof aggregateResistances>,
    isCritical = false,
  ): Promise<{ damage: number; roll?: DamageRoll } | null> {
    if (!attackerCharacterId || !targetParticipantId) return null;
    const { getConcentration } = await import('./concentration-service.js');
    const concentration = await getConcentration(attackerCharacterId);
    if (!appliesHexRider(concentration, targetParticipantId)) return null;
    const { finalDamage, roll } = calculateDamage({
      // A critical hit doubles every damage die of the hit, Hex's included (2014 crit rule).
      damageDice: hexRiderDice(isCritical),
      damageBonus: 0,
      damageType: 'necrotic',
      isCritical: false,
      resistances: defenses.resistances,
      vulnerabilities: defenses.vulnerabilities,
      immunities: defenses.immunities,
    });
    return { damage: finalDamage, ...(roll ? { roll: { ...roll, source: 'Hex' } } : {}) };
  }

  /**
   * Sneak Attack on a hit (#1637, 2014 SRD 5.1). Returns the rider's part of the hit, or null when it
   * does not apply: a Rogue's finesse or ranged weapon, with advantage from an engine source or a
   * non-incapacitated ally within 5 ft of the target (the ally clause needs a tactical map). It never
   * applies with any disadvantage source, and it is once per turn. The turn is claimed in one guarded
   * UPDATE before any damage; a claim error means no rider, and the attack goes on.
   */
  private async sneakAttackRiderDamage(input: {
    encounterId: string;
    attackerId: string;
    targetId: string;
    characterId: string | null | undefined;
    weapon: WeaponRuleProfile;
    rules: {
      advantage: boolean;
      advantageSources: string[];
      disadvantageSources: string[];
    };
    tacticalMap: Awaited<ReturnType<typeof loadActiveTacticalMap>>;
    defenses: ReturnType<typeof aggregateResistances>;
    isCritical: boolean;
    weaponCalc: { damageBeforeResistances: number; roll?: DamageRoll };
  }): Promise<{ damage: number; dice: string; roll?: DamageRoll } | null> {
    if (!input.characterId || !sneakAttackWeaponQualifies(input.weapon)) return null;
    const dice = sneakAttackDice(await rogueLevelOf(input.characterId), input.isCritical);
    if (!dice) return null;

    let allyWithinReachOfTarget = false;
    const map = input.tacticalMap;
    const target = map?.entities.find((entity) => entity.id === input.targetId);
    if (map && target) {
      for (const ally of await activeAlliesOf(
        input.encounterId,
        input.attackerId,
        input.targetId,
      )) {
        const entity = map.entities.find((candidate) => candidate.id === ally.id);
        if (entity && getDistance(entity, target) <= SNEAK_ATTACK_ALLY_REACH_FEET) {
          allyWithinReachOfTarget = true;
          break;
        }
      }
    }
    const applies = appliesSneakAttackRider({
      advantage: input.rules.advantage,
      disadvantage: input.rules.disadvantageSources.length > 0,
      advantageSources: input.rules.advantageSources,
      allyWithinReachOfTarget,
      alreadyUsedThisTurn: false,
    });
    if (!applies) return null;

    try {
      const claimed = await claimSneakAttack(input.encounterId, input.attackerId);
      if (!claimed) return null;
    } catch (error) {
      logger.warn({
        msg: 'COMBAT_SNEAK_ATTACK_CLAIM_FAILED',
        encounterId: input.encounterId,
        participantId: input.attackerId,
        error,
      });
      return null;
    }

    // Weapon and rider share the weapon's damage type, so resistance applies once to the total. The
    // weapon's own part was resisted alone in damageCalc; the rider's part is what the total adds.
    const faces = rollDamageFaces(dice, false);
    const weaponRaw = input.weaponCalc.damageBeforeResistances;
    const riderRaw = faces.reduce((total, face) => total + face, 0);
    const split = splitResistedSneakTotal({
      weaponRaw,
      riderRaw,
      damageType: input.weapon.damageType,
      resistances: input.defenses.resistances,
      vulnerabilities: input.defenses.vulnerabilities,
      immunities: input.defenses.immunities,
    });
    // The card shows the halving where it happened: one time, on the sum of the two.
    const change = input.weaponCalc.roll?.changes?.[0];
    const changes = change && [
      `together ${weaponRaw + riderRaw}`,
      `${change} to ${split.weapon + split.rider}`,
    ];
    return {
      damage: split.rider,
      dice,
      // An immune target takes none of it, so there is no sum to show.
      ...(input.weaponCalc.roll
        ? {
            roll: { source: 'Sneak Attack', dice, faces, modifier: 0, ...(changes && { changes }) },
          }
        : {}),
    };
  }

  /**
   * Divine Smite on a hit (#1362, 2014 PHB p.85): spend the declared slot, then roll the Smite
   * dice (see divine-smite-rider.ts) radiant, resisted on its own the way the Hex rider's
   * necrotic damage is. The slot was checked up front, so a spend that still fails here is a
   * race with another spend: the attack is not refused. It lands its weapon damage and reports
   * `applied: false`, and the caller says so in the transcript.
   */
  private async divineSmiteOnHit(input: {
    characterId: string;
    sessionId?: string;
    userId: string;
    slotLevel: number;
    isCritical: boolean;
    creatureType?: string | null;
    defenses: ReturnType<typeof aggregateResistances>;
  }): Promise<
    | {
        applied: true;
        spent: UseSpellSlotResult;
        damage: number;
        diceCount: number;
        roll?: DamageRoll;
      }
    | { applied: false; slotLevel: number }
  > {
    let spent: UseSpellSlotResult;
    try {
      // eslint-disable-next-line react-hooks/rules-of-hooks -- server-side service method, not a React hook
      spent = await SpellSlotsService.useSpellSlot(
        {
          characterId: input.characterId,
          spellName: 'Divine Smite',
          spellLevel: 1,
          slotLevelUsed: input.slotLevel,
          sessionId: input.sessionId,
        },
        input.userId,
      );
    } catch (error) {
      // Only the "no slot left" race is a Smite that cannot apply. Any other failure is real and
      // throws, so the attack's claim is released by the caller instead of hiding the error.
      if (error instanceof BusinessLogicError && error.message.startsWith('No available level')) {
        logger.warn({
          msg: 'DIVINE_SMITE_NOT_APPLIED',
          characterId: input.characterId,
          slotLevel: input.slotLevel,
          error,
        });
        return { applied: false, slotLevel: input.slotLevel };
      }
      throw error;
    }
    const diceCount = divineSmiteDieCount(input.slotLevel, input.creatureType, input.isCritical);
    const { finalDamage: damage, roll } = calculateDamage({
      damageDice: `${diceCount}d8`,
      damageBonus: 0,
      damageType: 'radiant',
      isCritical: false,
      resistances: input.defenses.resistances,
      vulnerabilities: input.defenses.vulnerabilities,
      immunities: input.defenses.immunities,
    });
    return {
      applied: true,
      spent,
      damage,
      diceCount,
      ...(roll ? { roll: { ...roll, source: 'Divine Smite' } } : {}),
    };
  }

  /**
   * The 1d4 Bless adds to a roll this participant is about to make (#902), or 0 when no live
   * Bless covers them. Two rows can bless one participant: their own concentration (Bless
   * cast on themself, or stored with no single target) and another caster's Bless naming
   * them as its target. The die is rolled fresh for every roll — 2014 adds 1d4 per roll,
   * not per turn — and never stacks: the same spell's effects don't combine, so the first
   * matching row decides and one die is all a roll ever gets. Concentration rows are read
   * live, so the die stops the moment the caster's concentration drops. The concentration
   * service is imported lazily, the way hexRiderDamage does it, so unit tests that mock
   * the database leaves never load db/client at import time.
   */
  private async hasBlessFor(
    participant: { id: string; characterId?: string | null } | null | undefined,
  ): Promise<boolean> {
    if (!participant) return false;
    const { getConcentration, getConcentrationTargetingParticipant } =
      await import('./concentration-service.js');
    if (participant.characterId) {
      const own = await getConcentration(participant.characterId);
      if (appliesBlessDie(own, participant)) return true;
    }
    const targeting = await getConcentrationTargetingParticipant(participant.id);
    return appliesBlessDie(targeting, participant);
  }

  private async blessDieFor(
    participant: { id: string; characterId?: string | null } | null | undefined,
  ): Promise<number> {
    return (await this.hasBlessFor(participant)) ? rollDie(4) : 0;
  }

  /**
   * Everything an attack needs to know before anything is claimed, rolled, or written.
   *
   * Split out of `resolveAttack` so `proposeAttack` can answer "what would this attack be?"
   * from exactly the same reads and the same `resolveAttackRules` call that will later resolve
   * it. Two code paths computing the attack bonus independently is how a popup ends up
   * promising `1d20+7` against a resolution that applies `+5`, and the player is shown a number
   * the engine never used. There is one computation, and both phases call it.
   *
   * Everything here is a read. Nothing claims the turn action or touches hit points.
   */
  private async prepareAttack(encounterId: string, input: AttackRollInput, userId: string) {
    const { attackerId, targetId, weaponId, advantage = false, disadvantage = false } = input;

    // An opportunity attack belongs to the reaction, not the turn (#2580): the creature making
    // it is not the current-turn participant and must not have to be.
    if (!input.isReaction) await this.assertCurrentTurn(encounterId, attackerId, userId);

    // ⚡ Bolt: Batch fetch both attacker and target with their stats in a single query.
    // This reduces database round-trips from 3 down to 2 (1 for participants, 1 for weapon).
    // Authorization is handled atomically within getParticipantsWithStatsBatch.
    const participantDataMap = await getParticipantsWithStatsBatch(
      [attackerId, targetId],
      encounterId,
      userId,
    );
    const targetData = participantDataMap.get(targetId);
    const attackerData = participantDataMap.get(attackerId);

    if (!targetData) throw new NotFoundError('Target participant', targetId);
    if (!attackerData) throw new NotFoundError('Attacker participant', attackerId);

    const attackerCharacterId = attackerData.participant.characterId ?? null;
    const [
      weapon,
      attackerProfile,
      attackerConditions,
      targetConditions,
      tacticalMap,
      attackerHidden,
      attackerRaging,
      targetRaging,
      attackerReckless,
      targetReckless,
      championLevel,
      nextAttack,
      targetBlurred,
      { effects: spellEffects },
    ] = await Promise.all([
      getEquippedWeaponProfile(attackerData.participant, weaponId),
      getParticipantAbilityProfile(attackerData.participant),
      getActiveConditionNames(attackerId),
      getActiveConditionNames(targetId),
      loadActiveTacticalMap(attackerData.participant.encounter.sessionId),
      isHiddenAttacker(encounterId, attackerId),
      // Rage belongs to a character, so a participant with no character skips the two reads.
      attackerCharacterId ? isRaging(encounterId, attackerId) : false,
      targetData.participant.characterId ? isRaging(encounterId, targetId) : false,
      attackerCharacterId ? isRecklessOnCurrentTurn(encounterId, attackerId) : false,
      targetData.participant.characterId ? isReckless(encounterId, targetId) : false,
      // Lazy, like the concentration service: unit tests that mock the database never load it.
      attackerCharacterId
        ? import('../character/subclass-level.js').then(({ subclassLevelOf }) =>
            subclassLevelOf(attackerCharacterId, 'Fighter', 'Champion'),
          )
        : 0,
      readNextAttackMarks(encounterId, attackerId, targetId),
      isBlurred(targetData.participant),
      readSpellEffects(encounterId),
    ]);
    // #1638: Rage's damage follows the attacker's Barbarian level (+2, +3 at 9, +4 at 16; #1654).
    const ragingDamageBonus =
      attackerRaging && attackerCharacterId
        ? rageDamageBonusAt(await classLevelOfCharacter(attackerCharacterId, 'Barbarian'))
        : 0;
    const { participant: targetParticipant, stats: targetStats } = targetData;
    const baseTargetAc =
      resolveParticipantArmorClass(targetParticipant.armorClass, {
        participantId: targetParticipant.id,
        encounterId,
      }) + armorBonusOf(spellEffects, targetId);
    const from = tacticalMap?.entities.find((entity) => entity.id === attackerId);
    const to = tacticalMap?.entities.find((entity) => entity.id === targetId);
    const geometry =
      tacticalMap && from && to
        ? {
            distanceFeet: getDistance(from, to),
            hasLineOfSight: checkLineOfSight(tacticalMap, attackerId, targetId),
            cover: getCover(tacticalMap, attackerId, targetId),
          }
        : undefined;
    const weaponInUse = weaponAtDistance(weapon, geometry?.distanceFeet);
    const attackTypeInUse = weaponInUse !== weapon ? 'melee' : input.attackType;
    const baseRules = resolveAttackRules({
      strength: attackerProfile.scores.str ?? 10,
      dexterity: attackerProfile.scores.dex ?? 10,
      level: attackerProfile.level,
      baseTargetAc,
      weapon,
      geometry,
      requestedAdvantage: advantage,
      requestedDisadvantage: disadvantage,
      targetDodging: targetParticipant.isDodging,
      targetBlurred,
      targetOutlined: isOutlined(spellEffects, targetId),
      nextAttack,
      attackerHidden,
      attackerReckless: attackerReckless || input.reckless === true,
      targetReckless,
      attackerConditions,
      targetConditions,
      fightingStyles: attackerProfile.fightingStyles,
      ragingDamageBonus,
      offHand: input.offHand === true,
    });
    if (input.reckless) {
      const barbarianLevel = attackerCharacterId
        ? await classLevelOfCharacter(attackerCharacterId, 'Barbarian')
        : 0;
      const refusal = recklessAttackRefusal({
        barbarianLevel,
        firstAttack: !input.isReaction && !(await hasAttackedThisTurn(encounterId, attackerId)),
        meleeWeapon:
          weaponInUse.meleeWeapon === true && !weaponInUse.ranged && attackTypeInUse === 'melee',
        strengthAttack: baseRules.ability === 'strength',
      });
      if (refusal) throw new BusinessLogicError(refusal, { reason: 'reckless_attack_refused' });
    }
    // The current attack pairs with standing pack-mates that already attacked this target
    // this round. The shared preparation path gives the proposal and resolution the same bonus.
    const attackRound: number = targetParticipant.encounter?.currentRound || 1;
    const mookGroupBonus =
      attackerData.participant.isMook === true
        ? mookGroupAttackBonus(
            1 +
              (await (
                await import('./combat-turn-flags.js')
              ).countMookPackMates(encounterId, attackerId, targetId, attackRound)),
          )
        : 0;
    const rules =
      mookGroupBonus > 0
        ? { ...baseRules, attackBonus: baseRules.attackBonus + mookGroupBonus }
        : baseRules;

    return {
      attackerData,
      attackerClassName: attackerProfile.className ?? null,
      attackerLevel: attackerProfile.level,
      targetParticipant,
      targetStats,
      weapon,
      geometry,
      baseTargetAc,
      targetConditions,
      tacticalMap,
      rules,
      nextAttack,
      mookGroupBonus,
      attackRound,
      fightingStyles: attackerProfile.fightingStyles,
      targetRaging,
      attackerRaging,
      criticalFrom: weaponCriticalFrom(championLevel),
      attackerUnderBane: isUnderMinusDie(spellEffects, attackerId),
    };
  }

  /**
   * What this attack would be, without being it.
   *
   * The player rolls their own attack die (owner decision, 2026-08-10), and a die is only
   * meaningful beside the numbers it will be judged against — the bonus added to it, the AC it
   * must beat, and whether the rules grant advantage. Those are all engine facts: cover, the
   * target's dodge, conditions on either side. So the popup cannot compute them, and asking the
   * player for a naked d20 while the server does the arithmetic out of sight would make the
   * engine less visible, not more.
   *
   * Strictly non-mutating: no turn claim, no roll, no damage. A proposal that is never
   * committed leaves the encounter exactly as it found it, which is what makes it safe to
   * discard when the player closes the popup.
   */
  async proposeAttack(
    encounterId: string,
    input: AttackRollInput,
    userId: string,
  ): Promise<AttackProposal> {
    const { weapon, rules, geometry, baseTargetAc, attackerData } = await this.prepareAttack(
      encounterId,
      input,
      userId,
    );
    return {
      ...((await this.hasBlessFor(attackerData.participant)) ? { bless: true } : {}),
      legal: rules.legal,
      refusal: rules.refusal ?? null,
      weaponName: weapon.name || 'attack',
      attackBonus: rules.attackBonus,
      // The roll is compared to seated AC plus cover. The tracker still shows baseAc.
      targetAc: rules.targetAc,
      baseAc: baseTargetAc,
      coverBonus: rules.targetAc - baseTargetAc,
      cover: geometry?.cover ?? null,
      advantage: rules.advantage,
      disadvantage: rules.disadvantage,
      advantageSources: rules.advantageSources,
      disadvantageSources: rules.disadvantageSources,
    };
  }

  private async rollWeaponAttack(
    { providedD20, providedD20Rolls, confirmedSmiteHit }: AttackRollInput,
    {
      rules,
      attackerData,
      criticalFrom,
      attackerUnderBane,
    }: Pick<
      Awaited<ReturnType<CombatAttackService['prepareAttack']>>,
      'rules' | 'attackerData' | 'criticalFrom' | 'attackerUnderBane'
    >,
  ) {
    // The player's own die when they rolled one, and only then. `rollD20Pair` already applied
    // advantage when it rolled; a provided die was rolled in the popup, which was told the
    // advantage state by `proposeAttack` and submits the die it kept. Rolling a second die
    // here would apply advantage twice.
    const autoRolled = confirmedSmiteHit?.autoRolled ?? !isProvidedD20(providedD20);
    const pair: D20Dice = confirmedSmiteHit
      ? { kept: confirmedSmiteHit.attackRoll, other: confirmedSmiteHit.bothDice?.[1] }
      : autoRolled
        ? await this.rollHeroD20(attackerData.participant, rules.advantage, rules.disadvantage)
        : { kept: providedD20 as number, other: providedDroppedD20(providedD20, providedD20Rolls) };
    const attackRoll = pair.kept;
    // Both dice when two were rolled, so the log can show them and name the kept one
    // (#263 CB-028). A player-supplied die without its pair is a single kept face: the
    // popup already showed both dice to the roller.
    const bothDice =
      pair.other === undefined ? undefined : ([pair.kept, pair.other] as [number, number]);

    // #902: a blessed attacker adds Bless's 1d4 to the roll while concentration holds.
    const blessDie =
      confirmedSmiteHit?.blessDie ?? (await this.blessDieFor(attackerData.participant));
    const baneDie = attackerUnderBane ? rollDie(4) : 0;

    // Check if the attack hits: a natural 1 always misses, a natural 20 always hits.
    const hitCheck = checkHit({
      attackRoll,
      attackBonus: rules.attackBonus,
      targetAC: rules.targetAc,
      advantage: rules.advantage,
      disadvantage: rules.disadvantage,
      blessDie,
      baneDie,
      criticalFrom,
    });

    return { attackRoll, autoRolled, bothDice, blessDie, baneDie, hitCheck, again: pair.again };
  }

  /** The engine's d20 for an attack. A Halfling's natural 1 is rolled again once (#2327). */
  private async rollHeroD20(
    attacker: { characterId?: string | null },
    advantage = false,
    disadvantage = false,
  ): Promise<D20Dice> {
    const dice = rollD20Pair(advantage, disadvantage);
    if (!attacker.characterId || !hasNaturalOne(dice)) return dice;
    // Lazy, as in prepareAttack: unit tests that mock the database never load it.
    const { withHeroLuck } = await import('./hero-race.js');
    return withHeroLuck(attacker.characterId, dice, advantage);
  }

  /**
   * Resolve a complete attack
   */
  async resolveAttack(
    encounterId: string,
    input: AttackRollInput,
    userId: string,
  ): Promise<AttackResult> {
    const { attackerId, expectedVersion, targetId, isReaction } = input;

    const {
      attackerData,
      attackerClassName,
      attackerLevel,
      targetParticipant,
      targetStats,
      weapon,
      geometry,
      baseTargetAc,
      targetConditions,
      tacticalMap,
      rules,
      nextAttack,
      mookGroupBonus,
      attackRound,
      fightingStyles,
      targetRaging,
      attackerRaging,
      criticalFrom,
      attackerUnderBane,
    } = await this.prepareAttack(encounterId, input, userId);

    const weaponInUse = weaponAtDistance(weapon, geometry?.distanceFeet);
    const attackTypeInUse = weaponInUse !== weapon ? 'melee' : input.attackType;
    const confirmed = input.confirmedSmiteHit;
    if (
      confirmed &&
      (confirmed.weaponId !== weaponInUse.id ||
        confirmed.attackBonus !== rules.attackBonus ||
        confirmed.targetAC !== rules.targetAc ||
        attackTypeInUse !== 'melee' ||
        weaponInUse.ranged)
    ) {
      throw new BusinessLogicError('The attack changed. Roll the attack again.', {
        reason: 'stale_smite_choice',
      });
    }
    const isMeleeWeaponAttack = attackTypeInUse === 'melee' && !weaponInUse.ranged;

    if (!rules.legal) {
      if (rules.refusal === 'out_of_range') {
        // #1651: say who is too far, how far it is, and the reach, in the same words the spell path uses.
        const reach = weapon.longRange ?? weapon.normalRange;
        const targetName = targetParticipant.name ?? 'the target';
        const feet = geometry?.distanceFeet ?? reach;
        throw new BusinessLogicError(
          `Attack refused: ${targetName} is ${feet} feet away, out of your ${reach}-foot reach — move closer and attack again`,
          { refusal: rules.refusal, reason: rules.refusal, reachFeet: reach, distanceFeet: feet },
        );
      }
      throw new BusinessLogicError(`Attack refused: ${rules.refusal}`, { refusal: rules.refusal });
    }

    // #1362: a Smite that cannot apply is refused here, before the claim and before any d20 is
    // rolled. Only the spend waits for a hit, so a refused attack costs the actor nothing.
    if (input.divineSmiteSlotLevel !== undefined) {
      const slotLevel = input.divineSmiteSlotLevel;
      const attackerIsPaladin = !!attackerClassName?.toLowerCase().includes('paladin');
      // The slot row is read only once the Paladin and melee checks pass, so a refused attack
      // writes no row. It is the row the spend reads, derived from class progression when
      // missing (#2459), so the check and useSpellSlot never disagree on where a slot lives.
      let slotsRemaining = 0;
      if (attackerIsPaladin && isMeleeWeaponAttack && attackerData.participant.characterId) {
        try {
          const row = await SpellSlotsService.ensureSpellSlotRow(
            attackerData.participant.characterId,
            userId,
            slotLevel,
          );
          slotsRemaining = row.totalSlots - row.usedSlots;
        } catch (error) {
          if (!(error instanceof BusinessLogicError)) throw error;
        }
      }
      const refusal = divineSmiteRefusal({
        attackerIsPaladin,
        isMeleeWeaponAttack,
        slotLevel,
        slotsRemaining,
      });
      if (refusal) {
        throw new BusinessLogicError(
          `Divine Smite refused: ${divineSmiteRefusalText(refusal, slotLevel)}`,
          { reason: refusal, slotLevel },
        );
      }
    }

    // Version and action claims happen only after all legal-action checks pass.
    // Wrapped so that anything throwing below -- damage application above all --
    // releases the claim instead of stranding the actor mid-turn.
    //
    // A reaction claims the Reaction instead (#2580) and takes no version: it happens on the
    // fleer's turn, so claiming a turn action for the attacker would spend a second creature's
    // Action for a blow provoked by the first one.
    const resolveAttackRoll = async () => {
      const trackBarbarianAttack =
        !isReaction &&
        !!attackerData.participant.characterId &&
        (await classLevelOfCharacter(attackerData.participant.characterId, 'Barbarian')) > 0;
      if (
        trackBarbarianAttack &&
        input.reckless &&
        (await hasAttackedThisTurn(encounterId, attackerId))
      ) {
        throw new BusinessLogicError(
          'Reckless Attack must be declared on your first attack of the turn.',
          { reason: 'reckless_attack_refused' },
        );
      }
      // Like the light-attack mark, record the decision only once the attack resolves.
      const markResolvedBarbarianAttack = async (): Promise<void> => {
        if (trackBarbarianAttack)
          await markTurnAttack(encounterId, attackerId, input.reckless === true);
      };

      // #1637: the attack spends a Hide's advantage, hit or miss, once it is actually resolving.
      if (rules.advantageSources.includes('hidden')) {
        await clearHiddenAttacker(encounterId, attackerId);
      }
      // #2271: the attack is the one that Guiding Bolt or Vicious Mockery waited for.
      if (nextAttack.advantage || nextAttack.disadvantage) {
        await clearNextAttackMarks(encounterId, attackerId, targetId);
      }
      // #1654: a raging Barbarian who attacks a hostile creature keeps Rage through the next turn start.
      if (attackerRaging && targetParticipant.participantType !== 'player') {
        await markRageActive(encounterId, attackerId);
      }
      // #1639: an Attack action with a light melee weapon marks this turn for an off-hand attack. The
      // mark is written only once the attack has resolved (a hit after its damage, or a miss), so a
      // damage failure that releases the claim leaves no mark. A reaction and an off-hand swing are not
      // the Attack action.
      const markLightAttackAction = async (): Promise<void> => {
        if (!isReaction && !input.offHand && weapon.light === true && weapon.meleeWeapon === true) {
          await markLightAttack(encounterId, attackerId, weapon.id);
        }
      };
      const { attackRoll, autoRolled, bothDice, blessDie, baneDie, hitCheck, again } =
        await this.rollWeaponAttack(input, {
          rules,
          attackerData,
          criticalFrom,
          attackerUnderBane,
        });
      const targetAC = rules.targetAc;
      const characterId = attackerData.participant.characterId;
      if (
        input.offerSmite &&
        hitCheck.hit &&
        !isReaction &&
        attackTypeInUse === 'melee' &&
        !weaponInUse.ranged &&
        characterId &&
        attackerClassName?.toLowerCase().includes('paladin')
      ) {
        const ledger = await spellSlotLedger(characterId, {
          characterClass: attackerClassName,
          characterLevel: attackerLevel,
          characterClassLevels: input.offerSmite.classLevels,
        });
        const slotLevels = [...ledger.entries()]
          .filter(([, remaining]) => remaining > 0)
          .map(([level]) => level)
          .sort((a, b) => a - b);
        if (slotLevels.length) {
          throw new SmiteChoiceRequired(
            {
              actorId: attackerId,
              attackRoll,
              autoRolled,
              bothDice,
              blessDie,
              attackBonus: rules.attackBonus,
              targetAC,
              weaponId: weaponInUse.id,
              version: expectedVersion,
            },
            slotLevels,
          );
        }
      }
      // Seated AC plus cover (half +2, three-quarters +5). The line names the bonus.
      const acFacts = {
        targetAC,
        baseAc: baseTargetAc,
        coverBonus: targetAC - baseTargetAc,
        cover: geometry?.cover ?? null,
      };

      // SRD 5.1: a melee attack within 5 ft of an unconscious creature is an automatic
      // critical hit — but only when the attack HITS. A miss is still a miss, and a miss
      // adds no death-save failures (#261 CB-053). The die is rolled and shown either way.
      const autoCritOnDowned =
        hitCheck.hit &&
        targetConditions.includes('unconscious') &&
        !weaponInUse.ranged &&
        (geometry?.distanceFeet ?? 5) <= 5;

      // Everything the telemetry line knows before damage is rolled. Both branches below
      // finish it with their own outcome, so a miss is logged as fully as a hit -- see
      // attack-telemetry.ts for why the miss is the case that actually matters.
      // #974: the round is read where applyDamage reads it for `combat_damage_log.round_number`
      // (the prefetched target's encounter), so the result, the log line and the damage row agree.
      const observed = {
        encounterId,
        sessionId: attackerData.participant.encounter?.sessionId ?? null,
        round: attackRound,
        attackerId,
        attackerSlug: participantSlug(
          tacticalMap,
          attackerId,
          attackerData.participant.name as string | null,
        ),
        targetId,
        targetSlug: participantSlug(tacticalMap, targetId, targetParticipant.name as string | null),
        weapon: weapon.name || 'attack',
        profileSource:
          attackerData.participant.characterId || attackerData.participant.npcId
            ? 'character-sheet'
            : monsterAttackSource(attackerData.participant),
        d20: attackRoll,
        autoRolled,
        attackBonus: rules.attackBonus,
        totalAttack: hitCheck.totalAttackRoll,
        baseAc: baseTargetAc,
        effectiveAc: targetAC,
        cover: geometry?.cover ?? null,
        coverBonus: targetAC - baseTargetAc,
        advantage: rules.advantage,
        disadvantage: rules.disadvantage,
        naturalOne: hitCheck.isNaturalOne,
        naturalTwenty: hitCheck.isNaturalTwenty,
      } as const;

      if (!hitCheck.hit) {
        logAttackResolution({
          ...observed,
          outcome: 'miss',
          critical: false,
          damageRolled: null,
          damageApplied: null,
          targetHpAfter: null,
        });
        // Miss - no damage
        await markResolvedBarbarianAttack();
        await markLightAttackAction();
        if (attackerData.participant.isMook) {
          const { markMookAttack } = await import('./combat-turn-flags.js');
          await markMookAttack(encounterId, attackerId, targetId, attackRound);
        }
        return {
          hit: false,
          d20: attackRoll,
          ...(bothDice ? { d20Rolls: bothDice } : {}),
          advantage: rules.advantage,
          disadvantage: rules.disadvantage,
          attackBonus: rules.attackBonus,
          ...(mookGroupBonus > 0 ? { mookGroupBonus } : {}),
          ...(blessDie > 0 ? { blessDie } : {}),
          ...(baneDie > 0 ? { baneDie } : {}),
          ...acFacts,
          totalAttackRoll: hitCheck.totalAttackRoll,
          effectiveResistance: false,
          effectiveVulnerability: false,
          effectiveImmunity: false,
          finalDamage: 0,
          isCritical: false,
          isNaturalOne: hitCheck.isNaturalOne,
          isNaturalTwenty: hitCheck.isNaturalTwenty,
          autoRolled,
          round: attackRound,
          ...(again ? { featureLine: `${LUCKY_WORDS}.` } : {}),
        };
      }

      // Hit - calculate damage
      // D&D 5E: Paralyzed/unconscious targets within 5ft = auto-crit
      const autoCrit = checkAutoCrit(
        targetConditions,
        // Outside 5 ft (or ranged) there is no automatic critical: `undefined` would read as
        // "assume melee" and make every ranged hit on a downed creature cost two failures.
        !weaponInUse.ranged && (geometry?.distanceFeet ?? 5) <= 5 ? 5 : Number.POSITIVE_INFINITY,
      );
      const isCrit = hitCheck.isCritical || autoCrit;
      // When the die is not a natural 20 the line says what made the hit critical (#2640).
      const critReason = autoCritReason(targetConditions, attackRoll, autoCrit);

      // Aggregate resistances using the extracted module; Rage adds its three types (#1638).
      const defenses = withRageResistances(
        aggregateResistances(targetParticipant, targetStats),
        targetRaging,
      );

      const rerollGreatWeapon =
        weapon.fixedDamageBonus === undefined &&
        greatWeaponFightingApplies(fightingStyles, {
          meleeWeapon: weapon.meleeWeapon === true,
          twoHanded: weapon.twoHanded === true,
        });
      // An unarmed strike has flat SRD damage. Critical hits have no weapon die to double.
      const unarmed = weapon.id === UNARMED_STRIKE.id;
      // #2327: Savage Attacks, on a critical hit with a melee weapon attack.
      const savage =
        isCrit &&
        !unarmed &&
        !!characterId &&
        weaponInUse.meleeWeapon === true &&
        attackTypeInUse === 'melee' &&
        !weaponInUse.ranged &&
        (await (await import('./hero-race.js')).heroRace(characterId)).savageAttacks;
      const damageCalc = calculateDamage({
        damageDice: unarmed ? '0d1' : weapon.damageDice,
        damageBonus: unarmed ? Math.max(1, 1 + rules.damageBonus) : rules.damageBonus,
        damageType: weapon.damageType as DamageType,
        isCritical: isCrit,
        ...(savage ? { criticalExtraDice: 1 } : {}),
        resistances: defenses.resistances,
        vulnerabilities: defenses.vulnerabilities,
        immunities: defenses.immunities,
        // Each of the weapon's own damage dice. A 1 or 2 is rerolled once and the new face stands.
        ...(rerollGreatWeapon
          ? {
              adjustDamageDie: (face: number, sides: number) =>
                rerollGreatWeaponFace(face, () => rollDie(sides)),
            }
          : {}),
      });

      // #1638: Rage's flat +2 is listed as its own part. It takes the weapon's resistances, so the
      // weapon part and the Rage part are one resisted total split in two; the parts sum to finalDamage.
      const ragePart =
        rules.ragingDamage > 0
          ? calculateDamage({
              damageDice: '0',
              damageBonus: 0,
              damageType: weapon.damageType as DamageType,
              damageRoll: rules.ragingDamage,
              resistances: defenses.resistances,
              vulnerabilities: defenses.vulnerabilities,
              immunities: defenses.immunities,
            }).finalDamage
          : 0;

      // #754: Hex adds 1d6 necrotic to a hit on its cursed target, resisted separately.
      const hex = await this.hexRiderDamage(
        attackerData.participant.characterId,
        targetId,
        defenses,
        isCrit,
      );
      const hexDamage = hex?.damage ?? 0;
      // #1362: Divine Smite on this hit. The slot is spent before any HP write, so a refusal
      // (no slot of that level) throws here with nothing applied.
      const smite =
        input.divineSmiteSlotLevel === undefined
          ? null
          : await this.divineSmiteOnHit({
              characterId: attackerData.participant.characterId,
              sessionId: attackerData.participant.encounter?.sessionId,
              userId,
              slotLevel: input.divineSmiteSlotLevel,
              isCritical: isCrit,
              creatureType: targetParticipant.creatureType,
              defenses,
            });
      const smiteApplied = smite?.applied ? smite : null;
      // #1637: Sneak Attack, once per turn. The turn is claimed here, before any damage is applied.
      const sneak = await this.sneakAttackRiderDamage({
        encounterId,
        attackerId,
        targetId,
        characterId: attackerData.participant.characterId,
        weapon,
        rules,
        tacticalMap,
        defenses,
        isCritical: isCrit,
        weaponCalc: damageCalc,
      });
      // #2261: a Hunter's Colossus Slayer, once per turn. Lazy, like the subclass level above.
      const targetHitPoints = targetParticipant.status?.currentHp ?? targetParticipant.maxHp;
      const colossus =
        characterId && targetHitPoints < targetParticipant.maxHp
          ? await import('./colossus-slayer.js').then(({ colossusSlayerOnHit }) =>
              colossusSlayerOnHit({
                encounterId,
                attackerId,
                characterId,
                targetHitPoints,
                targetMaxHitPoints: targetParticipant.maxHp,
                damageType: weapon.damageType,
                defenses,
                isCritical: isCrit,
                weaponCalc: damageCalc,
                sneakRoll: sneak?.roll,
              }),
            )
          : null;
      const totalDamage =
        damageCalc.finalDamage +
        hexDamage +
        (smiteApplied?.damage ?? 0) +
        (sneak?.damage ?? 0) +
        (colossus?.damage ?? 0);

      // Apply damage to target HP
      // #1651: set once the HP write has landed. A failure after it is not a reason to give the
      // Sneak Attack back, because the damage was applied.
      let damageApplied = false;
      try {
        // 🛡️ Sentinel: Pass userId to applyDamage to maintain atomic ownership verification chain.
        const hpResult = await CombatHPService.applyDamage(
          targetId,
          encounterId,
          {
            damageAmount: totalDamage,
            damageType: weapon.damageType as DamageType,
            sourceParticipantId: attackerId,
            sourceDescription: weapon.name || 'attack',
            ignoreResistances: true, // Already applied in damage calculation
            ignoreImmunities: true, // Already applied in damage calculation
            // Previously never passed, so two 5E rules downstream of it were dead code: a
            // crit against a downed creature costs it two death-save failures rather than
            // one, and the per-hit safety cap treats a crit differently from an ordinary hit.
            isCriticalHit: isCrit,
            knockout:
              input.knockout === true &&
              attackerData.participant.participantType === 'player' &&
              isMeleeWeaponAttack,
          },
          userId,
          targetParticipant,
        );

        // The applied figure is what the HP layer actually took, which is not always what the
        // dice said: the per-hit cap can rewrite it. Reporting the rolled number here would
        // put a damage figure in the telemetry that the target's HP never reflects.
        damageApplied = true;
        const appliedDamage = hpResult.damageDealt ?? totalDamage;

        // Logged after the HP write, with the post-write HP included: damage that is
        // calculated but never persisted -- the exact failure mode this telemetry exists to
        // rule in or out -- shows up here as a nonzero damageApplied beside an unmoved HP.
        logAttackResolution({
          ...observed,
          outcome: 'hit',
          critical: isCrit,
          damageRolled: damageCalc.damageBeforeResistances,
          damageApplied: appliedDamage,
          targetHpAfter: hpResult.newCurrentHp,
        });

        const transcriptLines = await markPlayerDamageProvocation({
          encounterId,
          source: attackerData.participant,
          target: targetParticipant,
          damage: appliedDamage,
        });
        // #709: a concentrating target that took damage rolls its CON save now (2014).
        const { lines: concentrationLines, concentration } = await checkTargetConcentrationAfterHit(
          {
            target: targetParticipant,
            damageDealt: appliedDamage,
            targetIsConscious: hpResult.isConscious,
            targetIsDead: hpResult.isDead,
            sessionId: attackerData.participant.encounter?.sessionId,
          },
        );
        // #1635: Relentless Endurance kept the target up at 1 HP; the engine says so.
        if (hpResult.relentlessEnduranceLine)
          transcriptLines.push(hpResult.relentlessEnduranceLine);
        transcriptLines.push(...concentrationLines);
        // #1654: a blow that drops a raging creature to 0 HP ends its Rage, and the engine says so.
        if (hpResult.rageEnded) transcriptLines.push(`${targetParticipant.name}'s rage ends.`);
        if (smiteApplied) {
          transcriptLines.push(
            `Divine Smite: ${smiteApplied.diceCount}d8 radiant, ${smiteApplied.damage} damage (level ${input.divineSmiteSlotLevel} slot).`,
          );
        } else if (smite && !smite.applied) {
          transcriptLines.push(divineSmiteNotAppliedLine(smite.slotLevel));
        }
        if (sneak) {
          transcriptLines.push(
            `Sneak Attack: ${sneak.dice} ${weapon.damageType}, ${sneak.damage} damage.`,
          );
        }
        if (colossus) {
          transcriptLines.push(
            `Colossus Slayer: ${colossus.dice} ${weapon.damageType}, ${colossus.damage} damage.`,
          );
        }

        const featureLine = [
          ...(again ? [`${LUCKY_WORDS}.`] : []),
          ...(savage ? [`${SAVAGE_ATTACKS}: one more weapon die.`] : []),
          ...(hpResult.darkOnesBlessingLine ? [hpResult.darkOnesBlessingLine] : []),
        ].join(' ');
        const attackResult: HexAttackResult = {
          hit: true,
          d20: attackRoll,
          ...(bothDice ? { d20Rolls: bothDice } : {}),
          advantage: rules.advantage,
          disadvantage: rules.disadvantage,
          attackBonus: rules.attackBonus,
          ...(mookGroupBonus > 0 ? { mookGroupBonus } : {}),
          ...acFacts,
          totalAttackRoll: hitCheck.totalAttackRoll,
          damage: damageCalc.baseDamage,
          damageType: weapon.damageType as DamageType,
          ...damageRollFields(
            [
              damageCalc.roll && {
                ...damageCalc.roll,
                ...(unarmed ? { source: weapon.name } : {}),
                // The last rider's entry says what was done to the sum of them.
                ...(sneak?.roll || colossus?.roll ? { changes: undefined } : {}),
              },
              sneak?.roll && { ...sneak.roll, ...(colossus?.roll ? { changes: undefined } : {}) },
              colossus?.roll,
              hex?.roll,
              smiteApplied?.roll,
            ],
            totalDamage,
            appliedDamage,
          ),
          damageBeforeResistances: damageCalc.damageBeforeResistances,
          effectiveResistance: damageCalc.effectiveResistance,
          effectiveVulnerability: damageCalc.effectiveVulnerability,
          effectiveImmunity: damageCalc.effectiveImmunity,
          finalDamage: appliedDamage,
          ...(hexDamage > 0 ? { hexDamage } : {}),
          ...(smiteApplied ? { divineSmiteDamage: smiteApplied.damage } : {}),
          ...(sneak ? { sneakAttackDamage: sneak.damage, sneakAttackDice: sneak.dice } : {}),
          // #1522: the weapon part and the radiant part, each resisted on its own type. The
          // rolled parts are reported as rolled; the per-hit cap can lower finalDamage below them.
          ...(smiteApplied || sneak || colossus || ragePart > 0
            ? {
                damageParts: [
                  { damageType: weapon.damageType, amount: damageCalc.finalDamage - ragePart },
                  ...(ragePart > 0
                    ? [{ damageType: weapon.damageType, amount: ragePart, source: 'Rage' }]
                    : []),
                  ...(hexDamage > 0
                    ? [{ damageType: 'necrotic', amount: hexDamage, source: 'Hex' }]
                    : []),
                  ...(sneak
                    ? [
                        {
                          damageType: weapon.damageType,
                          amount: sneak.damage,
                          source: 'Sneak Attack',
                          dice: sneak.dice,
                        },
                      ]
                    : []),
                  ...(colossus
                    ? [
                        {
                          damageType: weapon.damageType,
                          amount: colossus.damage,
                          source: 'Colossus Slayer',
                          dice: colossus.dice,
                        },
                      ]
                    : []),
                  ...(smiteApplied
                    ? [
                        {
                          damageType: 'radiant',
                          amount: smiteApplied.damage,
                          source: 'Divine Smite',
                          dice: `${smiteApplied.diceCount}d8`,
                        },
                      ]
                    : []),
                ],
              }
            : {}),
          ...(blessDie > 0 ? { blessDie } : {}),
          ...(baneDie > 0 ? { baneDie } : {}),
          targetNewHp: hpResult.newCurrentHp,
          targetIsConscious: hpResult.isConscious,
          targetIsDead: hpResult.isDead,
          ...deathSaveFailureFields(hpResult, targetParticipant.participantType),
          ...(autoCritOnDowned ? { autoCritOnDowned: true } : {}),
          ...(critReason ? { autoCritReason: critReason } : {}),
          ...(hitCheck.isCritical && !hitCheck.isNaturalTwenty && !critReason
            ? { criticalBy: 'Champion' as const }
            : {}),
          targetCondition: healthConditionForCombat(
            hpResult.newCurrentHp,
            targetParticipant.maxHp,
            hpResult.isConscious,
            hpResult.isDead,
          ),
          isCritical: isCrit,
          isNaturalOne: hitCheck.isNaturalOne,
          isNaturalTwenty: hitCheck.isNaturalTwenty,
          autoRolled,
          round: attackRound,
          ...(concentration ? { concentration } : {}),
          ...(transcriptLines.length ? { transcriptLines } : {}),
          ...(featureLine ? { featureLine } : {}),
        };
        await markResolvedBarbarianAttack();
        await markLightAttackAction();
        if (attackerData.participant.isMook) {
          const { markMookAttack } = await import('./combat-turn-flags.js');
          await markMookAttack(encounterId, attackerId, targetId, attackRound);
        }
        return attackResult;
      } catch (error) {
        logger.error({ msg: 'Failed to apply damage to HP', error });
        // #1362: the Smite's slot goes back when its damage never reached the target's HP.
        if (smiteApplied) {
          await SpellSlotsService.refundSpellSlot(smiteApplied.spent, userId).catch((refundError) =>
            logger.error({ msg: 'COMBAT_SMITE_SLOT_REFUND_FAILED', refundError }),
          );
        }
        // #1637: a Sneak Attack claimed for a turn whose damage never landed is released, so the turn
        // is not spent on damage that was never applied.
        if (sneak && !damageApplied) {
          await clearSneakAttackSpent(encounterId, attackerId).catch((releaseError) =>
            logger.error({ msg: 'COMBAT_SNEAK_CLAIM_RELEASE_FAILED', releaseError }),
          );
        }
        if (colossus && !damageApplied) {
          const { clearColossusSlayerSpent } = await import('./combat-turn-flags.js');
          await clearColossusSlayerSpent(encounterId, attackerId).catch((releaseError) =>
            logger.error({ msg: 'COMBAT_COLOSSUS_CLAIM_RELEASE_FAILED', releaseError }),
          );
        }
        throw new InternalServerError('Attack succeeded but damage application failed', { error });
      }
    };
    // #1639: an off-hand attack is the bonus action, so it claims that and never the Attack action.
    // It takes no Extra Attack swing either.
    if (input.offHand) {
      return claimTurnBonusActionAndResolve(
        attackerId,
        encounterId,
        expectedVersion,
        resolveAttackRoll,
      );
    }
    if (isReaction) return claimTurnReactionAndResolve(attackerId, encounterId, resolveAttackRoll);
    if (attackerData.participant.participantType === 'player') {
      const { claimAttackSwing } = await import('./attack-budget-service.js');
      await claimAttackSwing(encounterId, attackerId, expectedVersion);
      return resolveAttackRoll();
    }
    return claimTurnActionAndResolve(attackerId, encounterId, expectedVersion, resolveAttackRoll);
  }

  /**
   * Everything a spell cast decides before it claims the action: turn, catalog, the caster's
   * sheet, range and line of sight per target, and the spell attack bonus. The proposal and the
   * commit both read it, so the popup can never show a bonus or AC the resolution does not use
   * (#2233: the popup showed "1d20+0" for a +5 caster).
   */
  private async prepareSpellCast(
    encounterId: string,
    input: Pick<
      SpellAttackInput,
      | 'casterId'
      | 'targetIds'
      | 'spellId'
      | 'spellName'
      | 'slotLevel'
      | 'metamagic'
      | 'spellOption'
      | 'areaOrigin'
    >,
    userId: string,
  ) {
    const { casterId, targetIds, spellId, spellName } = input;
    let { slotLevel } = input;
    await this.assertCurrentTurn(encounterId, casterId, userId);

    // ⚡ Bolt: Batch fetch both caster and all targets with their stats in a single query.
    // This reduces database round-trips from 2 to 1 for participant data.
    // Authorization is handled atomically within getParticipantsWithStatsBatch.
    const allParticipantIds = Array.from(new Set([casterId, ...targetIds]));
    const allParticipantDataMap = await getParticipantsWithStatsBatch(
      allParticipantIds,
      encounterId,
      userId,
    );

    // 🛡️ Sentinel: Verify caster existence and ownership
    if (!allParticipantDataMap.has(casterId)) {
      throw new NotFoundError('Caster participant', casterId);
    }
    const casterData = allParticipantDataMap.get(casterId)!;
    if (casterData.participant.characterId && (await hasActiveRage(encounterId, casterId))) {
      throw new BusinessLogicError('You cannot cast spells or concentrate while raging.', {
        reason: 'caster_raging',
      });
    }
    const casterProfile = await getParticipantAbilityProfile(casterData.participant);
    // GP-061 (#313): the sheet check runs before the combat-spell assessment, so an
    // unknown spell is refused as "not on your sheet" rather than "no attack roll or
    // damage". This precedes the propose step that leads to area placement.
    const knownSpell = resolveCatalogSpell(spellId, spellName);
    // The sheet stores slugs, older rows store names, and `character_spells` joins in both;
    // each is read through the same catalog lookup as the declaration so spelling never decides.
    if (
      knownSpell &&
      casterData.participant.characterId &&
      !casterProfile.spellIds.some((known) => resolveCatalogSpell(known)?.id === knownSpell.id)
    ) {
      throw new BusinessLogicError(
        `Spell refused: ${knownSpell.name} is not on ${casterData.participant.name ?? 'the caster'}'s sheet — cast a spell you know or have prepared`,
        { reason: 'spell_not_known', spellId: knownSpell.id },
      );
    }
    if (knownSpell?.id === 'bless' && slotLevel == null && casterData.participant.characterId) {
      const { slots } = await SpellSlotsService.getCharacterSpellSlots(
        casterData.participant.characterId,
        userId,
      );
      const available = slots.filter(
        (slot) => slot.spellLevel >= knownSpell.level && slot.remainingSlots > 0,
      );
      if (available.length === 1) slotLevel = available[0].spellLevel;
    }
    // #2271: a healing spell with no slot named spends the lowest one that can pay for it, and so does
    // a spell of `shared/fight-effects.ts`.
    if (
      knownSpell &&
      (isPlayerCombatHealingSpell(knownSpell) || fightEffectSpell(knownSpell.id)) &&
      slotLevel == null &&
      casterData.participant.characterId
    ) {
      const { slots } = await SpellSlotsService.getCharacterSpellSlots(
        casterData.participant.characterId,
        userId,
      );
      slotLevel =
        chooseSpellSlotLevel(knownSpell.level, {
          remaining: new Map(slots.map((slot) => [slot.spellLevel, slot.remainingSlots])),
        }) ?? knownSpell.level;
    }
    const verdict = assessPlayerCombatSpell(spellId, spellName, slotLevel);
    if (!verdict.castable) {
      throw new BusinessLogicError(verdict.message, {
        reason: verdict.reason,
        spell: verdict.spell?.name ?? spellName,
      });
    }
    // Light's save is for an object that an enemy holds. A self cast lights the hero's own (#2271).
    const spell = isSelfCastSpell(verdict.spell)
      ? { ...verdict.spell, saveAbility: undefined }
      : verdict.spell;
    if (casterData.participant.characterId) {
      const why = spellTurnRefusal(
        spell,
        castsAsBonusAction(spell, input.metamagic),
        await readSpellsThisTurn(encounterId, casterId),
      );
      if (why) {
        throw new BusinessLogicError(`Spell refused: ${spell.name}: ${why}`, {
          reason: 'bonus_action_spell_rule',
          spell: spell.name,
        });
      }
    }
    // #902: a self cast (Detect Magic and its kin) has exactly one target — the caster —
    // whatever the declaration named. Clamped here, where the proposal and the resolution
    // both read their targets, so neither can aim a Self-range spell at anyone else.
    const effectiveTargetIds = isSelfCastSpell(spell)
      ? [casterId]
      : isPlayerCombatHealingSpell(spell)
        ? [...new Set(targetIds)]
        : targetIds;
    if (isPlayerCombatHealingSpell(spell)) {
      const refusal = healingRefusal(
        spell,
        effectiveTargetIds.map((targetId) => {
          const target = allParticipantDataMap.get(targetId);
          if (!target) throw new NotFoundError('Target participant', targetId);
          return target.participant;
        }),
      );
      if (refusal) {
        throw new BusinessLogicError(`Spell refused: ${spell.name}: ${refusal.why}`, {
          reason: refusal.reason,
          spell: spell.name,
        });
      }
    }
    const tacticalMap = await loadActiveTacticalMap(casterData.participant.encounter.sessionId);
    const effect = fightEffectSpell(spell.id);
    if (effect && !casterData.participant.characterId) {
      throw new BusinessLogicError(
        `Spell refused: ${casterData.participant.name ?? 'the creature'} does not have ${spell.name} — choose one of its own attacks`,
        { reason: 'spell_not_known', spell: spell.name },
      );
    }
    // A stat block here does not say which spells a creature has, so the DM could give any goblin a
    // Fireball. Creatures keep the one area spell they had before #2271.
    if (
      spell.areaOfEffect &&
      !casterData.participant.characterId &&
      spell.id !== CREATURE_AREA_SPELL_ID
    ) {
      throw new BusinessLogicError(
        `Spell refused: ${casterData.participant.name ?? 'the creature'} does not have ${spell.name} — choose one of its own attacks`,
        { reason: 'spell_not_known', spell: spell.name },
      );
    }
    // On a board the area route picks who stands in the area. A list of names would skip that (#2271).
    if (
      spell.areaOfEffect &&
      tacticalMap &&
      !input.areaOrigin &&
      casterData.participant.characterId
    ) {
      throw new BusinessLogicError(
        `Spell refused: ${spell.name} takes an area, so aim it on the board — cast it again and say where`,
        { reason: 'spell_needs_area', spell: spell.name },
      );
    }
    const statedReach = spellReachFeet(spell);
    const spellRange =
      input.metamagic === 'distant' ? distantReachFeet(spell.range, statedReach) : statedReach;
    const distanceByTarget = new Map<string, number>();
    const casterConditions = await getActiveConditionNames(casterId);
    const { effects: spellEffects } = await readSpellEffects(encounterId);
    const spellRules = new Map<string, ReturnType<typeof resolveAttackRules>>();
    // #1651: a hidden caster's attack spell gets the unseen-attacker advantage; a save-only spell
    // gets none. Either kind of spell clears the mark when it is committed (hit or miss).
    const casterHidden =
      spell.attackType || spell.saveAbility ? await isHiddenAttacker(encounterId, casterId) : false;
    const nextAttackByTarget = new Map<string, NextAttackMarks>();
    const seatedAcByTarget = new Map<
      string,
      { seated: number; effective: number; cover: 0 | 1 | 2 | 3 | null }
    >();
    // #2271: a healing spell for a group passes over a creature it cannot help, and heals the others.
    const isGroupHeal = isPlayerCombatHealingSpell(spell) && (spell.healingTargets ?? 1) > 1;
    const passedOver = new Map<string, string>();
    for (const targetId of effectiveTargetIds) {
      const targetData = allParticipantDataMap.get(targetId);
      if (!targetData) throw new NotFoundError('Target participant', targetId);
      const obstacle = isGroupHeal && healingObstacle(spell, targetData.participant);
      if (obstacle) {
        passedOver.set(
          targetId,
          obstacle.reason === 'heal_target_dead' ? 'dead' : 'undead or a construct',
        );
        continue;
      }
      const targetConditions = await getActiveConditionNames(targetId);
      const targetAc =
        resolveParticipantArmorClass(targetData.participant.armorClass, {
          participantId: targetData.participant.id,
          encounterId,
        }) + armorBonusOf(spellEffects, targetId);
      const from = tacticalMap?.entities.find((entity) => entity.id === casterId);
      const to = tacticalMap?.entities.find((entity) => entity.id === targetId);
      const geometry =
        tacticalMap && to && input.areaOrigin
          ? // Lazy: unit tests mock the board's engine with the three functions above.
            (await import('../../tactical/aoe.js')).seenFromPoint(
              tacticalMap,
              input.areaOrigin,
              to,
              spell.areaOfEffect?.spreads,
            )
          : tacticalMap && from && to
            ? {
                distanceFeet: getDistance(from, to),
                hasLineOfSight: checkLineOfSight(tacticalMap, casterId, targetId),
                cover: getCover(tacticalMap, casterId, targetId),
              }
            : undefined;
      if (geometry) distanceByTarget.set(targetId, geometry.distanceFeet);
      if (spell.attackType) {
        nextAttackByTarget.set(
          targetId,
          await readNextAttackMarks(encounterId, casterId, targetId),
        );
      }
      const rules = resolveAttackRules({
        strength: casterProfile.scores.str ?? 10,
        dexterity: casterProfile.scores.dex ?? 10,
        level: casterProfile.level,
        baseTargetAc: targetAc,
        weapon: {
          id: spell.id,
          name: spell.name,
          damageDice: '1d1',
          damageType: spell.damageType ?? 'force',
          normalRange: spellRange,
          magicBonus: 0,
          finesse: false,
          ranged: spell.attackType !== 'melee',
          proficient: true,
        },
        geometry,
        attackerConditions: casterConditions,
        targetConditions,
        targetBlurred: Boolean(spell.attackType) && (await isBlurred(targetData.participant)),
        targetOutlined: Boolean(spell.attackType) && isOutlined(spellEffects, targetId),
        nextAttack: nextAttackByTarget.get(targetId),
        attackerHidden: Boolean(spell.attackType) && casterHidden,
        targetReckless:
          Boolean(spell.attackType) &&
          !!targetData.participant.characterId &&
          (await isReckless(encounterId, targetId)),
      });
      if (!rules.legal && isGroupHeal && passedOver.size + 1 < effectiveTargetIds.length) {
        passedOver.set(
          targetId,
          rules.refusal === 'out_of_range' ? 'out of reach' : 'out of sight',
        );
        continue;
      }
      if (!rules.legal) {
        const targetName = targetData.participant.name ?? 'the target';
        const why =
          rules.refusal === 'out_of_range'
            ? `${targetName} is out of its ${spellRange}-foot reach — move closer and cast it again`
            : rules.refusal === 'no_line_of_sight'
              ? `you cannot see ${targetName} — move to where you can and cast it again`
              : `${targetName} is behind total cover — move or pick another target`;
        throw new BusinessLogicError(`Spell refused: ${spell.name}: ${why}`, {
          targetId,
          refusal: rules.refusal,
          reason: rules.refusal,
        });
      }
      spellRules.set(targetId, rules);
      seatedAcByTarget.set(targetId, {
        seated: targetAc,
        effective: rules.targetAc,
        cover: geometry?.cover ?? null,
      });
    }
    if (
      passedOver.size &&
      effectiveTargetIds.every((targetId) => {
        const target = allParticipantDataMap.get(targetId)?.participant;
        return passedOver.has(targetId) || missingHitPoints(target) === 0;
      })
    ) {
      throw new BusinessLogicError(
        `Spell refused: ${spell.name}: nobody that it reaches is hurt — move closer and cast it again`,
        { reason: 'heal_target_full', spell: spell.name },
      );
    }
    const unaffected = effect
      ? await this.refuseEffectCast(effect, spell, input, {
          casterId,
          slotLevel,
          targets: effectiveTargetIds.map((id) => allParticipantDataMap.get(id)!),
          casterCharacterId: casterData.participant.characterId as string,
          spreadFeet: tacticalMap ? spreadOf(tacticalMap, effectiveTargetIds) : null,
        })
      : new Map<string, string>();
    const spellAbility = this.spellcastingAbility(casterProfile.className);
    const spellModifier = this.abilityModifier(casterProfile.scores[spellAbility]);
    const spellAttackBonus = spellModifier + proficiencyBonus(casterProfile.level);
    const immune = effectiveTargetIds
      .map((id) => allParticipantDataMap.get(id)?.participant)
      .find((target) => spell.damage && isOfType(target?.creatureType, spell.noEffectOn));
    if (immune) {
      throw new BusinessLogicError(
        `Spell refused: ${spell.name}: it does nothing to ${immune.name ?? 'the target'}, which is undead or a construct`,
        { reason: 'spell_no_effect', spell: spell.name },
      );
    }
    const strikeCount = spellStrikeCount(spell, slotLevel, casterProfile.level);
    // The range of an area counts from the caster to its point, not from the point to a creature.
    const casterEntity = tacticalMap?.entities.find((entity) => entity.id === casterId);
    const distancesFeet =
      tacticalMap && casterEntity && input.areaOrigin
        ? [
            (await import('../../tactical/aoe.js')).seenFromPoint(
              tacticalMap,
              input.areaOrigin,
              casterEntity,
            ).distanceFeet,
          ]
        : [...distanceByTarget.values()];
    const wrongTargets = strikeTargetsRefusal(
      spell,
      strikeCount,
      targetIds,
      casterId,
      tacticalMap ? spreadOf(tacticalMap, targetIds) : null,
    );
    if (wrongTargets) {
      throw new BusinessLogicError(`Spell refused: ${spell.name}: ${wrongTargets.why}`, {
        reason: wrongTargets.reason,
        spell: spell.name,
      });
    }
    return {
      strikeCount,
      nextAttackByTarget,
      spell,
      slotLevel,
      targetIds: effectiveTargetIds,
      passedOver,
      casterData,
      casterProfile,
      allParticipantDataMap,
      spellRules,
      seatedAcByTarget,
      spellModifier,
      spellAttackBonus,
      casterHidden,
      statedReach,
      spellRange,
      distancesFeet,
      distanceByTarget,
      spellEffects,
      unaffected,
    };
  }

  /**
   * #2271: refuse a spell of `shared/fight-effects.ts` that cannot work, before anything is spent.
   * Returns why it does nothing to a creature, for each named creature that it does not touch.
   */
  private async refuseEffectCast(
    effect: FightEffectSpell,
    spell: Spell,
    input: Pick<SpellAttackInput, 'spellOption'>,
    cast: {
      casterId: string;
      casterCharacterId: string;
      slotLevel: number | null | undefined;

      targets: ReadonlyArray<{ participant: any; stats: CreatureStats | null }>;
      spreadFeet: number | null;
    },
  ): Promise<Map<string, string>> {
    // Lazy, as in prepareAttack: unit tests that mock the database never load it.
    const { peopleOfCharacters } = await import('./spell-effects.js');
    const people = await peopleOfCharacters([
      cast.casterCharacterId,
      ...cast.targets.flatMap(({ participant }) => participant.characterId ?? []),
    ]);
    const targets = cast.targets.map(({ participant, stats }) => ({
      id: participant.id as string,
      name: (participant.name as string | null) ?? 'the target',
      isFriend: participant.participantType === 'player' || nonHostileDisposition(participant),
      unaffected: unaffectedBecause(
        effect,
        participant,
        {
          conditionImmunities: stats?.conditionImmunities,
          race: people.get(participant.characterId ?? '')?.race,
          subrace: people.get(participant.characterId ?? '')?.subrace,
        },
        people.get(cast.casterCharacterId)?.languages ?? [],
      ),
    }));
    const refusal = effectTargetsRefusal({
      effect,
      spellLevel: spell.level,
      slotLevel: cast.slotLevel,
      casterId: cast.casterId,
      targets,
      spreadFeet: cast.spreadFeet,
      option: input.spellOption,
    });
    if (refusal) {
      throw new BusinessLogicError(`Spell refused: ${spell.name}: ${refusal.why}`, {
        reason: refusal.reason,
        spell: spell.name,
      });
    }
    return new Map(
      targets.flatMap(({ id, unaffected }) => (unaffected ? [[id, unaffected] as const] : [])),
    );
  }

  /**
   * #1233: the Metamagic option on this cast, or null. Checked against the rules, the hero's stored
   * list and the points before anything is claimed or spent. The proposal asks too, so the player
   * hears a refusal before the roll and not after it.
   */
  private async metamagicForCast(
    prepared: Awaited<ReturnType<CombatAttackService['prepareSpellCast']>>,
    input: Pick<SpellAttackInput, 'metamagic' | 'areaFoeIds'>,
    userId: string,
  ): Promise<{ option: EngineMetamagicId; cost: number } | null> {
    const option = input.metamagic;
    if (!option) return null;
    const { spell, casterData, casterProfile, slotLevel, distancesFeet, statedReach } = prepared;
    if (isMetamagicOptionId(option) && !isEngineMetamagic(option)) {
      throw new BusinessLogicError(
        `Spell refused: ${METAMAGIC_OPTION_LABELS[option]} is not in the game yet`,
        { reason: 'metamagic_not_in_game', spell: spell.name, option },
      );
    }
    const characterId = casterData.participant.characterId;
    const known = characterId ? await metamagicOptionsLedger(characterId) : [];
    if (!isEngineMetamagic(option) || !known.includes(option)) {
      throw new BusinessLogicError(
        `Spell refused: ${spell.name} cannot use ${option}, which this Sorcerer does not know`,
        { reason: 'metamagic_not_known', spell: spell.name, option },
      );
    }
    const refusal = metamagicRefusal({
      option,
      spell,
      rollsDamage: Boolean(
        spell.damageType &&
        this.damageDiceForLevel(
          spell.damageByLevel,
          spell.level,
          slotLevel ?? undefined,
          casterProfile.level,
        ),
      ),
      reachFeet: statedReach,
      distancesFeet,
    });
    if (refusal) {
      throw new BusinessLogicError(`Spell refused: ${refusal.why}`, {
        reason: refusal.reason,
        spell: spell.name,
      });
    }
    if (option === 'heightened' && input.areaFoeIds?.length === 0) {
      throw new BusinessLogicError(
        `Spell refused: ${METAMAGIC_OPTION_LABELS[option]} needs a foe in the area — cast it without the option`,
        { reason: 'metamagic_heightened_no_foe', spell: spell.name },
      );
    }
    const cost = METAMAGIC_COSTS[option];
    const pool = characterId
      ? await sorceryPointsLedger({ characterId, userId, className: 'Sorcerer' })
      : null;
    if (!pool || pool.remaining < cost) {
      throw new BusinessLogicError(
        `Spell refused: ${METAMAGIC_OPTION_LABELS[option]} costs ${cost} sorcery point${cost === 1 ? '' : 's'}, and this Sorcerer has ${pool?.remaining ?? 0}`,
        { reason: 'metamagic_not_enough_points', cost },
      );
    }
    return { option, cost };
  }

  /**
   * What a spell attack would be, asked before the player rolls for it. Read-only: it claims no
   * action and spends no slot, so a closed popup leaves the encounter as it found it.
   */
  async proposeSpellAttack(
    encounterId: string,
    input: Pick<
      SpellAttackInput,
      | 'casterId'
      | 'targetIds'
      | 'spellId'
      | 'spellName'
      | 'slotLevel'
      | 'metamagic'
      | 'spellOption'
      | 'areaOrigin'
      | 'areaFoeIds'
    >,
    userId: string,
  ): Promise<{
    spellId: string;
    spellName: string;
    kind: 'attack' | 'save' | 'auto-hit';
    bless?: boolean;
    attackBonus: number;
    saveDC: number;
    targetAc: number;
    advantage: boolean;
    disadvantage: boolean;
    advantageSources: string[];
    disadvantageSources: string[];
  }> {
    const prepared = await this.prepareSpellCast(encounterId, input, userId);
    const { spell, spellRules, seatedAcByTarget, spellAttackBonus, casterData } = prepared;
    await this.metamagicForCast(prepared, input, userId);
    const bonusAction = castsAsBonusAction(spell, input.metamagic);
    const participant = casterData.participant as typeof casterData.participant & {
      actionUsed?: boolean;
      bonusActionUsed?: boolean;
    };
    if (bonusAction && participant.bonusActionUsed) {
      throw new BusinessLogicError('Bonus action already used this turn', {
        participantId: input.casterId,
      });
    }
    if (!bonusAction && participant.actionUsed) {
      const { CombatEncounterService } = await import('./combat-encounter-service.js');
      const { readActionSurgeMark } = await import('./combat-turn-resources.js');
      const state = await CombatEncounterService.getCombatState(encounterId, userId);
      const surge = await readActionSurgeMark(state.encounter.sessionId);
      if (
        !surge ||
        surge.encounterId !== encounterId ||
        surge.participantId !== input.casterId ||
        surge.round !== state.encounter.currentRound
      ) {
        throw new BusinessLogicError('Action already used this turn', {
          participantId: input.casterId,
        });
      }
    }
    const rules = spellRules.get(input.targetIds[0]);
    return {
      spellId: spell.id,
      spellName: spell.name,
      ...((await this.hasBlessFor(casterData.participant)) ? { bless: true } : {}),
      kind: spell.attackType ? 'attack' : spell.saveAbility ? 'save' : 'auto-hit',
      attackBonus: spellAttackBonus,
      saveDC: 8 + spellAttackBonus,
      targetAc: seatedAcByTarget.get(input.targetIds[0] ?? '')?.effective ?? 0,
      advantage: rules?.advantage ?? false,
      disadvantage: rules?.disadvantage ?? false,
      advantageSources: rules?.advantageSources ?? [],
      disadvantageSources: rules?.disadvantageSources ?? [],
    };
  }

  /**
   * Resolve a spell attack against multiple targets
   */
  async resolveSpellAttack(
    encounterId: string,
    input: SpellAttackInput,
    userId: string,
  ): Promise<SpellAttackResult> {
    if (resolveCatalogSpell(input.spellId, input.spellName)?.id === 'mage-armor') {
      const { transactionContext } = await import('../../../../db/transaction-context');
      if (!transactionContext.getStore()) {
        const { withNpcActionTransaction } = await import('../../../../db/client');
        return withNpcActionTransaction(encounterId, () =>
          this.resolveSpellAttack(encounterId, input, userId),
        );
      }
    }
    const { casterId, expectedVersion, d20, d20Rolls } = input;
    const prepared = await this.prepareSpellCast(encounterId, input, userId);
    const {
      spell,
      targetIds,
      passedOver,
      casterData,
      casterProfile,
      allParticipantDataMap,
      spellRules,
      seatedAcByTarget,
      spellModifier,
      spellAttackBonus,
      slotLevel,
      casterHidden,
      strikeCount,
      nextAttackByTarget,
      spellEffects,
    } = prepared;
    if (spell.id === 'mage-armor') {
      const targetCharacterId = allParticipantDataMap.get(targetIds[0] ?? '')?.participant
        .characterId;
      const { canReceiveMageArmor, lockMageArmorTarget, MAGE_ARMOR_ARMORED_LINE } =
        await import('../character/character-armor-class.js');
      if (targetIds.length !== 1 || !targetCharacterId) {
        throw new BusinessLogicError('Mage Armor requires one character target.');
      }
      await lockMageArmorTarget(targetCharacterId);
      if (!(await canReceiveMageArmor(targetCharacterId))) {
        throw new BusinessLogicError(MAGE_ARMOR_ARMORED_LINE, {
          reason: 'mage_armor_requires_unarmored_target',
        });
      }
    }
    // #754: Hex curses one creature; refuse a multi-target cast before anything is spent.
    if (spell.id === 'hex' && targetIds.length !== 1) {
      throw new BusinessLogicError(`Spell refused: ${spell.name} targets exactly one creature`, {
        reason: 'hex_single_target',
        targetCount: targetIds.length,
      });
    }
    // #902: Bless chooses up to three creatures, plus one per slot level above the spell's
    // own (2014). Refuse an empty or over-large blessing before anything is spent.
    if (isPlayerCombatBuffSpell(spell)) {
      const slotUsed = Math.max(spell.level, slotLevel ?? spell.level);
      const maxTargets = 3 + (slotUsed - spell.level);
      if (targetIds.length < 1) {
        throw new BusinessLogicError(
          `Spell refused: ${spell.name} needs at least one creature to bless — name who receives it and cast it again`,
          { reason: 'bless_no_target', spell: spell.name },
        );
      }
      if (targetIds.length > maxTargets) {
        throw new BusinessLogicError(
          `Spell refused: ${spell.name} from a level ${slotUsed} slot blesses at most ${maxTargets} creatures — name fewer and cast it again`,
          {
            reason: 'bless_too_many_targets',
            spell: spell.name,
            targetCount: targetIds.length,
            maxTargets,
          },
        );
      }
    }
    const metamagic = await this.metamagicForCast(prepared, input, userId);
    const usesBonusAction = castsAsBonusAction(spell, metamagic?.option);
    // Same release-on-throw wrapper as resolveAttack. It matters more here: the
    // claim is made once and then damage is applied to every target in turn, so
    // a throw on target three would otherwise strand the caster after two
    // targets had already taken damage.
    const claimAndResolve = usesBonusAction
      ? claimTurnBonusActionAndResolve
      : claimTurnActionAndResolve;
    const spendPoints = ({ option, cost }: NonNullable<typeof metamagic>) =>
      spendMetamagicPoints({
        characterId: casterData.participant.characterId,
        userId,
        featureName: METAMAGIC_OPTION_LABELS[option],
        cost,
      });
    // Heightened Spell acts on one target. Of several, the engine takes the one with the most HP. In
    // an area that is a foe, never the caster or a friend.
    const currentHpOf = (id: string): number =>
      allParticipantDataMap.get(id)?.participant.status?.currentHp ?? 0;
    const heightenedTargetId =
      metamagic?.option === 'heightened'
        ? (input.areaFoeIds ?? targetIds).reduce((most, id) =>
            currentHpOf(id) > currentHpOf(most) ? id : most,
          )
        : null;
    const empoweredDice = {
      left: Math.max(1, this.abilityModifier(casterProfile.scores.cha)),
      rerolled: 0,
    };
    const empowered: Pick<DamageCalculationInput, 'adjustDamageDice'> =
      metamagic?.option === 'empowered'
        ? { adjustDamageDice: empoweredReroll(empoweredDice, rollDie) }
        : {};
    // #1287: the slot this cast spent, kept so a cast that throws after the spend can give it back.
    let spentSlot: UseSpellSlotResult | null = null;
    // #1287: set before any target is touched. Damage and state writes commit per target, so a
    // throw after this point keeps the slot spent: refunding it would hand out a free cast.
    let spellCommitted = false;
    const resolution = await claimAndResolve(casterId, encounterId, expectedVersion, async () => {
      if (casterData.participant.characterId && spell.level > 0) {
        // Not a React hook: a static service method on a Bun server that happens to start with
        // "use". The rule matches on the name alone, and this file has no React in it at all.

        spentSlot = await SpellSlotsService.useSpellSlot(
          {
            characterId: casterData.participant.characterId,
            spellName: spell.name,
            spellLevel: spell.level,
            slotLevelUsed: Math.max(spell.level, slotLevel || spell.level),
            sessionId: casterData.participant.encounter?.sessionId,
          },
          userId,
        );
      }
      // #2261: Agonizing Blast, added to each hit below. Lazy, like the subclass level.
      const blasterId = spell.id === 'eldritch-blast' ? casterData.participant.characterId : null;
      const agonizing = blasterId ? await import('./agonizing-blast.js') : null;
      const agonizingBonus =
        agonizing && blasterId
          ? await agonizing.agonizingBlastFor(
              blasterId,
              this.abilityModifier(casterProfile.scores.cha),
            )
          : 0;
      const saveDC = 8 + spellAttackBonus;
      const rawDamageDice = this.damageDiceForLevel(
        spell.damageByLevel,
        spell.level,
        slotLevel ?? undefined,
        casterProfile.level,
      );
      // Lazy, as in prepareAttack: unit tests that mock the database never load it.
      const cantripCasterId =
        spell.level === 0 && spell.saveAbility ? casterData.participant.characterId : null;
      const potentCantrip =
        !!cantripCasterId &&
        hasPotentCantrip(
          await import('../character/subclass-level.js').then(({ subclassLevelOf }) =>
            subclassLevelOf(cantripCasterId, 'Wizard', 'School of Evocation'),
          ),
        );
      const damageType = spell.damageType as DamageType | undefined;
      const effectiveSlotLevel = Math.max(spell.level, slotLevel || spell.level);
      const damageProfile = rawDamageDice ? parseSpellDamageNotation(rawDamageDice) : null;

      const results: AttackResult[] = [];

      // #1233: the points are spent after the slot and before the cast commits. A refusal here
      // throws before commit, so the slot spent above is given back.
      // Empowered Spell pays after the damage roll, and only when a die is rolled again.
      if (metamagic && metamagic.option !== 'empowered') {
        const spentPoints = await spendPoints(metamagic);
        if (!spentPoints.ok) {
          throw new BusinessLogicError(spentPoints.reason, {
            reason: 'metamagic_not_enough_points',
            cost: metamagic.cost,
          });
        }
      }

      spellCommitted = true;
      if (
        spell.attackType &&
        casterData.participant.characterId &&
        (await classLevelOfCharacter(casterData.participant.characterId, 'Barbarian')) > 0
      ) {
        await markTurnAttack(encounterId, casterId, false);
      }
      // #1651: the cast spends a hidden caster's position, hit or miss, once it is committed.
      if (casterHidden) {
        await clearHiddenAttacker(encounterId, casterId);
      }
      // SRD 5.1: one damage roll for every target of the spell. The first target that needs the
      // dice rolls them, and the others read the same faces.
      let sharedDice: number[] | null = null;
      const oneDamageRoll = {
        adjustDamageDice: (faces: number[], sides: number): number[] =>
          (sharedDice ??= empowered.adjustDamageDice?.(faces, sides) ?? faces),
      };
      const rollOnTarget = async (
        targetId: string,
        strike: Strike = { isFirst: true, isFirstAtTarget: true, darts: strikeCount },
      ) => {
        const targetData = allParticipantDataMap.get(targetId);
        if (!targetData) {
          return null;
        }

        const { participant: targetParticipant, stats: targetStats } = targetData;

        const whyNothing = passedOver.get(targetId);
        if (whyNothing) {
          return {
            hit: false,
            targetAC: 0,
            totalAttackRoll: 0,
            finalDamage: 0,
            effectiveResistance: false,
            effectiveVulnerability: false,
            effectiveImmunity: false,
            isCritical: false,
            isNaturalOne: false,
            isNaturalTwenty: false,
            spellName: spell.name,
            healing: { passedOver: whyNothing },
          };
        }

        if (isPlayerCombatHealingSpell(spell)) {
          const roll = rollHealingSpell(
            spell,
            effectiveSlotLevel,
            spellModifier,
            await lifeClericLevel(casterData.participant.characterId),
          );
          const hpResult = await CombatHPService.healDamage(
            targetId,
            encounterId,
            roll.total,
            spell.name,
            userId,
          );
          return {
            hit: true,
            targetAC: 0,
            totalAttackRoll: 0,
            finalDamage: 0,
            targetNewHp: hpResult.newCurrentHp,
            targetIsConscious: hpResult.isConscious,
            targetIsDead: false,
            effectiveResistance: false,
            effectiveVulnerability: false,
            effectiveImmunity: false,
            isCritical: false,
            isNaturalOne: false,
            isNaturalTwenty: false,
            spellName: spell.name,
            healing: {
              dice: roll.dice,
              modifier: roll.modifier,
              rolled: roll.total - roll.disciple,
              ...(roll.disciple ? { disciple: roll.disciple } : {}),
              ...(roll.supreme ? { supreme: true } : {}),
              restored: hpResult.healingApplied,
              ...(hpResult.wasRevived ? { woke: true } : {}),
            },
          };
        }

        // Seated AC plus cover. NULL armor class still falls back to generic 12 (#1871).
        const seatedAc = seatedAcByTarget.get(targetId);
        const fallbackAc = resolveParticipantArmorClass(targetParticipant.armorClass, {
          participantId: targetParticipant.id,
          encounterId,
        });
        const baseAc = seatedAc?.seated ?? fallbackAc;
        const targetAC = seatedAc?.effective ?? fallbackAc;
        const acFacts = {
          targetAC,
          baseAc,
          coverBonus: targetAC - baseAc,
          cover: seatedAc?.cover ?? null,
        };

        // Aggregate resistances using the extracted module. #1654: a raging target resists the three
        // physical types from a spell too (the merge is once per type, so a racial one is kept). Rage
        // only changes physical damage, so only a physical spell reads the Rage mark.
        const targetIsRaging =
          damageType && RAGE_RESISTANCES.includes(damageType) && targetParticipant.characterId
            ? await isRaging(encounterId, targetId)
            : false;
        const defenses = withRageResistances(
          aggregateResistances(targetParticipant, targetStats),
          targetIsRaging,
        );

        // #754: Hex is a no-damage bonus-action curse. The engine acknowledges the cast here;
        // the shared path below spends the slot and claims the bonus action (castingTime is
        // "1 bonus action"), and resolveSpellAttack starts concentration when
        // it returns. The 1d6 necrotic rider is added by later hits, not by this cast.
        if (spell.id === 'hex') {
          return {
            hit: true,
            targetAC: 0,
            totalAttackRoll: 0,
            finalDamage: 0,
            effectiveResistance: false,
            effectiveVulnerability: false,
            effectiveImmunity: false,
            isCritical: false,
            isNaturalOne: false,
            isNaturalTwenty: false,
            autoHit: true,
            spellName: spell.name,
            hexCurse: true,
          };
        }

        // #902: Bless deals no damage of its own. The engine acknowledges the cast on each
        // chosen creature; the shared path below spends the slot and claims the action, and
        // resolveSpellAttack starts concentration when it returns. The +1d4 is applied by
        // the roll paths (blessDieFor) for as long as that concentration holds.
        if (isPlayerCombatBuffSpell(spell)) {
          return {
            hit: true,
            targetAC: 0,
            totalAttackRoll: 0,
            finalDamage: 0,
            effectiveResistance: false,
            effectiveVulnerability: false,
            effectiveImmunity: false,
            isCritical: false,
            isNaturalOne: false,
            isNaturalTwenty: false,
            autoHit: true,
            spellName: spell.name,
            blessed: true,
          };
        }

        // #902: a self cast resolves on the caster alone — prepareSpellCast clamped the
        // targets to the caster. No roll and no damage. The note is the fact that the player and
        // the DM get: what the spell reveals or grants (#2271).
        if (isSelfCastSpell(spell)) {
          return {
            hit: true,
            targetAC: 0,
            totalAttackRoll: 0,
            finalDamage: 0,
            effectiveResistance: false,
            effectiveVulnerability: false,
            effectiveImmunity: false,
            isCritical: false,
            isNaturalOne: false,
            isNaturalTwenty: false,
            autoHit: true,
            spellName: spell.name,
            selfCast: true,
            utilityCast: true,
            ...(usesBonusAction ? { bonusActionCast: true } : {}),
            spellNote: selfSpellNote(spell.id),
          };
        }

        // #715: a utility spell (Mage Armor) has no attack and no damage. The shared
        // path above already claimed the action and, when the spell has a level, the slot.
        // Concentration starts on return when the spell requires it. Nothing is wounded.
        if (isPlayerCombatUtilitySpell(spell)) {
          if (spell.id === 'mage-armor' && targetParticipant.characterId) {
            const { applyMageArmor, MAGE_ARMOR_ARMORED_LINE } =
              await import('../character/character-armor-class.js');
            if (!(await applyMageArmor(targetParticipant.characterId))) {
              throw new BusinessLogicError(MAGE_ARMOR_ARMORED_LINE);
            }
          }
          return {
            hit: true,
            targetAC: 0,
            totalAttackRoll: 0,
            finalDamage: 0,
            effectiveResistance: false,
            effectiveVulnerability: false,
            effectiveImmunity: false,
            isCritical: false,
            isNaturalOne: false,
            isNaturalTwenty: false,
            spellName: spell.name,
            utilityCast: true,
            ...(usesBonusAction ? { bonusActionCast: true } : {}),
          };
        }

        if (spell.id === 'magic-missile') {
          if (!damageProfile || !damageType) {
            throw new BusinessLogicError(`Spell refused: ${spell.name} has no damage profile`, {
              reason: 'unresolved_spell',
              spell: spell.name,
            });
          }
          const damageCalc = calculateDamage({
            ...damageOfDarts(damageProfile, strike.darts),
            ...empowered,
            damageType,
            isCritical: false,
            resistances: defenses.resistances,
            vulnerabilities: defenses.vulnerabilities,
            immunities: defenses.immunities,
          });
          try {
            const hpResult = await CombatHPService.applyDamage(
              targetId,
              encounterId,
              {
                damageAmount: damageCalc.finalDamage,
                damageType,
                sourceParticipantId: casterId,
                sourceDescription: spell.name,
                ignoreResistances: true,
                ignoreImmunities: true,
              },
              userId,
              targetParticipant,
            );
            const attackResult: AttackResult = {
              hit: true,
              ...acFacts,
              totalAttackRoll: 0,
              damage: damageCalc.baseDamage,
              damageType,
              ...damageRollFields([damageCalc.roll], damageCalc.finalDamage, hpResult.damageDealt),
              damageBeforeResistances: damageCalc.damageBeforeResistances,
              effectiveResistance: damageCalc.effectiveResistance,
              effectiveVulnerability: damageCalc.effectiveVulnerability,
              effectiveImmunity: damageCalc.effectiveImmunity,
              finalDamage: hpResult.damageDealt ?? damageCalc.finalDamage,
              targetNewHp: hpResult.newCurrentHp,
              targetIsConscious: hpResult.isConscious,
              targetIsDead: hpResult.isDead,
              ...deathSaveFailureFields(hpResult, targetParticipant.participantType),
              targetCondition: healthConditionForCombat(
                hpResult.newCurrentHp,
                targetParticipant.maxHp,
                hpResult.isConscious,
                hpResult.isDead,
              ),
              isCritical: false,
              isNaturalOne: false,
              isNaturalTwenty: false,
              autoHit: true,
              spellName: spell.name,
            };
            const transcriptLines = await markPlayerDamageProvocation({
              encounterId,
              source: casterData.participant,
              target: targetParticipant,
              damage: attackResult.finalDamage,
            });
            // #709: a concentrating target that took damage rolls its CON save now (2014).
            const { lines: concentrationLines, concentration } =
              await checkTargetConcentrationAfterHit({
                target: targetParticipant,
                damageDealt: attackResult.finalDamage,
                targetIsConscious: attackResult.targetIsConscious,
                targetIsDead: attackResult.targetIsDead,
                sessionId: casterData.participant.encounter?.sessionId,
              });
            // #1635: Relentless Endurance kept the target up at 1 HP; the engine says so.
            if (hpResult.relentlessEnduranceLine)
              transcriptLines.push(hpResult.relentlessEnduranceLine);
            transcriptLines.push(...concentrationLines);
            return {
              ...attackResult,
              ...(concentration ? { concentration } : {}),
              ...(transcriptLines.length ? { transcriptLines } : {}),
              ...(hpResult.darkOnesBlessingLine
                ? { featureLine: hpResult.darkOnesBlessingLine }
                : {}),
            };
          } catch (error) {
            logger.error({ msg: 'Failed to apply Magic Missile damage to HP', error });
            throw new InternalServerError('Magic Missile resolved but damage application failed', {
              error,
            });
          }
        } else if (spell.attackType) {
          // Spell attack roll
          const seenRules = spellRules.get(targetId);
          const marks = nextAttackByTarget.get(targetId);
          // The first beam gives a hidden caster's position away (#1651), and one attack roll uses
          // up what Guiding Bolt or Vicious Mockery left (#2271).
          const attackRules =
            seenRules &&
            withoutSpentSources(seenRules, [
              ...(strike.isFirst ? [] : ['hidden', marks?.disadvantage ?? null]),
              ...(strike.isFirstAtTarget ? [] : [marks?.advantage ?? null]),
            ]);
          if (marks?.advantage || marks?.disadvantage) {
            await clearNextAttackMarks(encounterId, casterId, targetId);
          }
          // The player's die is the first beam's. The engine rolls the others.
          // Both dice when two were rolled, so the log can show them (#263 CB-028).
          // A player-supplied die without its pair is the single kept face from the popup.
          const spellPair: D20Dice =
            strike.isFirst && isProvidedD20(d20)
              ? { kept: d20 as number, other: providedDroppedD20(d20, d20Rolls) }
              : await this.rollHeroD20(
                  casterData.participant,
                  attackRules?.advantage,
                  attackRules?.disadvantage,
                );
          const attackRoll = spellPair.kept;
          const spellBothDice =
            spellPair.other === undefined
              ? undefined
              : ([spellPair.kept, spellPair.other] as [number, number]);
          // #902: a blessed caster adds Bless's 1d4 to the spell attack roll.
          const spellBlessDie = await this.blessDieFor(casterData.participant);
          const spellBaneDie = isUnderMinusDie(spellEffects, casterId) ? rollDie(4) : 0;
          const hitCheckResult = checkHit({
            attackRoll,
            attackBonus: spellAttackBonus,
            targetAC,
            blessDie: spellBlessDie,
            baneDie: spellBaneDie,
          });

          const isHit = hitCheckResult.hit;
          if (!isHit && spell.missDamage !== 'half') {
            return {
              hit: false,
              d20: attackRoll,
              ...(spellBothDice ? { d20Rolls: spellBothDice } : {}),
              advantage: attackRules?.advantage,
              disadvantage: attackRules?.disadvantage,
              attackBonus: spellAttackBonus,
              ...(spellBlessDie > 0 ? { blessDie: spellBlessDie } : {}),
              ...(spellBaneDie > 0 ? { baneDie: spellBaneDie } : {}),
              ...acFacts,
              totalAttackRoll: hitCheckResult.totalAttackRoll,
              effectiveResistance: false,
              effectiveVulnerability: false,
              effectiveImmunity: false,
              finalDamage: 0,
              isCritical: false,
              isNaturalOne: hitCheckResult.isNaturalOne,
              isNaturalTwenty: hitCheckResult.isNaturalTwenty,
              spellName: spell.name,
              ...(spellPair.again ? { featureLine: `${LUCKY_WORDS}.` } : {}),
            };
          }

          // A hit, or a miss of a spell that then does half its damage (Acid Arrow)
          if (damageProfile && damageType) {
            // D&D 5E: Paralyzed/unconscious targets within 5ft = auto-crit
            const targetConditionsForTarget = await getActiveConditionNames(targetId);
            const autoCrit = checkAutoCrit(
              targetConditionsForTarget,
              spell.attackType === 'melee' ? 5 : Number.POSITIVE_INFINITY,
            );
            const spellIsCrit = isHit && (hitCheckResult.isCritical || autoCrit);
            const spellCritReason = autoCritReason(
              targetConditionsForTarget,
              attackRoll,
              spellIsCrit,
            );

            const damageCalc = calculateDamage({
              ...damageProfile,
              damageBonus: damageProfile.damageBonus + agonizingBonus,
              ...empowered,
              damageType,
              isCritical: spellIsCrit,
              resistances: defenses.resistances,
              vulnerabilities: defenses.vulnerabilities,
              immunities: defenses.immunities,
            });

            // #754: Hex adds 1d6 necrotic to a spell-attack hit on its cursed target.
            const hex = isHit
              ? await this.hexRiderDamage(
                  casterData.participant.characterId,
                  targetId,
                  defenses,
                  spellIsCrit,
                )
              : null;
            const hexDamage = hex?.damage ?? 0;
            const totalDamage = isHit
              ? damageCalc.finalDamage + hexDamage
              : Math.floor(damageCalc.finalDamage / 2);
            const spellRoll =
              isHit || !damageCalc.roll
                ? damageCalc.roll
                : {
                    ...damageCalc.roll,
                    changes: [...(damageCalc.roll.changes ?? []), 'halved by the miss'],
                  };

            // Apply damage to target HP
            try {
              // 🛡️ Sentinel: Pass userId to applyDamage to maintain atomic ownership verification chain.
              const hpResult = await CombatHPService.applyDamage(
                targetId,
                encounterId,
                {
                  damageAmount: totalDamage,
                  damageType,
                  sourceParticipantId: casterId,
                  sourceDescription: spell.name,
                  ignoreResistances: true, // Already applied in damage calculation
                  ignoreImmunities: true, // Already applied in damage calculation
                  isCriticalHit: spellIsCrit,
                  knockout:
                    input.knockout === true &&
                    casterData.participant.participantType === 'player' &&
                    spell.attackType === 'melee',
                },
                userId,
                targetParticipant,
              );

              const attackResult: HexAttackResult = {
                hit: isHit,
                d20: attackRoll,
                ...(spellBothDice ? { d20Rolls: spellBothDice } : {}),
                advantage: attackRules?.advantage,
                disadvantage: attackRules?.disadvantage,
                attackBonus: spellAttackBonus,
                ...acFacts,
                totalAttackRoll: hitCheckResult.totalAttackRoll,
                damage: damageCalc.baseDamage,
                damageType,
                ...damageRollFields([spellRoll, hex?.roll], totalDamage, hpResult.damageDealt),
                damageBeforeResistances: damageCalc.damageBeforeResistances,
                effectiveResistance: damageCalc.effectiveResistance,
                effectiveVulnerability: damageCalc.effectiveVulnerability,
                effectiveImmunity: damageCalc.effectiveImmunity,
                finalDamage: hpResult.damageDealt ?? totalDamage,
                ...(hexDamage > 0 ? { hexDamage } : {}),
                ...(spellBlessDie > 0 ? { blessDie: spellBlessDie } : {}),
                ...(spellBaneDie > 0 ? { baneDie: spellBaneDie } : {}),
                targetNewHp: hpResult.newCurrentHp,
                targetIsConscious: hpResult.isConscious,
                targetIsDead: hpResult.isDead,
                ...deathSaveFailureFields(hpResult, targetParticipant.participantType),
                targetCondition: healthConditionForCombat(
                  hpResult.newCurrentHp,
                  targetParticipant.maxHp,
                  hpResult.isConscious,
                  hpResult.isDead,
                ),
                isCritical: spellIsCrit,
                ...(spellCritReason ? { autoCritReason: spellCritReason } : {}),
                isNaturalOne: hitCheckResult.isNaturalOne,
                isNaturalTwenty: hitCheckResult.isNaturalTwenty,
                spellName: spell.name,
                ...agonizing?.agonizingBlastParts(damageCalc, agonizingBonus, hexDamage),
              };
              const transcriptLines = await markPlayerDamageProvocation({
                encounterId,
                source: casterData.participant,
                target: targetParticipant,
                damage: attackResult.finalDamage,
              });
              // #709: a concentrating target that took damage rolls its CON save now (2014).
              const { lines: concentrationLines, concentration } =
                await checkTargetConcentrationAfterHit({
                  target: targetParticipant,
                  damageDealt: attackResult.finalDamage,
                  targetIsConscious: attackResult.targetIsConscious,
                  targetIsDead: attackResult.targetIsDead,
                  sessionId: casterData.participant.encounter?.sessionId,
                });
              // #1635: Relentless Endurance kept the target up at 1 HP; the engine says so.
              if (hpResult.relentlessEnduranceLine)
                transcriptLines.push(hpResult.relentlessEnduranceLine);
              transcriptLines.push(...concentrationLines);
              const featureLine = [
                ...(spellPair.again ? [`${LUCKY_WORDS}.`] : []),
                ...(hpResult.darkOnesBlessingLine ? [hpResult.darkOnesBlessingLine] : []),
              ].join(' ');
              return {
                ...attackResult,
                ...(concentration ? { concentration } : {}),
                ...(transcriptLines.length ? { transcriptLines } : {}),
                ...(featureLine ? { featureLine } : {}),
              };
            } catch (error) {
              logger.error({ msg: 'Failed to apply spell attack damage to HP', error });
              throw new InternalServerError(
                'Spell attack succeeded but damage application failed',
                {
                  error,
                },
              );
            }
          }
        } else if (spell.saveAbility) {
          // Saving throw spell
          const isWeak = isOfType(targetParticipant.creatureType, spell.weakTypes);
          const hasTypeDisadvantage =
            isWeak || isOfType(targetParticipant.creatureType, spell.saveDisadvantageTypes);
          const ability = spell.saveAbility.toLowerCase();
          const namedAbility = (
            {
              str: 'strength',
              dex: 'dexterity',
              con: 'constitution',
              int: 'intelligence',
              wis: 'wisdom',
              cha: 'charisma',
            } as Record<string, string>
          )[ability];
          const targetCharacterId = targetParticipant.characterId;
          const save: { bonus: number; advantage: boolean; words?: string } = targetCharacterId
            ? // Lazy, as in prepareAttack: unit tests that mock the database never load it.
              await import('./hero-save.js').then(({ heroSave }) =>
                heroSave(targetCharacterId, ability, { encounterId, participantId: targetId }, [
                  'spell',
                  ...(damageType === 'poison' ? (['poison'] as const) : []),
                ]),
              )
            : {
                bonus: saveBonusOf(await getParticipantAbilityProfile(targetParticipant), ability),
                advantage: false,
              };
          // #902: the saving creature adds Bless's 1d4 when a live Bless covers it.
          const saveBlessDie = await this.blessDieFor(targetParticipant);
          const saveBaneDie = isUnderMinusDie(spellEffects, targetId) ? rollDie(4) : 0;
          const under = saveUnderConditions(await getActiveConditionNames(targetId), ability);
          const cover = seatedAcByTarget.get(targetId)?.cover;
          const coverBonus = ability === 'dex' && !spell.ignoresCover ? coverBonusOf(cover) : 0;
          const saveDice = await rollSavingThrowDice(
            encounterId,
            targetId,
            ability,
            targetId === heightenedTargetId || hasTypeDisadvantage || !!under.disadvantage,
            save.advantage,
          );
          const saveWords = [
            save.words,
            spell.saveDisadvantageTypes && hasTypeDisadvantage ? 'disadvantage: a construct' : null,
            ...saveDiceWords(saveDice),
            coverBonus ? `${cover === 1 ? 'half' : 'three-quarters'} cover +${coverBonus}` : null,
          ].filter(Boolean);
          const conditionWords = saveConditionWords(under, saveBaneDie);
          const saveRoll = saveDice.kept + save.bonus + coverBonus + saveBlessDie - saveBaneDie;
          const savedSuccessfully = !under.autoFail && saveRoll >= saveDC;

          const halfOnSave = spell.saveSuccess === 'half' || potentCantrip;

          if (damageProfile && damageType) {
            const damageCalc = calculateDamage({
              ...damageProfile,
              // A save that leaves no damage leaves nothing to roll again, and no point to pay.
              ...(isWeak
                ? { adjustDamageDice: (faces: number[], sides: number) => faces.map(() => sides) }
                : savedSuccessfully && !halfOnSave
                  ? {}
                  : oneDamageRoll),
              damageType,
              isCritical: false, // Spells with saves don't crit
              resistances: defenses.resistances,
              vulnerabilities: defenses.vulnerabilities,
              immunities: defenses.immunities,
            });

            // Half damage on successful save
            const finalDamage = savedSuccessfully
              ? halfOnSave
                ? Math.floor(damageCalc.finalDamage / 2)
                : 0
              : damageCalc.finalDamage;

            // Apply damage to target HP
            try {
              // 🛡️ Sentinel: Pass userId to applyDamage to maintain atomic ownership verification chain.
              const hpResult = await CombatHPService.applyDamage(
                targetId,
                encounterId,
                {
                  damageAmount: finalDamage,
                  damageType,
                  sourceParticipantId: casterId,
                  sourceDescription: spell.name,
                  ignoreResistances: true, // Already applied in damage calculation
                  ignoreImmunities: true, // Already applied in damage calculation
                  // #810: a mook that saves does not drop on the halved damage.
                  saveSucceeded: savedSuccessfully,
                },
                userId,
                targetParticipant,
              );

              const saveResult: AttackResult = {
                hit: !savedSuccessfully,
                targetAC: 0, // Not applicable for saves
                totalAttackRoll: saveRoll ?? 0,
                damage: damageCalc.baseDamage,
                damageType,
                // A save that stops all the damage leaves no dice to add up.
                ...(finalDamage > 0 && damageCalc.roll
                  ? damageRollFields(
                      [
                        savedSuccessfully
                          ? {
                              ...damageCalc.roll,
                              changes: [...(damageCalc.roll.changes ?? []), 'halved by the save'],
                            }
                          : damageCalc.roll,
                      ],
                      finalDamage,
                      hpResult.damageDealt,
                    )
                  : {}),
                damageBeforeResistances: damageCalc.damageBeforeResistances,
                effectiveResistance: damageCalc.effectiveResistance,
                effectiveVulnerability: damageCalc.effectiveVulnerability,
                effectiveImmunity: damageCalc.effectiveImmunity,
                finalDamage: hpResult.damageDealt ?? finalDamage,
                targetNewHp: hpResult.newCurrentHp,
                targetIsConscious: hpResult.isConscious,
                targetIsDead: hpResult.isDead,
                ...deathSaveFailureFields(hpResult, targetParticipant.participantType),
                targetCondition: healthConditionForCombat(
                  hpResult.newCurrentHp,
                  targetParticipant.maxHp,
                  hpResult.isConscious,
                  hpResult.isDead,
                ),
                isCritical: false,
                isNaturalOne: false,
                isNaturalTwenty: false,
                spellName: spell.name,
                saveAbility: namedAbility,
                saveRoll,
                ...(saveBlessDie > 0 ? { blessDie: saveBlessDie } : {}),
                ...(saveWords.length ? { saveFeatures: saveWords.join(', ') } : {}),
                ...(conditionWords ? { saveConditions: conditionWords } : {}),
                saveDC,
                saved: savedSuccessfully,
              };
              const transcriptLines = await markPlayerDamageProvocation({
                encounterId,
                source: casterData.participant,
                target: targetParticipant,
                damage: saveResult.finalDamage,
              });
              // #709: a concentrating target that took damage rolls its CON save now (2014).
              const { lines: concentrationLines, concentration } =
                await checkTargetConcentrationAfterHit({
                  target: targetParticipant,
                  damageDealt: saveResult.finalDamage,
                  targetIsConscious: saveResult.targetIsConscious,
                  targetIsDead: saveResult.targetIsDead,
                  sessionId: casterData.participant.encounter?.sessionId,
                });
              // #1635: Relentless Endurance kept the target up at 1 HP; the engine says so.
              if (hpResult.relentlessEnduranceLine)
                transcriptLines.push(hpResult.relentlessEnduranceLine);
              transcriptLines.push(...concentrationLines);
              const featureLine = [
                ...(potentCantrip && savedSuccessfully && finalDamage > 0
                  ? [`Half damage on a save (${POTENT_CANTRIP}).`]
                  : []),
                ...(hpResult.darkOnesBlessingLine ? [hpResult.darkOnesBlessingLine] : []),
              ].join(' ');
              return {
                ...saveResult,
                ...(concentration ? { concentration } : {}),
                ...(transcriptLines.length ? { transcriptLines } : {}),
                ...(featureLine ? { featureLine } : {}),
              };
            } catch (error) {
              logger.error({ msg: 'Failed to apply spell save damage to HP', error });
              throw new InternalServerError('Spell save resolved but damage application failed', {
                error,
              });
            }
          }
        }
        throw new BusinessLogicError(`Spell refused: ${spell.name} produced no combat result`, {
          reason: 'unresolved_spell',
          spell: spell.name,
        });
      };

      /** The dice of the spell, and then what the spell does beside its damage (#2271). */
      const resolveOnTarget = async (targetId: string, strike?: Strike) => {
        const result = await rollOnTarget(targetId, strike);
        if (!result || !spell.rider) return result;
        const spellNote = await applySpellRider({
          spell,
          result,
          encounterId,
          casterId,
          casterName: casterData.participant.name ?? 'The caster',
          targetId,
          targetName: allParticipantDataMap.get(targetId)?.participant.name ?? 'The target',
          userId,
        });
        return spellNote ? { ...result, spellNote } : result;
      };

      /** Magic Missile: the darts strike together, so each target takes its share in one roll. */
      const resolveDarts = async (): Promise<AttackResult[]> => {
        const dartTargetIds = [...new Set(targetIds)];
        const shares = strikeShares(strikeCount, dartTargetIds.length);
        const joined: AttackResult[] = [];
        for (const [index, targetId] of dartTargetIds.entries()) {
          const result = await resolveOnTarget(targetId, {
            isFirst: true,
            isFirstAtTarget: true,
            darts: shares[index],
          });
          if (!result) continue;
          joined.push(
            dartTargetIds.length > 1
              ? { ...result, strikeLabel: strikeShareLabel(spell, shares[index]) }
              : result,
          );
        }
        return joined;
      };

      /**
       * One attack roll, or the beams of Eldritch Blast one after the other: each beam sees what the
       * one before it did. A beam whose target is down goes to another named target that is not.
       */
      const resolveAttackRolls = async (): Promise<AttackResult[]> => {
        const strikes = new Map([...new Set(targetIds)].map((id) => [id, [] as AttackResult[]]));
        const planned = plannedStrikeTargets(strikeCount, [...strikes.keys()]);
        const stands = (id: string): boolean => !isDown(strikes.get(id)?.at(-1));
        for (const [index, plannedId] of planned.entries()) {
          const targetId = [plannedId, ...planned.slice(index), ...planned].find(stands);
          if (!targetId) {
            const last = [...strikes.values()].flat().find((each) => each.strikeIndex === index);
            if (last) {
              last.spellNote = [last.spellNote, unusedStrikesNote(spell, strikeCount - index)]
                .filter(Boolean)
                .join(' ');
            }
            break;
          }
          const own = strikes.get(targetId)!;
          if (own.length) await refreshTarget(targetId);
          const result = await resolveOnTarget(targetId, {
            isFirst: index === 0,
            isFirstAtTarget: own.length === 0,
            darts: 1,
          });
          if (!result) continue;
          own.push(
            strikeCount > 1
              ? {
                  ...result,
                  strikeIndex: index + 1,
                  strikeLabel: strikeLabel(spell, index + 1, strikeCount),
                }
              : result,
          );
        }
        return [...strikes.values()].filter((own) => own.length).map(joinStrikes);
      };
      const refreshTarget = async (targetId: string): Promise<void> => {
        const fresh = (await getParticipantsWithStatsBatch([targetId], encounterId, userId)).get(
          targetId,
        );
        if (fresh) allParticipantDataMap.set(targetId, fresh);
      };

      /** Thunderwave's push, after every save is rolled. The farthest go first, so they make room. */
      const pushFailedTargets = async (landed: AttackResult[]): Promise<void> => {
        const distanceOf = (id: string): number => prepared.distanceByTarget.get(id) ?? 0;
        const pushed = landed
          .map((result, index) => ({ result, targetId: targetIds[index] }))
          .filter(({ result }) => result.saved === false && !result.targetIsDead)
          .sort((left, right) => distanceOf(right.targetId) - distanceOf(left.targetId));
        const { pushOnBoard } = await import('./push-on-board.js');
        for (const { result, targetId } of pushed) {
          const name = allParticipantDataMap.get(targetId)?.participant.name ?? 'The target';
          const feet = await pushOnBoard(
            casterData.participant.encounter.sessionId,
            casterId,
            targetId,
            spell.forcedMove!.distanceFeet,
          );
          result.spellNote = feet
            ? `${name} is pushed ${feet} feet away.`
            : `${name} does not move: the space behind is blocked.`;
        }
      };

      const effect = fightEffectSpell(spell.id);
      const castEffect = async (table: FightEffectSpell): Promise<AttackResult[]> => {
        const { castFightEffect } = await import('./spell-effects.js');
        const { encounter } = casterData.participant;
        const board = input.areaOrigin && (await loadActiveTacticalMap(encounter.sessionId));
        const cells =
          board && spell.areaOfEffect && input.areaOrigin
            ? (await import('../../tactical/aoe.js')).calculateAoECast(
                board,
                casterId,
                spell.areaOfEffect,
                input.areaOrigin,
                null,
              ).geometry.cells
            : [];
        return castFightEffect({
          cells,
          effect: table,
          spellLevel: spell.level,
          slotLevel: effectiveSlotLevel,
          encounterId,
          round: encounter.currentRound,
          sessionId: encounter.sessionId,
          casterId,
          casterCharacterId: casterData.participant.characterId as string,
          concentration: spell.concentration,
          saveDc: saveDC,
          targets: targetIds.map((id) => {
            const cover = seatedAcByTarget.get(id)?.cover;
            const amount = coverBonusOf(cover);
            return {
              creature: allParticipantDataMap.get(id)!.participant,
              unaffected: prepared.unaffected.get(id) ?? null,
              cover: amount
                ? { amount, words: `${cover === 1 ? 'half' : 'three-quarters'} cover +${amount}` }
                : null,
            };
          }),
          heightenedTargetId,
          option: input.spellOption as CommandWord | undefined,
        });
      };

      const resolutionResults = effect
        ? await castEffect(effect)
        : spell.attackType
          ? await resolveAttackRolls()
          : spell.strikesByLevel
            ? await resolveDarts()
            : await Promise.all(
                (spell.damage ? [...new Set(targetIds)] : targetIds).map((targetId) =>
                  resolveOnTarget(targetId),
                ),
              );
      resolutionResults.forEach((res) => {
        if (res) results.push(res);
      });
      if (spell.forcedMove) await pushFailedTargets(results);
      if (metamagic?.option === 'empowered' && empoweredDice.rerolled > 0) {
        // The damage is already dealt, so a spend that fails here is a race and only gets logged.
        const spentPoints = await spendPoints(metamagic);
        if (!spentPoints.ok) logger.warn({ msg: 'COMBAT_EMPOWERED_SPEND_FAILED', casterId });
      }
      if (metamagic && results[0]) {
        results[0].metamagicLine = metamagicLine(metamagic.option, {
          reachFeet: prepared.spellRange,
          heightenedTarget: heightenedTargetId
            ? (allParticipantDataMap.get(heightenedTargetId)?.participant.name ?? 'the target')
            : '',
          rerolledDice: empoweredDice.rerolled,
        });
      }
      if (isPlayerCombatHealingSpell(spell)) {
        const blessed = blessedHealerHitPoints(
          await lifeClericLevel(casterData.participant.characterId),
          effectiveSlotLevel,
        );
        const other = results.find(
          ({ healing }, index) =>
            targetIds[index] !== casterId &&
            healing &&
            'restored' in healing &&
            healing.restored > 0,
        );
        if (blessed && other?.healing && 'restored' in other.healing) {
          const own = await CombatHPService.healDamage(
            casterId,
            encounterId,
            blessed,
            BLESSED_HEALER,
            userId,
          );
          if (own.healingApplied > 0) {
            other.healing.blessedHealer = {
              name: casterData.participant.name,
              restored: own.healingApplied,
              newHp: own.newCurrentHp,
            };
            const ownResult = results[targetIds.indexOf(casterId)];
            if (ownResult) ownResult.targetNewHp = own.newCurrentHp;
          }
        }
      }

      return { results };
    }).catch(async (error: unknown) => {
      // #1287: the claim is released on throw (runOrReleaseClaim). Give the slot back only when
      // nothing committed; the original error is what the caller sees, even if the refund fails.
      if (spentSlot && !spellCommitted) {
        try {
          await SpellSlotsService.refundSpellSlot(spentSlot, userId);
        } catch (refundError) {
          logger.error({
            msg: 'COMBAT_SPELL_SLOT_REFUND_FAILED',
            casterId,
            spell: spell.name,
            refundError,
          });
        }
      }
      throw error;
    });
    if (casterData.participant.characterId) {
      await markSpellThisTurn(encounterId, casterId, spell, usesBonusAction);
    }
    // #709: a successfully cast concentration spell starts concentration (2014).
    // Hex tracks one cursed creature, while Bless tracks its recipients.
    // Vampiric Touch has no second touch in a fight yet, so it holds no concentration (#2271).
    // A spell that put nothing on anybody holds no concentration either, but it ended the one before.
    const casterCharacterId = casterData.participant.characterId;
    const isSpent =
      !!fightEffectSpell(spell.id) &&
      spell.concentration &&
      !!casterCharacterId &&
      !(await (
        await import('./spell-effects.js')
      ).holdsFightEffect(encounterId, casterCharacterId));
    if (isSpent) {
      const { dropConcentration } = await import('./concentration-service.js');
      await dropConcentration(casterCharacterId);
    }
    await maybeStartConcentrationOnCast(
      resolution,
      spell.rider === 'drain-half' || isSpent ? { ...spell, concentration: false } : spell,
      casterData.participant.characterId,
      isPlayerCombatBuffSpell(spell) ? targetIds : (targetIds[0] ?? null),
    );
    // #2271: the cast of Expeditious Retreat is a Dash too.
    if (spell.id === EXPEDITIOUS_RETREAT.id) {
      const { grantTacticalDash } = await import('./tactical-combat-lifecycle.js');
      await grantTacticalDash(casterData.participant.encounter.sessionId, casterId);
    }
    return resolution;
  }

  /**
   * Create a weapon attack for a character
   * Delegates to data-access module.
   */
  async createWeaponAttack(input: CreateWeaponAttackInput, userId: string): Promise<WeaponAttack> {
    return createWeaponAttack(input, userId);
  }

  /**
   * Get all weapon attacks for a character
   * Delegates to data-access module.
   */
  async getCharacterWeapons(characterId: string, userId: string): Promise<WeaponAttack[]> {
    return getCharacterWeapons(characterId, userId);
  }

  /**
   * Get a specific weapon attack
   * Delegates to data-access module.
   */
  async getWeaponAttack(weaponId: string, userId: string): Promise<WeaponAttack | null> {
    return getWeaponAttack(weaponId, userId);
  }

  /**
   * Fetch multiple creature statistics in a single batch query.
   * Delegates to data-access module.
   */
  async getCreatureStatsBatch(
    creatureIds: string[],
    userId: string,
  ): Promise<Map<string, CreatureStats>> {
    return getCreatureStatsBatch(creatureIds, userId);
  }

  /**
   * Get creature stats (AC, resistances, etc.)
   * Delegates to data-access module.
   */
  async getCreatureStats(creatureId: string, userId: string): Promise<CreatureStats | null> {
    return getCreatureStats(creatureId, userId);
  }

  /**
   * Fetch participant with their base creature stats.
   * Delegates to data-access module.
   */
  async getParticipantWithStats(
    participantId: string,
    encounterId: string,
    userId: string,
  ): Promise<{ participant: any; stats: CreatureStats | null } | null> {
    return getParticipantWithStats(participantId, encounterId, userId);
  }

  /**
   * Batch fetch multiple participants with their base creature stats.
   * Delegates to data-access module.
   */
  async getParticipantsWithStatsBatch(
    participantIds: string[],
    encounterId: string,
    userId: string,
  ): Promise<Map<string, { participant: any; stats: CreatureStats | null }>> {
    return getParticipantsWithStatsBatch(participantIds, encounterId, userId);
  }

  /**
   * D&D 5E Auto-Crit Detection
   * Delegates to hit-check module.
   */
  checkAutoCrit(targetConditions?: string[], distanceInFeet?: number): boolean {
    return checkAutoCrit(targetConditions, distanceInFeet);
  }
}

// Export singleton instance
export const combatAttackService = new CombatAttackService();
