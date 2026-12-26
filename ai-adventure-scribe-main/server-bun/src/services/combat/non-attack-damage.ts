/**
 * Damage that is not an attack roll: a hazard, a trap, a DM-resolved blow, a client-computed
 * `damage_taken` roll (#2518, run D8 / #2622).
 *
 * Every writer that can bring a player to 0 HP goes through ONE dying transition. During a live
 * encounter that transition is `CombatHPService.applyDamage` (damage rules, the dying state, the
 * participant row and the character sheet in one transaction). Outside a fight it is
 * `CharacterVitalsService.applyDamage`, which uses the same rules. Both paths return the same
 * engine lines so the player reads, and the DM is told, what the engine did.
 */
import { and, desc, eq } from 'drizzle-orm';

import { db } from '../../../../db/client';
import {
  characters,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
} from '../../../../db/schema/index';
import { describeDamageAtZeroHp, describeInstantDeath } from '../../../../shared/death-save-lines';
import { racialTraitsOf } from '../../../../shared/racial-traits';
import { CharacterVitalsService, type CharacterVitals } from '../character-vitals-service.js';
import { CombatHPService } from '../combat-hp-service.js';
import {
  checkConcentrationOnDamage,
  describeConcentrationBroken,
  describeConcentrationMaintained,
  type ConcentrationCheckResult,
} from './concentration-service.js';
import { describeGoingDown } from './death-saves-service.js';
import { instantDeathOutcome } from './hp-mechanics.js';
import {
  showTargetNumbersForCharacter,
  showTargetNumbersForSession,
} from './session-target-numbers.js';
import { recordDmTacticalFact } from './tactical-action-service.js';

import type { DamageType } from '../../types/combat.js';

export interface NonAttackDamageResult {
  vitals: CharacterVitals;
  /** Player-visible engine lines, in order. The DM receives the same sentences as tactical facts. */
  engineLines: string[];
  /** The concentration outcome for this hit, when the character was concentrating. */
  concentration?: ConcentrationCheckResult;
}

interface LiveParticipant {
  participantId: string;
  encounterId: string;
  sessionId: string;
  name: string | null;
  currentHp: number;
}

/** The character's seat in an encounter that is still running, if it has one. */
export async function findLiveParticipant(characterId: string): Promise<LiveParticipant | null> {
  const [row] = await db
    .select({
      participantId: combatParticipants.id,
      encounterId: combatParticipants.encounterId,
      sessionId: combatEncounters.sessionId,
      name: combatParticipants.name,
      currentHp: combatParticipantStatus.currentHp,
    })
    .from(combatParticipants)
    .innerJoin(combatEncounters, eq(combatEncounters.id, combatParticipants.encounterId))
    .innerJoin(
      combatParticipantStatus,
      eq(combatParticipantStatus.participantId, combatParticipants.id),
    )
    .where(
      and(
        eq(combatParticipants.characterId, characterId),
        eq(combatParticipants.isActive, true),
        eq(combatEncounters.status, 'active'),
      ),
    )
    .orderBy(desc(combatParticipants.createdAt))
    .limit(1);
  return row ?? null;
}

interface TransitionFacts {
  droppedToZero: boolean;
  instantDeath: boolean;
  failuresAdded: number;
  failures: number;
  /** Damage that remained after 0 HP, and the maximum it is judged against (#2640). */
  overflow?: number;
  hpMax?: number;
}

/** The engine sentences for what one piece of damage did to a player, most important first. */
export function nonAttackDamageLines(name: string, facts: TransitionFacts): string[] {
  if (facts.instantDeath) {
    return [describeInstantDeath(name, { overflow: facts.overflow, hpMax: facts.hpMax })];
  }
  if (facts.failuresAdded > 0) {
    return [describeDamageAtZeroHp(name, facts.failuresAdded, facts.failures)];
  }
  if (facts.droppedToZero) {
    return [describeGoingDown(name, { overflow: facts.overflow, hpMax: facts.hpMax })];
  }
  return [];
}

/** #2327: out of a fight no participant row carries the resistances, so the hero's race is read here. */
async function resistedByHero(
  characterId: string,
  amount: number,
  damageType: DamageType,
): Promise<number> {
  const [hero] = await db
    .select({ race: characters.race, subrace: characters.subrace })
    .from(characters)
    .where(eq(characters.id, characterId))
    .limit(1);
  const { immunities, resistances } = racialTraitsOf(hero?.race, hero?.subrace);
  if (immunities.some((defense) => defense.damageType === damageType)) return 0;
  return resistances.some((defense) => defense.damageType === damageType)
    ? Math.floor(amount / 2)
    : amount;
}

/**
 * Apply `amount` damage to a character from a source that is not an attack. In a live encounter
 * the participant row is the one written (and mirrored to the sheet); out of a fight the sheet is.
 */
export async function applyNonAttackDamage(
  characterId: string,
  userId: string,
  amount: number,
  sourceDescription = 'non-attack damage',
  options: {
    critical?: boolean;
    damageType?: DamageType;
    /** Test hook: pins the d20 for the concentration save. Production omits it. */
    concentrationRoll?: () => number;
    /** Out of a fight, the session whose target-number setting words the save line (#157). */
    sessionId?: string;
  } = {},
): Promise<NonAttackDamageResult> {
  const live = amount > 0 ? await findLiveParticipant(characterId) : null;

  if (!live) {
    const before = await CharacterVitalsService.getVitals(characterId, userId);
    if (options.damageType) amount = await resistedByHero(characterId, amount, options.damageType);
    const vitals = await CharacterVitalsService.applyDamage(characterId, userId, amount, options);
    const name = 'The character';
    // The same truncation computeVitalsAfterDamage applies, so the line is judged on the number
    // the sheet actually took, and the verdict is the one instantDeathOutcome gave it.
    const damage = Math.max(0, Math.trunc(amount));
    const outcome = instantDeathOutcome(
      before.currentHitPoints,
      Math.max(0, damage - before.temporaryHitPoints),
      before.maxHitPoints,
    );
    const alreadyDead = before.vitalState === 'dead';
    const dropped = before.currentHitPoints > 0 && vitals.currentHitPoints === 0;
    const failuresAdded =
      before.currentHitPoints === 0 && !alreadyDead
        ? Math.max(0, vitals.deathSavesFailures - before.deathSavesFailures)
        : 0;
    const engineLines = alreadyDead
      ? []
      : nonAttackDamageLines(name, {
          droppedToZero: dropped && !outcome.massiveDamage,
          instantDeath: outcome.massiveDamage,
          failuresAdded: outcome.massiveDamage ? 0 : failuresAdded,
          failures: vitals.deathSavesFailures,
          overflow: outcome.overflow,
          hpMax: before.maxHitPoints,
        });
    if (vitals.relentlessEnduranceLine) engineLines.push(vitals.relentlessEnduranceLine);
    // 2014 concentration: a concentrating character who takes damage rolls a
    // CON save (DC max(10, half damage)); a failed save ends the spell. Dropping
    // to 0 HP ends it outright — an unconscious character cannot concentrate.
    const concentration = await checkConcentrationOnDamage(characterId, damage, {
      rollD20Fn: options.concentrationRoll,
      incapacitated: vitals.vitalState === 'dying' || vitals.vitalState === 'dead',
    });
    if (concentration.dropped) {
      engineLines.push(describeConcentrationBroken(name, concentration.droppedSpell!));
    } else if (
      concentration.success &&
      concentration.spellName &&
      concentration.total !== undefined &&
      concentration.dc !== undefined
    ) {
      engineLines.push(
        describeConcentrationMaintained(
          name,
          concentration.spellName,
          concentration.total,
          concentration.dc,
          options.sessionId
            ? await showTargetNumbersForSession(options.sessionId)
            : await showTargetNumbersForCharacter(characterId, userId),
          concentration.auraBonus,
          concentration.blessDie,
        ),
      );
    }
    return { vitals, engineLines, concentration };
  }

  const result = await CombatHPService.applyDamage(
    live.participantId,
    live.encounterId,
    {
      damageAmount: amount,
      damageType: options.damageType,
      sourceDescription,
      uncapped: true,
      isCriticalHit: options.critical === true,
    },
    userId,
  );
  const name = live.name ?? 'The character';
  const engineLines = nonAttackDamageLines(name, {
    droppedToZero: live.currentHp > 0 && result.newCurrentHp === 0 && !result.isDead,
    instantDeath: result.massiveDamage === true,
    failuresAdded: result.deathSaveFailuresAdded ?? 0,
    failures: result.newDeathSavesFailures,
    overflow: result.overflow,
    hpMax: result.hpMaximum,
  });
  // #1654: a fall that ended a live Rage is an engine fact the player and the DM both read.
  if (result.rageEnded) engineLines.push(`${name}'s rage ends.`);
  if (result.relentlessEnduranceLine) engineLines.push(result.relentlessEnduranceLine);
  for (const line of engineLines) await recordDmTacticalFact(live.sessionId, line);

  const vitals = await CharacterVitalsService.getVitals(characterId, userId);
  // 2014: the CON save DC is based on the damage the character actually took
  // (post-resistance/immunity via result.modifiedDamage), not the raw amount.
  const concentration = await checkConcentrationOnDamage(characterId, result.modifiedDamage, {
    rollD20Fn: options.concentrationRoll,
    incapacitated: vitals.vitalState === 'dying' || vitals.vitalState === 'dead',
  });
  if (concentration.dropped) {
    const line = describeConcentrationBroken(name, concentration.droppedSpell!);
    engineLines.push(line);
    await recordDmTacticalFact(live.sessionId, line);
  } else if (
    concentration.success &&
    concentration.spellName &&
    concentration.total !== undefined &&
    concentration.dc !== undefined
  ) {
    const line = describeConcentrationMaintained(
      name,
      concentration.spellName,
      concentration.total,
      concentration.dc,
      await showTargetNumbersForSession(live.sessionId),
      concentration.auraBonus,
      concentration.blessDie,
    );
    engineLines.push(line);
    await recordDmTacticalFact(live.sessionId, line);
  }

  return { vitals, engineLines, concentration };
}
