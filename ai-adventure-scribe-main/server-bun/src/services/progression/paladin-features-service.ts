/**
 * Paladin feature pools (#712).
 *
 * Lay on Hands and Divine Sense exist in the SRD seed but had no mechanical effect
 * wired anywhere: the pool was never decremented, healing never applied, and uses
 * never tracked. This module owns the two features' pool mechanics:
 *
 * - Lay on Hands: a pool of (paladin level x 5) HP, replenished on a long rest.
 *   Resolving it heals a target against the pool and refuses clearly when empty.
 * - Divine Sense: 1 + CHA modifier uses per long rest (minimum 1).
 *
 * Both features are seeded with `uses_count = NULL`, which
 * ClassFeatureUsageService treats as unlimited. The pool state lives in
 * `character_features.uses_remaining`, initialized lazily on first use and reset
 * on a long rest (see `replenishPaladinPools`, called from `restoreFeatures`).
 * No migration: the seed rows already exist.
 *
 * @module server/services/progression/paladin-features-service
 */

import { and, eq, gte, ilike, or, sql } from 'drizzle-orm';

import { ClassFeatureUsageService } from './class-feature-usage-service.js';
import { db } from '../../../../db/client';
import {
  campaigns,
  characterConditions,
  characterFeatures,
  characters,
  characterStats,
  classFeaturesLibrary,
  combatEncounters,
  combatParticipantConditions,
  combatParticipantStatus,
  combatParticipants,
  conditionsLibrary,
  featureUsageLog,
  gameSessions,
  type CharacterFeature,
} from '../../../../db/schema/index';
import { abilityModifier } from '../../../../shared/ability-modifier';
import { facingName, rosterEntryForParticipant } from '../../../../shared/engine-display-name';
import { NotFoundError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { CharacterVitalsService } from '../character-vitals-service.js';
import { vitalStateOf } from '../combat/vital-state.js';
import { CombatHPService } from '../combat-hp-service.js';

import type { VitalsInput } from '../combat/vital-state.js';

const PALADIN_CLASS = 'Paladin';
export const DIVINE_SENSE_NAME = 'Divine Sense';
export const LAY_ON_HANDS_NAME = 'Lay on Hands';

/** The usage context of a feature that the player used in their own words, outside a fight. */
export const STORY_TURN_CONTEXT = 'story-turn';
/** HP drawn from the pool to cure one disease or neutralize one poison (2014). */
const LAY_ON_HANDS_CURE_COST = 5;

type CharacterRow = typeof characters.$inferSelect;

/** A transaction handle from `db.transaction`: writes through it commit or roll back together. */
type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Paladin levels: `classLevels` entries ({ className, level }) win; else class/level. */
export function paladinLevelOf(character: {
  class: string | null;
  level: number | null;
  classLevels: unknown;
}): number {
  const entries = Array.isArray(character.classLevels) ? character.classLevels : [];
  let multiclass = 0;
  for (const entry of entries) {
    if (
      entry &&
      typeof entry === 'object' &&
      typeof (entry as { className?: unknown }).className === 'string' &&
      (entry as { className: string }).className.toLowerCase() === 'paladin'
    ) {
      const entryLevel = (entry as { level?: unknown }).level;
      multiclass += typeof entryLevel === 'number' && entryLevel > 0 ? Math.trunc(entryLevel) : 0;
    }
  }
  if (multiclass > 0) return multiclass;
  return (character.class ?? '').toLowerCase() === 'paladin' ? (character.level ?? 0) : 0;
}

async function ownedCharacter(characterId: string, userId: string): Promise<CharacterRow | null> {
  const [character] = await db
    .select()
    .from(characters)
    .where(
      and(
        eq(characters.id, characterId),
        or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
      ),
    )
    .limit(1);
  return character ?? null;
}

async function libraryFeatureId(
  featureName: string,
  className: string = PALADIN_CLASS,
): Promise<string | null> {
  const [row] = await db
    .select({ id: classFeaturesLibrary.id })
    .from(classFeaturesLibrary)
    .where(
      and(
        eq(classFeaturesLibrary.className, className),
        eq(classFeaturesLibrary.featureName, featureName),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

async function poolRow(
  characterId: string,
  featureId: string,
  userId: string,
): Promise<CharacterFeature | null> {
  const [row] = await db
    .select({ characterFeature: characterFeatures })
    .from(characterFeatures)
    .innerJoin(characters, eq(characterFeatures.characterId, characters.id))
    .where(
      and(
        eq(characterFeatures.characterId, characterId),
        eq(characterFeatures.featureId, featureId),
        or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
      ),
    )
    .limit(1);
  return row?.characterFeature ?? null;
}

/**
 * Find the character_features row for a pooled paladin feature, creating it when
 * the character was never granted the row, and initializing `usesRemaining` to
 * `maxPool` when it was granted as unlimited (the seed's NULL uses_count).
 * Returns null when the character is not this user's, not a paladin, or the
 * library row is missing.
 */
async function ensurePoolRow(
  characterId: string,
  userId: string,
  featureName: string,
  maxPool: number,
): Promise<{ row: CharacterFeature; featureId: string } | null> {
  const character = await ownedCharacter(characterId, userId);
  if (!character || paladinLevelOf(character) <= 0) return null;
  const featureId = await libraryFeatureId(featureName);
  if (!featureId) {
    logger.warn({ msg: 'PALADIN_POOL_NO_LIBRARY_ROW', characterId, featureName });
    return null;
  }

  const existing = await poolRow(characterId, featureId, userId);
  if (existing) {
    if (existing.usesRemaining === null) {
      const [updated] = await db
        .update(characterFeatures)
        .set({ usesRemaining: maxPool })
        .where(eq(characterFeatures.id, existing.id))
        .returning();
      return { row: updated ?? existing, featureId };
    }
    return { row: existing, featureId };
  }

  const [created] = await db
    .insert(characterFeatures)
    .values({
      characterId,
      featureId,
      usesRemaining: maxPool,
      isActive: true,
      acquiredAtLevel: character.level ?? 1,
    })
    .returning();
  if (!created) throw new NotFoundError('Character', characterId);
  return { row: created, featureId };
}

async function charismaModifier(characterId: string): Promise<number> {
  const [stats] = await db
    .select({ charisma: characterStats.charisma })
    .from(characterStats)
    .where(eq(characterStats.characterId, characterId))
    .limit(1);
  return abilityModifier(stats?.charisma ?? 10);
}

export interface PoolState {
  max: number;
  remaining: number;
}

/** The Lay on Hands pool: max = paladin level x 5, remaining from the pool row. */
export async function layOnHandsPool(
  characterId: string,
  userId: string,
): Promise<
  (PoolState & { row: CharacterFeature; featureId: string; character: CharacterRow }) | null
> {
  const character = await ownedCharacter(characterId, userId);
  if (!character) return null;
  const max = paladinLevelOf(character) * 5;
  if (max <= 0) return null;
  const ensured = await ensurePoolRow(characterId, userId, LAY_ON_HANDS_NAME, max);
  if (!ensured) return null;
  return {
    max,
    remaining: ensured.row.usesRemaining ?? max,
    row: ensured.row,
    featureId: ensured.featureId,
    character,
  };
}

/** Divine Sense uses: 1 + CHA modifier, minimum 1, per long rest. */
export async function divineSenseUses(
  characterId: string,
  userId: string,
): Promise<(PoolState & { row: CharacterFeature; featureId: string }) | null> {
  const character = await ownedCharacter(characterId, userId);
  if (!character || paladinLevelOf(character) <= 0) return null;
  const max = Math.max(1, 1 + (await charismaModifier(characterId)));
  const ensured = await ensurePoolRow(characterId, userId, DIVINE_SENSE_NAME, max);
  if (!ensured) return null;
  return {
    max,
    remaining: ensured.row.usesRemaining ?? max,
    row: ensured.row,
    featureId: ensured.featureId,
  };
}

/**
 * #712 FIX round 4: once-per-player-message guard — the slot spend's `since`
 * rule, for feature usage. A Retry replays the same saved player message without
 * saving a new one; a feature-usage row for this character, feature and session
 * at or after the message means this message already spent it, so the replay
 * spends nothing again. Scoped to the single feature: one feature's spend never
 * blocks another feature's in the same turn. Fail open when there is no message
 * (a null `since`): the spend's own pool checks still apply.
 */
export async function featureSpentSinceMessage(input: {
  characterId: string;
  featureName: string;
  sessionId: string;
  since: Date | null;
  /**
   * The class whose library row carries the feature. Defaults to Paladin —
   * every original caller asks about Paladin features. The lookup MUST be
   * told the owning class for any other feature: with the wrong class the
   * feature id resolves to null and this returns false unconditionally,
   * silently disabling the caller's retry guard (#975 B1: Second Wind is a
   * Fighter row).
   */
  className?: string;
}): Promise<boolean> {
  const { characterId, featureName, sessionId, since } = input;
  if (!since) return false;
  const featureId = await libraryFeatureId(featureName, input.className);
  if (!featureId) return false;
  const [row] = await db
    .select({ id: featureUsageLog.id })
    .from(featureUsageLog)
    .where(
      and(
        eq(featureUsageLog.characterId, characterId),
        eq(featureUsageLog.featureId, featureId),
        eq(featureUsageLog.sessionId, sessionId),
        gte(featureUsageLog.usedAt, since),
      ),
    )
    .limit(1);
  return !!row;
}

/**
 * Mirror a pooled feature's state onto the sheet (#712). The sheet's
 * ClassFeatureTracker overlays `characters.classFeatures` JSON onto the
 * static class definitions, and no turn path writes that JSON — a spend
 * that only moves the `character_features` row never shows on the sheet
 * (Divine Sense has no static uses fields at all, and the Lay on Hands bar
 * reads static level x 5). Best-effort: a failed mirror logs and never
 * fails the spend it follows, and every other JSON key is preserved.
 */
async function syncSheetPool(input: {
  characterId: string;
  userId: string;
  featureKey: 'divine_sense' | 'lay_on_hands';
  max: number;
  remaining: number;
}): Promise<void> {
  try {
    const [row] = await db
      .select({ classFeatures: characters.classFeatures })
      .from(characters)
      .where(
        and(
          eq(characters.id, input.characterId),
          or(eq(characters.userId, input.userId), eq(characters.ownerId, input.userId)),
        ),
      )
      .limit(1);
    if (!row) return;
    const base =
      row.classFeatures &&
      typeof row.classFeatures === 'object' &&
      !Array.isArray(row.classFeatures)
        ? { ...(row.classFeatures as Record<string, unknown>) }
        : {};
    base[input.featureKey] = { maxUses: input.max, currentUses: input.remaining };
    await db
      .update(characters)
      .set({ classFeatures: base })
      .where(
        and(
          eq(characters.id, input.characterId),
          or(eq(characters.userId, input.userId), eq(characters.ownerId, input.userId)),
        ),
      );
  } catch (error) {
    logger.warn({
      msg: 'PALADIN_POOL_SHEET_SYNC_FAILED',
      characterId: input.characterId,
      feature: input.featureKey,
      error,
    });
  }
}

/**
 * Spend one Divine Sense use. Initializes the pool (1 + CHA mod, min 1) on first
 * use, then decrements through ClassFeatureUsageService so the sheet, the usage
 * log, and the long-rest restore all see the same row.
 */
export async function spendDivineSense(input: {
  characterId: string;
  userId: string;
  sessionId?: string;
  context?: string;
}): Promise<{ success: boolean; usesRemaining: number; message: string }> {
  const { characterId, userId, sessionId, context } = input;
  const pool = await divineSenseUses(characterId, userId);
  if (!pool) {
    return { success: false, usesRemaining: 0, message: 'Divine Sense is a paladin feature.' };
  }
  const result = await ClassFeatureUsageService.spendFeatureUse({
    characterId,
    featureId: pool.featureId,
    userId,
    sessionId,
    context: context ?? 'divine-sense',
  });
  if (result.usesRemaining >= 0) {
    await syncSheetPool({
      characterId,
      userId,
      featureKey: 'divine_sense',
      max: pool.max,
      remaining: result.usesRemaining,
    });
  }
  return {
    success: result.success,
    usesRemaining: result.usesRemaining,
    message: result.message,
  };
}

export type LayOnHandsResult =
  | {
      ok: true;
      healed: number;
      poolRemaining: number;
      poolMax: number;
      cured?: 'disease' | 'poison';
      message: string;
    }
  | {
      ok: false;
      reason:
        | 'not_paladin'
        | 'empty_pool'
        | 'insufficient_pool'
        | 'invalid_target'
        | 'target_dead'
        | 'nothing_to_cure';
      message: string;
      poolRemaining: number;
      poolMax: number;
    };

export interface ResolveLayOnHandsInput {
  characterId: string;
  userId: string;
  /** HP to draw from the pool, capped at the target's missing HP. Defaults to the target's missing HP. */
  amount?: number;
  /** Defaults to the paladin themself. */
  targetCharacterId?: string;
  /** In combat: heal through the participant row (write-through to the sheet). */
  participantId?: string;
  encounterId?: string;
  /** Cure a disease or neutralize a poison instead of healing: costs 5 HP. */
  cure?: 'disease' | 'poison';
  sessionId?: string;
  context?: string;
}

async function missingHitPoints(
  executor: DbTx,
  targetCharacterId: string,
  participantId: string | undefined,
  encounterId: string | undefined,
): Promise<number> {
  if (participantId && encounterId) {
    const [row] = await executor
      .select({
        currentHp: combatParticipantStatus.currentHp,
        maxHp: combatParticipantStatus.maxHp,
      })
      .from(combatParticipantStatus)
      .innerJoin(
        combatParticipants,
        eq(combatParticipantStatus.participantId, combatParticipants.id),
      )
      .where(
        and(
          eq(combatParticipantStatus.participantId, participantId),
          eq(combatParticipants.encounterId, encounterId),
        ),
      )
      .limit(1);
    if (row) return Math.max(0, (row.maxHp ?? 0) - (row.currentHp ?? 0));
  }
  const [stats] = await executor
    .select({
      current: characterStats.currentHitPoints,
      max: characterStats.maxHitPoints,
    })
    .from(characterStats)
    .where(eq(characterStats.characterId, targetCharacterId))
    .limit(1);
  if (!stats) return 0;
  return Math.max(0, (stats.max ?? 0) - (stats.current ?? 0));
}

/**
 * True when the target is in a campaign or session the user owns: the same rule
 * getCombatState uses for the encounter (#1531).
 */
async function targetInUsersCampaign(
  executor: DbTx,
  input: {
    userId: string;
    paladinId: string;
    targetCharacterId: string;
    participantId?: string;
    encounterId?: string;
  },
): Promise<boolean> {
  const { userId, targetCharacterId, participantId, encounterId } = input;
  if (participantId && encounterId) {
    const [row] = await executor
      .select({ one: sql`1` })
      .from(combatParticipants)
      .innerJoin(combatEncounters, eq(combatParticipants.encounterId, combatEncounters.id))
      .innerJoin(gameSessions, eq(combatEncounters.sessionId, gameSessions.id))
      .leftJoin(campaigns, eq(gameSessions.campaignId, campaigns.id))
      .leftJoin(characters, eq(gameSessions.characterId, characters.id))
      .where(
        and(
          eq(combatParticipants.id, participantId),
          eq(combatParticipants.encounterId, encounterId),
          or(
            eq(campaigns.userId, userId),
            eq(characters.userId, userId),
            eq(characters.ownerId, userId),
          ),
        ),
      )
      .limit(1);
    return !!row;
  }
  if (targetCharacterId === input.paladinId) return true;
  const [row] = await executor
    .select({ one: sql`1` })
    .from(characters)
    .leftJoin(campaigns, eq(characters.campaignId, campaigns.id))
    .where(
      and(
        eq(characters.id, targetCharacterId),
        or(
          eq(characters.userId, userId),
          eq(characters.ownerId, userId),
          eq(campaigns.userId, userId),
        ),
      ),
    )
    .limit(1);
  return !!row;
}

/**
 * Clear an active 'Poisoned' condition when Lay on Hands neutralizes it, and say whether there was
 * one. The story writes it on the sheet and a fight on the seat, so both are cleared. A database error throws, which rolls back the cure's transaction.
 */
async function clearPoisoned(input: {
  executor: DbTx;
  targetCharacterId: string;
  participantId?: string;
  encounterId?: string;
}): Promise<boolean> {
  const { executor } = input;
  const [library] = await executor
    .select({ id: conditionsLibrary.id })
    .from(conditionsLibrary)
    .where(ilike(conditionsLibrary.name, 'poisoned'))
    .limit(1);
  if (!library) return false;
  const seat = input.participantId
    ? await executor
        .update(combatParticipantConditions)
        .set({ isActive: false })
        .where(
          and(
            eq(combatParticipantConditions.participantId, input.participantId),
            eq(combatParticipantConditions.conditionId, library.id),
            eq(combatParticipantConditions.isActive, true),
          ),
        )
        .returning({ id: combatParticipantConditions.id })
    : [];
  const sheet = await executor
    .update(characterConditions)
    .set({ isActive: false })
    .where(
      and(
        eq(characterConditions.characterId, input.targetCharacterId),
        eq(characterConditions.conditionId, library.id),
        eq(characterConditions.isActive, true),
      ),
    )
    .returning({ id: characterConditions.id });
  return seat.length + sheet.length > 0;
}

/**
 * Claim pool HP: one conditional UPDATE that lands only when the row still
 * holds at least `draw`. Runs inside the draw's transaction, after the pool row
 * lock, so a null return means the pool cannot cover the draw. Returns the
 * post-claim remaining.
 */
async function claimPoolDraw(executor: DbTx, rowId: string, draw: number): Promise<number | null> {
  const [claimed] = await executor
    .update(characterFeatures)
    .set({ usesRemaining: sql`${characterFeatures.usesRemaining} - ${draw}` })
    .where(and(eq(characterFeatures.id, rowId), gte(characterFeatures.usesRemaining, draw)))
    .returning({ usesRemaining: characterFeatures.usesRemaining });
  return claimed?.usesRemaining ?? null;
}

/**
 * Resolve Lay on Hands against the pool: heal (or cure) the target, decrement
 * the pool, and refuse clearly when the pool cannot cover it. The pool row is
 * the single source of truth the sheet reads.
 *
 * The whole draw runs in one transaction. Its first statement locks the pool
 * row, so concurrent draws queue behind it and read the pool and the target's
 * HP only after the earlier draw has finished. The claim and the usage row are
 * written before the heal. If the heal throws, the transaction rolls back the
 * claim and the usage row together, so a retry starts from the same state and
 * spends once.
 */
async function resolveLayOnHandsAgainstPool(
  input: ResolveLayOnHandsInput,
): Promise<LayOnHandsResult> {
  const {
    characterId,
    userId,
    targetCharacterId,
    participantId,
    encounterId,
    cure,
    sessionId,
    context,
  } = input;
  const pool = await layOnHandsPool(characterId, userId);
  if (!pool) {
    return {
      ok: false,
      reason: 'not_paladin',
      message: 'Lay on Hands is a paladin feature.',
      poolRemaining: 0,
      poolMax: 0,
    };
  }
  const paladinName = pool.character.name || 'The paladin';
  const targetId = targetCharacterId ?? characterId;

  /** #2306: no healing and no cure for the dead, and no point is spent. */
  const deadRefusal = (name: string | null | undefined): LayOnHandsResult => ({
    ok: false,
    reason: 'target_dead',
    message: `${name || 'The target'} is dead. Lay on Hands cannot bring back the dead.`,
    poolRemaining: pool.remaining,
    poolMax: pool.max,
  });

  if (participantId && encounterId) {
    const { CombatEncounterService } = await import('../combat/combat-encounter-service.js');
    const state = await CombatEncounterService.getCombatState(encounterId, userId);
    const target = state.participants.find((participant) => participant.id === participantId);
    if (target && vitalStateOf(target as unknown as VitalsInput) === 'dead') {
      return deadRefusal(
        facingName(target.name, target.id, state.participants.map(rosterEntryForParticipant)),
      );
    }
    if (['undead', 'construct'].includes((target?.creatureType ?? '').toLowerCase())) {
      return {
        ok: false,
        reason: 'invalid_target',
        message: 'Lay on Hands has no effect on undead or constructs.',
        poolRemaining: pool.remaining,
        poolMax: pool.max,
      };
    }
  }

  const cureRefusal = (remaining: number): LayOnHandsResult => ({
    ok: false,
    reason: 'insufficient_pool',
    message:
      `${paladinName}'s Lay on Hands pool has ${remaining} of ${pool.max} HP left; ` +
      `curing ${cure === 'disease' ? 'a disease' : 'a poison'} costs ${LAY_ON_HANDS_CURE_COST}. ` +
      `They must finish a long rest to replenish it.`,
    poolRemaining: remaining,
    poolMax: pool.max,
  });
  const emptyRefusal = (): LayOnHandsResult => ({
    ok: false,
    reason: 'empty_pool',
    message:
      `${paladinName}'s Lay on Hands pool is empty (0 of ${pool.max} HP). ` +
      `They must finish a long rest to replenish it.`,
    poolRemaining: 0,
    poolMax: pool.max,
  });

  return db.transaction(async (tx) => {
    // The first write of the draw: lock the pool row. Every other draw on this
    // pool waits here, so the reads below see the result of the draw before it.
    const [locked] = await tx
      .select({ usesRemaining: characterFeatures.usesRemaining })
      .from(characterFeatures)
      .where(eq(characterFeatures.id, pool.row.id))
      .for('update');
    const remaining = locked?.usesRemaining ?? 0;
    const usageContext = context ?? (cure ? `lay-on-hands-cure-${cure}` : 'lay-on-hands');

    const targetOk = await targetInUsersCampaign(tx, {
      userId,
      paladinId: characterId,
      targetCharacterId: targetId,
      participantId,
      encounterId,
    });
    if (!targetOk) {
      return {
        ok: false,
        reason: 'invalid_target',
        message: 'Lay on Hands can only reach a character in this campaign.',
        poolRemaining: remaining,
        poolMax: pool.max,
      };
    }
    if (!participantId) {
      const [sheet] = await tx
        .select({ name: characters.name, vitalState: characterStats.vitalState })
        .from(characterStats)
        .innerJoin(characters, eq(characterStats.characterId, characters.id))
        .where(eq(characterStats.characterId, targetId))
        .limit(1);
      if (sheet?.vitalState === 'dead') return deadRefusal(sheet.name);
    }

    if (cure) {
      if (remaining < LAY_ON_HANDS_CURE_COST) return cureRefusal(remaining);
      const poisonCleared =
        cure === 'poison' &&
        (await clearPoisoned({
          executor: tx,
          targetCharacterId: targetId,
          participantId,
          encounterId,
        }));
      // #2261: a button must not take 5 points for nothing. Only the story knows a disease, or a
      // poison without the Poisoned condition, so there the player's own words decide.
      if (!poisonCleared && context !== STORY_TURN_CONTEXT) {
        return {
          ok: false,
          reason: 'nothing_to_cure',
          message:
            cure === 'poison'
              ? 'There is no poison to cure here. No points were spent.'
              : 'Only the story can give you a disease. Outside a fight, type "I use Lay on Hands to cure the disease" in the chat. No points were spent.',
          poolRemaining: remaining,
          poolMax: pool.max,
        };
      }
      const poolRemaining = await claimPoolDraw(tx, pool.row.id, LAY_ON_HANDS_CURE_COST);
      if (poolRemaining === null) return cureRefusal(remaining);
      await ClassFeatureUsageService.logFeatureUsage(
        characterId,
        pool.featureId,
        userId,
        usageContext,
        sessionId,
        tx,
      );
      return {
        ok: true,
        healed: 0,
        poolRemaining,
        poolMax: pool.max,
        cured: cure,
        message:
          `${paladinName} lays on hands and ` +
          (cure === 'disease' ? 'cures the disease' : 'neutralizes the poison') +
          `. Pool: ${poolRemaining} of ${pool.max} HP remaining.`,
      };
    }

    if (remaining <= 0) return emptyRefusal();

    const missing = await missingHitPoints(tx, targetId, participantId, encounterId);
    // A named amount ("for 20") may exceed what the target can actually receive:
    // healing clamps at max HP (hp-mechanics.ts), so cap the heal at the target's
    // missing HP — otherwise the pool pays for healing that never lands (#712).
    const namedAmount =
      typeof input.amount === 'number' && input.amount > 0 ? Math.trunc(input.amount) : null;
    const wanted = Math.min(namedAmount ?? missing, missing);
    if (wanted <= 0) {
      return {
        ok: true,
        healed: 0,
        poolRemaining: remaining,
        poolMax: pool.max,
        message: `${paladinName}'s target is already at full health; the pool is untouched.`,
      };
    }

    // A named amount claims that amount, capped at the pool's max. An unnamed
    // draw claims what the target needs, capped at the pool. Both are read under
    // the pool lock, so the claim cannot be sized from a value another draw is
    // about to change.
    const draw =
      namedAmount !== null ? Math.min(namedAmount, pool.max) : Math.min(wanted, remaining);
    const claimedRemaining = await claimPoolDraw(tx, pool.row.id, draw);
    if (claimedRemaining === null) {
      return {
        ok: false,
        reason: 'insufficient_pool',
        message:
          `${paladinName}'s Lay on Hands pool has ${remaining} of ${pool.max} HP left, ` +
          `not enough for the ${draw} HP they tried to spend. ` +
          `They must finish a long rest to replenish it.`,
        poolRemaining: remaining,
        poolMax: pool.max,
      };
    }

    const healAmount = Math.min(draw, missing);
    await ClassFeatureUsageService.logFeatureUsage(
      characterId,
      pool.featureId,
      userId,
      usageContext,
      sessionId,
      tx,
    );
    // The sheet heal runs on this transaction, so a failed refund or commit rolls
    // back the heal with the claim and usage row.
    if (participantId && encounterId) {
      // The combat heal runs on this transaction, so a failed refund or commit rolls
      // back the heal with the claim and usage row.
      await CombatHPService.healDamage(
        participantId,
        encounterId,
        healAmount,
        'Lay on Hands',
        userId,
        tx,
      );
    } else {
      await CharacterVitalsService.heal(targetId, userId, healAmount, tx);
    }
    // Any part of the claim the heal did not use goes back to the pool.
    if (healAmount < draw) {
      await tx
        .update(characterFeatures)
        .set({ usesRemaining: sql`${characterFeatures.usesRemaining} + ${draw - healAmount}` })
        .where(eq(characterFeatures.id, pool.row.id));
    }
    const poolRemaining = claimedRemaining + (draw - healAmount);

    const targetLabel = targetId === characterId ? 'themself' : 'their ally';
    return {
      ok: true,
      healed: healAmount,
      poolRemaining,
      poolMax: pool.max,
      message:
        `${paladinName} lays on hands and restores ${healAmount} HP to ${targetLabel}. ` +
        `Pool: ${poolRemaining} of ${pool.max} HP remaining.`,
    };
  });
}

/**
 * Resolve Lay on Hands, then mirror the pool onto the sheet (#712) so the
 * sheet's Lay on Hands row and pool bar show the spend. Every return path
 * of the inner resolver carries poolRemaining/poolMax, so one mirror site
 * covers heals, cures, and refusals alike.
 */
export async function resolveLayOnHands(input: ResolveLayOnHandsInput): Promise<LayOnHandsResult> {
  const result = await resolveLayOnHandsAgainstPool(input);
  if (result.poolMax > 0) {
    await syncSheetPool({
      characterId: input.characterId,
      userId: input.userId,
      featureKey: 'lay_on_hands',
      max: result.poolMax,
      remaining: result.poolRemaining,
    });
  }
  return result;
}

/**
 * Initialize the tracked pool for a feature the seed left with a NULL uses_count
 * (Divine Sense, Lay on Hands). Returns the pool's remaining value and its unit
 * label, or null when the feature is not a pooled paladin feature. Shared by
 * ClassFeatureUsageService.spendFeatureUse so the sheet's manual use button and the
 * turn path initialize the same row the same way.
 */
export async function ensureTrackedPool(
  characterId: string,
  featureId: string,
  userId: string,
): Promise<{ usesRemaining: number; unit: 'uses' | 'HP' } | null> {
  const [library] = await db
    .select({
      className: classFeaturesLibrary.className,
      featureName: classFeaturesLibrary.featureName,
    })
    .from(classFeaturesLibrary)
    .where(eq(classFeaturesLibrary.id, featureId))
    .limit(1);
  if (!library || library.className !== PALADIN_CLASS) return null;
  if (library.featureName === DIVINE_SENSE_NAME) {
    const pool = await divineSenseUses(characterId, userId);
    return pool ? { usesRemaining: pool.remaining, unit: 'uses' } : null;
  }
  if (library.featureName === LAY_ON_HANDS_NAME) {
    const pool = await layOnHandsPool(characterId, userId);
    return pool ? { usesRemaining: pool.remaining, unit: 'HP' } : null;
  }
  return null;
}

/** The unit a pooled feature's uses_remaining counts in, or null when unpooled. */
export function poolUnitLabel(featureName: string): 'uses' | 'HP' | null {
  if (featureName === LAY_ON_HANDS_NAME) return 'HP';
  if (featureName === DIVINE_SENSE_NAME) return 'uses';
  return null;
}

/**
 * Long-rest replenish for the two pooled paladin features. Called from
 * ClassFeatureUsageService.restoreFeatures: only rows already tracked (a
 * non-null uses_remaining) are reset, to their current maxima. Dynamic import
 * on the caller side avoids a module cycle.
 */
export async function replenishPaladinPools(
  characterId: string,
  userId: string,
): Promise<string[]> {
  const replenished: string[] = [];
  const loh = await layOnHandsPool(characterId, userId);
  if (loh && loh.row.usesRemaining !== null && loh.row.usesRemaining !== loh.max) {
    await db
      .update(characterFeatures)
      .set({ usesRemaining: loh.max })
      .where(eq(characterFeatures.id, loh.row.id));
    await syncSheetPool({
      characterId,
      userId,
      featureKey: 'lay_on_hands',
      max: loh.max,
      remaining: loh.max,
    });
    replenished.push(LAY_ON_HANDS_NAME);
  }
  const sense = await divineSenseUses(characterId, userId);
  if (sense && sense.row.usesRemaining !== null && sense.row.usesRemaining !== sense.max) {
    await db
      .update(characterFeatures)
      .set({ usesRemaining: sense.max })
      .where(eq(characterFeatures.id, sense.row.id));
    await syncSheetPool({
      characterId,
      userId,
      featureKey: 'divine_sense',
      max: sense.max,
      remaining: sense.max,
    });
    replenished.push(DIVINE_SENSE_NAME);
  }
  return replenished;
}
