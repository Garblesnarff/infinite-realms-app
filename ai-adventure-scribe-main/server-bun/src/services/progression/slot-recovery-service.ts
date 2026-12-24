import { and, desc, eq, exists, gte, or, sql } from 'drizzle-orm';

import {
  countedFamilyPool,
  limitedFeatureContext,
  spendCountedFeatureUse,
} from './limited-feature-uses.js';
import { db } from '../../../../db/client';
import {
  characterSpellSlots,
  characters,
  restEvents,
  spellSlotUsageLog,
} from '../../../../db/schema/index';
import { transactionContext } from '../../../../db/transaction-context';
import {
  SLOT_RECOVERY_FEATURES,
  slotRecoveryChoices,
  slotRecoveryOption,
  slotRecoveryWords,
} from '../../../../shared/slot-recovery';
import { restBlockedByFight } from '../rest/rest-fight-guard.js';

import type { LimitedFeatureRule } from '../../../../shared/limited-feature-counts';

export type SlotRecoveryResult =
  | { ok: true; featureId: string; usesRemaining: number; words: string }
  | { ok: false; reason: string };

async function spentSlots(characterId: string): Promise<Record<number, number>> {
  const slots = await db
    .select({ level: characterSpellSlots.spellLevel, used: characterSpellSlots.usedSlots })
    .from(characterSpellSlots)
    .where(eq(characterSpellSlots.characterId, characterId));
  return Object.fromEntries(slots.map((slot) => [slot.level, slot.used]));
}

/**
 * Why no slot can come back now, in player words, or null: the last rest must be a short one with
 * no spell cast since, and no fight stops it (#2261).
 */
export async function slotRecoveryBlocked(
  characterId: string,
  sessionId?: string,
): Promise<string | null> {
  const fight = await restBlockedByFight(characterId, sessionId);
  if (fight) return fight;
  const [rest] = await db
    .select({
      type: restEvents.restType,
      // Compared inside the database: the log's column has no time zone, so a date sent from
      // here is read wrong when the database does not run in UTC.
      castSince: exists(
        db
          .select({ one: sql`1` })
          .from(spellSlotUsageLog)
          .where(
            and(
              eq(spellSlotUsageLog.characterId, characterId),
              sql`${spellSlotUsageLog.timestamp} > ${restEvents.completedAt}`,
            ),
          ),
      ),
    })
    .from(restEvents)
    .where(eq(restEvents.characterId, characterId))
    .orderBy(desc(restEvents.startedAt))
    .limit(1);
  return rest?.type === 'short' && !rest.castSince
    ? null
    : 'Take a short rest first, and choose your slots before you cast again.';
}

/** The recovery feature that a hero can use now, after a short rest, or null (#2261). */
export async function readySlotRecovery(
  characterId: string,
  userId: string,
): Promise<string | null> {
  for (const { family, className, featureName } of SLOT_RECOVERY_FEATURES) {
    const pool = await countedFamilyPool({ characterId, userId, className, family });
    if (!pool || pool.remaining < 1) continue;
    const context = await limitedFeatureContext(characterId, userId, className);
    if (!context) continue;
    const choices = slotRecoveryChoices(await spentSlots(characterId), context.classLevel);
    if (choices.length > 0) return featureName;
  }
  return null;
}

/**
 * Arcane Recovery and Natural Recovery (#2261): the use and the slots move in one transaction, so a
 * refusal takes nothing. `option` names the slot levels ("2+1"). Without it the engine takes the
 * best choice, highest slot first.
 */
export async function recoverSpellSlots(input: {
  characterId: string;
  userId: string;
  className: string;
  featureName: string;
  rule: Extract<LimitedFeatureRule, { kind: 'count' }>;
  option?: string;
  /** The game that the hero plays in, when the use names one. */
  sessionId?: string;
}): Promise<SlotRecoveryResult> {
  const { characterId, userId, className, featureName, rule, option, sessionId } = input;
  const refuse = (why: string): SlotRecoveryResult => ({
    ok: false,
    reason: `${why} ${featureName} was not used.`,
  });
  const afterCommit = transactionContext.getStore()?.afterCommit ?? [];
  return db.transaction((tx) =>
    transactionContext.run({ database: tx, afterCommit }, async (): Promise<SlotRecoveryResult> => {
      // The lock makes a second request at the same moment wait, and then find the use spent.
      const [owned] = await tx
        .select({ id: characters.id })
        .from(characters)
        .where(
          and(
            eq(characters.id, characterId),
            or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
          ),
        )
        .for('update');
      const context = owned && (await limitedFeatureContext(characterId, userId, className));
      if (!context) return refuse('Feature not found for this character.');

      const blocked = await slotRecoveryBlocked(characterId, sessionId);
      if (blocked) return refuse(blocked);

      const choices = slotRecoveryChoices(await spentSlots(characterId), context.classLevel);
      if (choices.length === 0) return refuse('You have no spent spell slot that can come back.');
      const levels = option
        ? choices.find((choice) => slotRecoveryOption(choice) === option)
        : choices[0];
      if (!levels) return refuse('Those spell slots cannot come back together. Choose again.');

      const spent = await spendCountedFeatureUse({
        characterId,
        userId,
        className,
        featureName,
        rule,
      });
      if (!spent.ok) return spent;
      for (const level of new Set(levels)) {
        const count = levels.filter((entry) => entry === level).length;
        await tx
          .update(characterSpellSlots)
          .set({
            usedSlots: sql`${characterSpellSlots.usedSlots} - ${count}`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(characterSpellSlots.characterId, characterId),
              eq(characterSpellSlots.spellLevel, level),
              gte(characterSpellSlots.usedSlots, count),
            ),
          );
      }
      return {
        ok: true,
        featureId: spent.featureId,
        usesRemaining: spent.usesRemaining,
        words: slotRecoveryWords(levels),
      };
    }),
  );
}
