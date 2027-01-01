/* eslint-disable @typescript-eslint/no-explicit-any -- pre-existing violations, not introduced by the
   insert-select sweep that touched this file. lint-staged fails the commit on any
   error in a staged file, so converting one statement here would otherwise require
   an unrelated cleanup in the same change. Left for a dedicated pass. */
/**
 * Spell Slots Service
 *
 * Handles D&D 5E spell slot calculation, tracking, and management
 * Implements PHB spell slot progression tables for all spellcasting classes
 *
 * @module server/services/spell-slots-service
 */

import { and, eq, exists, gt, lt, or, inArray, sql } from 'drizzle-orm';

import { slotUsageAtOrAfter } from './spell-slots/slot-usage-time.js';
import { SpellSlotDataAccess } from './spell-slots/spell-slot-data-access.js';
import { CLASS_SPELLCASTING, SpellSlotMechanics } from './spell-slots/spell-slot-mechanics.js';
import { db } from '../../../db/client';
import {
  characters,
  characterSpellSlots,
  characterSubclasses,
  spellSlotUsageLog,
} from '../../../db/schema/index';
import { chooseSpellSlotLevel } from '../../../shared/spell-slot-choice.js';
import {
  NotFoundError,
  ValidationError,
  BusinessLogicError,
  InternalServerError,
} from '../lib/errors.js';

import type {
  SpellSlot,
  SpellSlotUsageLog,
  CharacterSpellSlots,
  SpellSlotCalculation,
  MulticlassSpellSlots,
  UseSpellSlotInput,
  UseSpellSlotResult,
  RestoreSpellSlotsInput,
  RestoreSpellSlotsResult,
  UpcastValidation,
  SpellSlotUsageHistory,
  SpellSlotUsageQuery,
  ClassName,
} from '../types/spell-slots.js';

/** What one story cast did to the slots. `slotLevel` is the slot it took. */
export type StoryCastSpend =
  | { outcome: 'spent'; slotLevel: number }
  | { outcome: 'already_spent' | 'no_slot' };

/**
 * Spell Slots Service
 */
export class SpellSlotsService {
  /**
   * Calculate spell slots for a single class (D&D 5E PHB tables)
   * @param className - D&D 5E class name
   * @param level - Character level (1-20)
   * @returns Spell slot calculation
   */
  static calculateSpellSlots(className: ClassName, level: number): SpellSlotCalculation {
    return SpellSlotMechanics.calculateSpellSlots(className, level);
  }

  /**
   * Calculate spell slots for multiclass characters (D&D 5E PHB pg. 164-165)
   * Warlock levels are handled separately (Pact Magic doesn't combine)
   *
   * @param classes - Array of classes and levels
   * @returns Multiclass spell slot calculation
   */
  static calculateMulticlassSpellSlots(
    classes: Array<{ className: ClassName; level: number }>,
  ): MulticlassSpellSlots {
    return SpellSlotMechanics.calculateMulticlassSpellSlots(classes);
  }

  /**
   * Get character's current spell slots with ownership verification
   * @param characterId - Character UUID
   * @param userId - User ID for ownership check
   * @returns Character's spell slots
   */
  static async getCharacterSpellSlots(
    characterId: string,
    userId: string,
  ): Promise<CharacterSpellSlots> {
    return SpellSlotDataAccess.getCharacterSpellSlots(characterId, userId);
  }

  /**
   * Use a spell slot with ownership verification
   * @param input - Spell slot usage input
   * @param userId - User ID for ownership check
   * @returns Result of using the spell slot
   */
  static async useSpellSlot(input: UseSpellSlotInput, userId: string): Promise<UseSpellSlotResult> {
    const { characterId, spellName, spellLevel, slotLevelUsed, sessionId } = input;

    // ⚡ Bolt: Removed redundant verifyCharacterOwnership call.
    // Ownership is verified atomically within the main slot retrieval query via EXISTS subquery.
    // This reduces database round-trips from 2 to 1 in the happy path.

    // Validate spell levels
    if (spellLevel < 0 || spellLevel > 9) {
      throw new ValidationError('Spell level must be between 0 and 9', { spellLevel });
    }

    if (slotLevelUsed < 1 || slotLevelUsed > 9) {
      throw new ValidationError('Slot level must be between 1 and 9', { slotLevelUsed });
    }

    // Check if upcasting is valid
    if (spellLevel > 0 && slotLevelUsed < spellLevel) {
      throw new ValidationError(
        `Cannot use a level ${slotLevelUsed} slot for a level ${spellLevel} spell`,
        { spellLevel, slotLevelUsed },
      );
    }

    const wasUpcast = spellLevel > 0 && slotLevelUsed > spellLevel;

    // Get current slot state with ownership verification
    // ⚡ Bolt: Using explicit JOIN instead of EXISTS for better visibility and slightly better performance in some DB engines.
    let [slotData] = await (db as any)
      .select({
        id: characterSpellSlots.id,
        characterId: characterSpellSlots.characterId,
        spellLevel: characterSpellSlots.spellLevel,
        totalSlots: characterSpellSlots.totalSlots,
        usedSlots: characterSpellSlots.usedSlots,
      })
      .from(characterSpellSlots)
      .innerJoin(characters, eq(characterSpellSlots.characterId, characters.id))
      .where(
        and(
          eq(characterSpellSlots.characterId, characterId),
          eq(characterSpellSlots.spellLevel, slotLevelUsed),
          or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
        ),
      )
      .limit(1);

    // The engine's slot table is the single source of truth, but characters
    // created before their rows existed (e.g. premade starter-campaign
    // characters, #2459) have none. Derive the missing rows from the real
    // class progression table instead of refusing the cast.
    if (!slotData) {
      slotData = await this.ensureSpellSlotRow(characterId, userId, slotLevelUsed);
    }

    // Check if slot is available
    if (slotData.usedSlots >= slotData.totalSlots) {
      throw new BusinessLogicError(`No available level ${slotLevelUsed} spell slots`, {
        level: slotLevelUsed,
        used: slotData.usedSlots,
        total: slotData.totalSlots,
      });
    }

    // #255: the spend is one atomic UPDATE. The SET increments in SQL (not from the
    // pre-read value) and the WHERE requires usedSlots < totalSlots, so two concurrent
    // spends for the last slot cannot both succeed: the loser matches no row.
    // 🛡️ Sentinel: Incorporate ownership check into the UPDATE query for defense-in-depth
    const [updatedSlot] = await db
      .update(characterSpellSlots)
      .set({
        usedSlots: sql`${characterSpellSlots.usedSlots} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(characterSpellSlots.id, slotData.id),
          eq(characterSpellSlots.characterId, characterId),
          lt(characterSpellSlots.usedSlots, characterSpellSlots.totalSlots),
          exists(
            db
              .select()
              .from(characters)
              .where(
                and(
                  eq(characters.id, characterId),
                  or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
                ),
              ),
          ),
        ),
      )
      .returning();

    if (!updatedSlot) {
      // Ownership was proven by the SELECT above (or the ensureSpellSlotRow fallback), so a
      // missed row means the slot was spent by a concurrent call between the read and this
      // write.
      throw new BusinessLogicError(`No available level ${slotLevelUsed} spell slots`, {
        level: slotLevelUsed,
      });
    }

    // The usage log's insert-select projected 5 of spell_slot_usage_log's 7 columns
    // and so never ran. Ownership is already proven: the UPDATE above carried the
    // same EXISTS check and we threw just now if it matched no row.
    const [logEntry] = await db
      .insert(spellSlotUsageLog)
      .values({
        characterId,
        sessionId: sessionId || null,
        spellName,
        spellLevel,
        slotLevelUsed,
      })
      .returning();

    if (!logEntry) {
      throw new InternalServerError('Failed to log spell usage');
    }

    const slot: SpellSlot = {
      id: updatedSlot.id,
      characterId: updatedSlot.characterId,
      spellLevel: updatedSlot.spellLevel,
      totalSlots: updatedSlot.totalSlots,
      usedSlots: updatedSlot.usedSlots,
      remainingSlots: updatedSlot.totalSlots - updatedSlot.usedSlots,
      createdAt: updatedSlot.createdAt,
      updatedAt: updatedSlot.updatedAt,
    };

    const log: SpellSlotUsageLog = {
      id: logEntry.id,
      characterId: logEntry.characterId,
      sessionId: logEntry.sessionId,
      spellName: logEntry.spellName,
      spellLevel: logEntry.spellLevel,
      slotLevelUsed: logEntry.slotLevelUsed,
      timestamp: logEntry.timestamp,
    };

    const message = wasUpcast
      ? `Cast ${spellName} using a level ${slotLevelUsed} slot (upcast from level ${spellLevel})`
      : `Cast ${spellName} using a level ${slotLevelUsed} slot`;

    return {
      success: true,
      message,
      slot,
      logEntry: log,
      wasUpcast,
    };
  }

  /**
   * Undo one `useSpellSlot` spend whose cast never resolved (#1287): the slot goes back and its
   * usage-log row is removed, so a spent slot always has exactly one resolved cast row. Owner
   * checked the same way `useSpellSlot` checks it; the log row is removed only if the slot was
   * actually restored.
   */
  static async refundSpellSlot(spent: UseSpellSlotResult, userId: string): Promise<void> {
    const { characterId } = spent.slot;
    await db.transaction(async (tx) => {
      const [restored] = await tx
        .update(characterSpellSlots)
        .set({ usedSlots: sql`${characterSpellSlots.usedSlots} - 1`, updatedAt: new Date() })
        .where(
          and(
            eq(characterSpellSlots.id, spent.slot.id),
            eq(characterSpellSlots.characterId, characterId),
            gt(characterSpellSlots.usedSlots, 0),
            exists(
              tx
                .select()
                .from(characters)
                .where(
                  and(
                    eq(characters.id, characterId),
                    or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
                  ),
                ),
            ),
          ),
        )
        .returning({ id: characterSpellSlots.id });
      if (restored)
        await tx
          .delete(spellSlotUsageLog)
          .where(
            and(
              eq(spellSlotUsageLog.id, spent.logEntry.id),
              eq(spellSlotUsageLog.characterId, characterId),
            ),
          );
    });
  }

  /**
   * Spend the slots for the spells cast in one story turn, which the DM turn's gate allowed
   * (#218 step 1): for each, the lowest slot left at or above the spell's level (#2291: with the
   * slots of its own level gone, the cast was free).
   *
   * At most once per player message: `since` is the `created_at` of the player message the turn
   * answers, and any story spend logged for this character and session at or after it means that
   * message was already spent for — a Retry, edited or not — so nothing is spent again. The
   * character row is locked while that is checked and the spends are written, so two concurrent
   * replays cannot both spend. A spell whose level the class has no slot for, or whose slots are
   * all used, spends nothing: refusing that cast is not this writer's job.
   */
  static async spendStoryCastSlots(input: {
    characterId: string;
    userId: string;
    sessionId: string;
    since: Date | null;
    /** `slotLevel`: the slot the player named, else the lowest one left. */
    spells: Array<{ spellName: string; spellLevel: number; slotLevel?: number }>;
  }): Promise<StoryCastSpend[]> {
    const { characterId, userId, sessionId, since, spells } = input;
    for (const spellLevel of new Set(spells.map((spell) => spell.spellLevel))) {
      const [existing] = await db
        .select({ id: characterSpellSlots.id })
        .from(characterSpellSlots)
        .where(
          and(
            eq(characterSpellSlots.characterId, characterId),
            eq(characterSpellSlots.spellLevel, spellLevel),
          ),
        )
        .limit(1);
      if (existing) continue;
      try {
        await this.ensureSpellSlotRow(characterId, userId, spellLevel);
      } catch (error) {
        // No slot at that level for this class: the spend below finds no row and skips it.
        if (!(error instanceof BusinessLogicError)) throw error;
      }
    }
    return db.transaction(async (tx) => {
      await tx
        .select({ id: characters.id })
        .from(characters)
        .where(eq(characters.id, characterId))
        .for('update');
      if (since) {
        const [spent] = await tx
          .select({ id: spellSlotUsageLog.id })
          .from(spellSlotUsageLog)
          .where(
            and(
              eq(spellSlotUsageLog.characterId, characterId),
              eq(spellSlotUsageLog.sessionId, sessionId),
              slotUsageAtOrAfter(since),
            ),
          )
          .limit(1);
        if (spent) return spells.map(() => ({ outcome: 'already_spent' as const }));
      }
      const outcomes: StoryCastSpend[] = [];
      for (const { spellName, spellLevel, slotLevel: chosen } of spells) {
        const slots = await tx
          .select({
            id: characterSpellSlots.id,
            level: characterSpellSlots.spellLevel,
            totalSlots: characterSpellSlots.totalSlots,
            usedSlots: characterSpellSlots.usedSlots,
          })
          .from(characterSpellSlots)
          .where(eq(characterSpellSlots.characterId, characterId));
        const slotLevel = chooseSpellSlotLevel(spellLevel, {
          chosen,
          remaining: new Map(slots.map((row) => [row.level, row.totalSlots - row.usedSlots])),
        });
        const slot = slots.find((row) => row.level === slotLevel && row.usedSlots < row.totalSlots);
        if (!slot) {
          outcomes.push({ outcome: 'no_slot' });
          continue;
        }
        await tx
          .update(characterSpellSlots)
          .set({ usedSlots: slot.usedSlots + 1, updatedAt: new Date() })
          .where(eq(characterSpellSlots.id, slot.id));
        await tx.insert(spellSlotUsageLog).values({
          characterId,
          sessionId,
          spellName,
          spellLevel,
          slotLevelUsed: slot.level,
        });
        outcomes.push({ outcome: 'spent', slotLevel: slot.level });
      }
      return outcomes;
    });
  }

  /**
   * Check if a spell can be upcast
   * @param spellName - Name of the spell
   * @param baseLevel - Base level of the spell
   * @param targetLevel - Target level to upcast to
   * @returns Upcasting validation result
   */
  static canUpcast(spellName: string, baseLevel: number, targetLevel: number): UpcastValidation {
    return SpellSlotMechanics.canUpcast(spellName, baseLevel, targetLevel);
  }

  /**
   * Resolve a character's class name to the class-table union, or null when the
   * stored value matches no known class.
   */
  private static normalizeClassName(raw: string | null): ClassName | null {
    const normalized = (raw ?? '').trim().toLowerCase();
    if (!normalized) return null;
    const match = (Object.keys(CLASS_SPELLCASTING) as ClassName[]).find(
      (name) => name.toLowerCase() === normalized,
    );
    return match ?? null;
  }

  /**
   * Return the slot row for a character/level, creating it from the real class
   * progression table when it is missing. Only missing levels are inserted;
   * existing rows (and their used counts) are never touched. When the class
   * grants no slots at that level, throws a BusinessLogicError naming the
   * cause instead of the generic "not found" refusal (#2459).
   */
  static async ensureSpellSlotRow(
    characterId: string,
    userId: string,
    slotLevelUsed: number,
  ): Promise<Pick<SpellSlot, 'id' | 'characterId' | 'spellLevel' | 'totalSlots' | 'usedSlots'>> {
    const [character] = await db
      .select({
        name: characters.name,
        class: characters.class,
        level: characters.level,
        classLevels: characters.classLevels,
      })
      .from(characters)
      .where(
        and(
          eq(characters.id, characterId),
          or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
        ),
      )
      .limit(1);

    if (!character) {
      throw new NotFoundError('Character', characterId);
    }

    const level = character.level && character.level > 0 ? character.level : 1;
    const fail = (reason: string): never => {
      throw new BusinessLogicError(
        `${character.name || 'Character'} has no level ${slotLevelUsed} spell slots (${reason})`,
        { characterId, class: character.class, level, slotLevelUsed },
      );
    };

    const className =
      this.normalizeClassName(character.class) ??
      fail(`unrecognized class "${character.class ?? 'unknown'}"`);

    // Multiclass characters use the PHB combined progression, not the
    // single-class table at total level (a Wizard 1 / Fighter 1 is caster
    // level 1, not Wizard 2).
    const classLevels = Array.isArray(character.classLevels)
      ? character.classLevels
          .map((entry) => {
            const raw = entry as { className?: unknown; level?: unknown };
            const name =
              typeof raw.className === 'string' ? this.normalizeClassName(raw.className) : null;
            const entryLevel = typeof raw.level === 'number' && raw.level > 0 ? raw.level : 0;
            return name && entryLevel > 0 ? { className: name, level: entryLevel } : null;
          })
          .filter((entry): entry is { className: ClassName; level: number } => entry !== null)
      : [];
    const multiclass = classLevels.length > 1;

    const calculation = multiclass
      ? SpellSlotMechanics.calculateMulticlassSpellSlots(classLevels)
      : SpellSlotMechanics.calculateSpellSlots(className, level);
    // #397: pact magic now seeds rows (SpellSlotMechanics.seedRowsForCharacter),
    // so a single-class warlock whose rows are missing gets the pact row
    // created here instead of refused. calculateSpellSlots alone still grants
    // warlocks no slots, hence the override below.
    let grantedSlots: Record<number, number> = calculation.slots;
    if (!multiclass && className === 'Warlock') {
      grantedSlots = Object.fromEntries(
        SpellSlotMechanics.seedRowsForCharacter(character.class, level, character.classLevels).map(
          (row) => [row.spellLevel, row.totalSlots],
        ),
      );
    } else if (!multiclass && (className === 'Fighter' || className === 'Rogue')) {
      // #420: third-caster status lives in character_subclasses, not on the
      // character row. A first cast before any re-sync must grant the
      // subclass rows instead of refusing. A mismatched or missing subclass
      // seeds no rows, leaving the refusal below intact. The lookup mirrors
      // syncSpellSlotTotals: raw character.class, the value setSubclass
      // stored.
      const subclassRows = character.class
        ? await db
            .select({ subclassName: characterSubclasses.subclassName })
            .from(characterSubclasses)
            .where(
              and(
                eq(characterSubclasses.characterId, characterId),
                eq(characterSubclasses.className, character.class),
              ),
            )
            .limit(1)
        : [];
      const seeded = SpellSlotMechanics.seedRowsForCharacter(
        character.class,
        level,
        character.classLevels,
        subclassRows[0]?.subclassName ?? null,
      );
      if (seeded.length > 0) {
        grantedSlots = Object.fromEntries(seeded.map((row) => [row.spellLevel, row.totalSlots]));
      }
    }
    const granted = grantedSlots[slotLevelUsed] ?? 0;
    if (granted <= 0) {
      fail(
        multiclass
          ? `multiclass caster level grants no level ${slotLevelUsed} spell slots`
          : `${className} ${level} grants no level ${slotLevelUsed} spell slots`,
      );
    }

    const existing = await db
      .select({ spellLevel: characterSpellSlots.spellLevel })
      .from(characterSpellSlots)
      .where(eq(characterSpellSlots.characterId, characterId));
    const existingLevels = new Set(existing.map((row) => row.spellLevel));
    const toInsert = Object.entries(grantedSlots)
      .filter(([slotLevel, total]) => total > 0 && !existingLevels.has(Number(slotLevel)))
      .map(([slotLevel, total]) => ({
        characterId,
        spellLevel: Number(slotLevel),
        totalSlots: total,
        usedSlots: 0,
      }));
    if (toInsert.length > 0) {
      await db
        .insert(characterSpellSlots)
        .values(toInsert)
        .onConflictDoNothing({
          target: [characterSpellSlots.characterId, characterSpellSlots.spellLevel],
        });
    }

    const [row] = await db
      .select({
        id: characterSpellSlots.id,
        characterId: characterSpellSlots.characterId,
        spellLevel: characterSpellSlots.spellLevel,
        totalSlots: characterSpellSlots.totalSlots,
        usedSlots: characterSpellSlots.usedSlots,
      })
      .from(characterSpellSlots)
      .where(
        and(
          eq(characterSpellSlots.characterId, characterId),
          eq(characterSpellSlots.spellLevel, slotLevelUsed),
        ),
      )
      .limit(1);

    if (!row) {
      throw new InternalServerError('Failed to initialize spell slots');
    }
    return row;
  }

  /**
   * Grant one spell slot of a level (#1233: Flexible Casting creating a spell slot). The
   * grant does not depend on the class progression table: a sorcerer may create any slot
   * up to 5th level, whether or not they hold slots of that level. Atomic upsert: the row
   * is created with one total slot, or its total grows by one. The created slot is a
   * total-slot grant, so it persists until a totals re-sync; it has no long-rest expiry.
   */
  static async grantSpellSlot(
    characterId: string,
    slotLevel: number,
    userId: string,
  ): Promise<SpellSlot> {
    if (!Number.isInteger(slotLevel) || slotLevel < 1 || slotLevel > 9) {
      throw new ValidationError('Spell level must be between 1 and 9');
    }
    const owned = await db
      .select({ id: characters.id })
      .from(characters)
      .where(
        and(
          eq(characters.id, characterId),
          or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
        ),
      )
      .limit(1);
    if (owned.length === 0) {
      throw new NotFoundError('Character not found');
    }
    const [row] = await db
      .insert(characterSpellSlots)
      .values({
        characterId,
        spellLevel: slotLevel,
        totalSlots: 1,
        usedSlots: 0,
      })
      .onConflictDoUpdate({
        target: [characterSpellSlots.characterId, characterSpellSlots.spellLevel],
        set: {
          totalSlots: sql`${characterSpellSlots.totalSlots} + 1`,
          updatedAt: new Date(),
        },
      })
      .returning();
    if (!row) {
      throw new InternalServerError('Failed to grant a spell slot');
    }
    return {
      id: row.id,
      characterId: row.characterId,
      spellLevel: row.spellLevel,
      totalSlots: row.totalSlots,
      usedSlots: row.usedSlots,
      remainingSlots: row.totalSlots - row.usedSlots,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  /**
   * Restore spell slots (long rest or specific restoration) with ownership verification
   * @param input - Restore spell slots input
   * @param userId - User ID for ownership check
   * @returns Result of restoration
   */
  static async restoreSpellSlots(
    input: RestoreSpellSlotsInput,
    userId: string,
  ): Promise<RestoreSpellSlotsResult> {
    const { characterId, level, amount } = input;

    // ⚡ Bolt: Consolidated character ownership verification and spell slot retrieval into a single query.
    // Using a LEFT JOIN from characters ensures we can verify ownership and fetch slots in one round-trip.
    type RestorableSlot = Pick<
      SpellSlot,
      'id' | 'characterId' | 'spellLevel' | 'totalSlots' | 'usedSlots'
    >;
    type RestoreSlotRow = { slot: RestorableSlot | null; charId: string };
    const results: RestoreSlotRow[] = await (db as any)
      .select({
        slot: characterSpellSlots,
        charId: characters.id,
      })
      .from(characters)
      .leftJoin(
        characterSpellSlots,
        and(
          eq(characterSpellSlots.characterId, characters.id),
          level !== undefined ? eq(characterSpellSlots.spellLevel, level) : undefined,
        ),
      )
      .where(
        and(
          eq(characters.id, characterId),
          or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
        ),
      );

    if (results.length === 0) {
      throw new NotFoundError('Character', characterId);
    }

    if (level !== undefined && (level < 1 || level > 9)) {
      throw new ValidationError('Spell level must be between 1 and 9', { level });
    }

    // Filter out null slots (from characters with no spell slot records)
    const slots = results
      .map((r) => r.slot)
      .filter((slot): slot is RestorableSlot => slot !== null);

    if (!slots || slots.length === 0) {
      return {
        characterId,
        slotsRestored: [],
        totalRestored: 0,
      };
    }

    const slotsToUpdate = slots.filter((s) => s.usedSlots > 0);

    if (slotsToUpdate.length === 0) {
      return {
        characterId,
        slotsRestored: [],
        totalRestored: 0,
      };
    }

    const slotsRestored = slotsToUpdate.map((slot) => {
      const restoredAmount =
        amount !== undefined && amount >= 0 ? Math.min(amount, slot.usedSlots) : slot.usedSlots;

      return {
        level: slot.spellLevel,
        restoredAmount,
      };
    });

    const totalRestored = slotsRestored.reduce((sum, r) => sum + r.restoredAmount, 0);

    // ⚡ Bolt: Optimized N+1 update loop into a single batch update query.
    // This reduces database round-trips from N (number of slot levels) to 1.
    // 🛡️ Sentinel: Incorporate ownership check into the batch UPDATE query for defense-in-depth
    await db
      .update(characterSpellSlots)
      .set({
        usedSlots:
          amount !== undefined && amount >= 0
            ? sql`GREATEST(0, ${characterSpellSlots.usedSlots} - ${amount})`
            : 0,
        updatedAt: new Date(),
      })
      .where(
        and(
          inArray(
            characterSpellSlots.id,
            slotsToUpdate.map((s) => s.id),
          ),
          eq(characterSpellSlots.characterId, characterId),
          exists(
            db
              .select()
              .from(characters)
              .where(
                and(
                  eq(characters.id, characterId),
                  or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
                ),
              ),
          ),
        ),
      );

    return {
      characterId,
      slotsRestored,
      totalRestored,
    };
  }

  /**
   * Get spell slot usage history with ownership verification
   * @param query - Usage query parameters
   * @param userId - User ID for ownership check
   * @returns Usage history
   */
  static async getSpellSlotUsageHistory(
    query: SpellSlotUsageQuery,
    userId: string,
  ): Promise<SpellSlotUsageHistory> {
    return SpellSlotDataAccess.getSpellSlotUsageHistory(query, userId);
  }

  /**
   * Initialize spell slots for a character based on their class and level with ownership verification
   * @param characterId - Character UUID
   * @param userId - User ID for ownership check
   * @param classes - Character's classes and levels
   * @returns Initialized spell slots
   */
  static async initializeSpellSlots(
    characterId: string,
    userId: string,
    classes: Array<{ className: ClassName; level: number }>,
  ): Promise<CharacterSpellSlots> {
    return SpellSlotDataAccess.initializeSpellSlots(characterId, userId, classes);
  }
}
