/**
 * Subclass Service
 *
 * Extracted from ClassFeaturesService.
 * Handles D&D 5E subclass selection, availability, and character subclass tracking.
 * Follows PHB subclass progression rules.
 *
 * @module server/services/subclass-service
 */

import { eq, and, asc, exists, lte, or, sql } from 'drizzle-orm';

import { grantAlwaysPreparedSubclassSpells } from './character/always-prepared-spell-grant.js';
import { recomputeStoredArmorClass } from './character/character-armor-class.js';
import { ClassFeaturesService } from './class-features-service.js';
import { heroMaxHitPoints, lockHeroSpells } from './progression/level-change.js';
import { classLevelOf } from './progression/limited-feature-uses.js';
import { SpellSlotDataAccess } from './spell-slots/spell-slot-data-access.js';
import { parseClassLevels } from './spell-slots/spell-slot-mechanics.js';
import { db } from '../../../db/client';
import {
  characters,
  characterStats,
  characterSubclasses,
  classFeaturesLibrary,
} from '../../../db/schema/index';
import { transactionContext } from '../../../db/transaction-context';
import { ALWAYS_PREPARED_SUBCLASS_SPELLS } from '../../../shared/always-prepared-subclass-spells';
import { findSrdClass } from '../../../shared/srd-class-data';
import {
  NotFoundError,
  ConflictError,
  ValidationError,
  BusinessLogicError,
} from '../lib/errors.js';
import { SUBCLASS_CHOICE_LEVELS, AVAILABLE_SUBCLASSES } from '../types/class-features.js';

import type { Character, ClassFeatureLibrary } from '../../../db/schema/index';
import type {
  SetSubclassInput,
  SetSubclassResult,
  CharacterSubclass,
  AvailableSubclasses,
} from '../types/class-features.js';

export class SubclassService {
  /**
   * Get the level at which a class chooses its subclass
   */
  static getSubclassChoiceLevel(className: string): number {
    return SUBCLASS_CHOICE_LEVELS[className] || 3;
  }

  /**
   * Set a character's subclass. One transaction with the hero row locked: the table has no unique
   * key, so the lock is what stops two requests from both adding a subclass (#2232).
   */
  static async setSubclass(
    input: SetSubclassInput & { userId: string },
  ): Promise<SetSubclassResult> {
    await this.verifyCharacterOwnership(input.characterId, input.userId);
    const outer = transactionContext.getStore();
    const afterCommit = outer?.afterCommit ?? [];
    const result = await db.transaction(async (tx) =>
      transactionContext.run({ database: tx, afterCommit }, () => this.setSubclassLocked(input)),
    );
    if (!outer) for (const publish of afterCommit) publish();
    return result;
  }

  private static async setSubclassLocked(
    input: SetSubclassInput & { userId: string },
  ): Promise<SetSubclassResult> {
    const { characterId, className, subclassName, userId } = input;
    await lockHeroSpells(characterId);
    const [character] = await db
      .select()
      .from(characters)
      .where(eq(characters.id, characterId))
      .for('update');
    if (!character) throw new NotFoundError('Character', characterId);

    // Verify subclass is valid for the class
    const validSubclasses = AVAILABLE_SUBCLASSES[className];
    if (!validSubclasses || !validSubclasses.includes(subclassName)) {
      throw new ValidationError(`${subclassName} is not a valid subclass for ${className}`, {
        className,
        subclassName,
        validSubclasses,
      });
    }

    // Check if subclass already set for this class
    const existing = await db.query.characterSubclasses.findFirst({
      where: and(
        eq(characterSubclasses.characterId, characterId),
        eq(characterSubclasses.className, className),
      ),
    });

    if (existing) {
      throw new ConflictError(
        `Character already has subclass ${existing.subclassName} for ${className}. Subclass choices are permanent.`,
        { existingSubclass: existing.subclassName, className },
      );
    }

    // The hero's own level, never the caller's word (#2232).
    const level = this.levelInClass(character, className);
    const requiredLevel = this.getSubclassChoiceLevel(className);
    if (level < requiredLevel) {
      throw new BusinessLogicError(
        `${className} chooses subclass at level ${requiredLevel}. Character is level ${level}.`,
        { className, requiredLevel, characterLevel: level },
      );
    }

    // Read before the subclass row exists: Draconic Resilience changes the formula.
    const maxHitPointsBefore = await heroMaxHitPoints(character);

    // Set the subclass.
    // The insert-select projected 4 of character_subclasses' 6 columns and Drizzle
    // rejected it, so choosing a subclass never persisted. verifyCharacterOwnership
    // at the top of this method is the authorization; this is just the write.
    await db.insert(characterSubclasses).values({
      characterId,
      className,
      subclassName,
      chosenAtLevel: level,
    });

    // #420: grant spell slots at once. A Fighter who picks Eldritch Knight
    // (or a Rogue who picks Arcane Trickster) gains third-caster rows
    // immediately instead of waiting for a level-up re-sync; the sync reads
    // the just-written subclass row above. The sync is an idempotent
    // upsert+prune, so non-caster subclasses are unaffected.
    await SpellSlotDataAccess.syncSpellSlotTotals(characterId, userId);

    const hitPointsGained = await this.addSubclassHitPoints(character, maxHitPointsBefore);
    if (hitPointsGained > 0) await recomputeStoredArmorClass(characterId, { heroChanged: true });

    // Every feature up to the hero's level: a hero that picks late has passed some of them.
    const subclassFeatures = await this.subclassFeaturesUpTo(className, subclassName, level);

    // Grant subclass features
    // ⚡ Bolt: Optimized to grant all subclass features in a single batch operation.
    // This reduces database round-trips from O(N) to O(1).
    const featureIds = subclassFeatures.map((f) => f.id);
    await ClassFeaturesService.grantFeaturesBatch(characterId, featureIds, level, userId);
    if (ALWAYS_PREPARED_SUBCLASS_SPELLS[subclassName]) {
      await grantAlwaysPreparedSubclassSpells(characterId, userId);
    }

    const newFeatures = subclassFeatures;

    return {
      subclass: subclassName,
      newFeatures,
      hitPointsGained,
      message: `Subclass ${subclassName} chosen for ${className}. Granted ${newFeatures.length} features.`,
    };
  }

  /** A stored one-entry classLevels can be older than the hero's level, so only two or more count. */
  private static levelInClass(character: Character, className: string): number {
    if (parseClassLevels(character.classLevels).length > 1) {
      return classLevelOf(character, className);
    }
    return findSrdClass(character.class)?.name === className ? character.level : 0;
  }

  /** The features a subclass gives from its first level to `level`, lowest level first. */
  static async subclassFeaturesUpTo(
    className: string,
    subclassName: string,
    level: number,
  ): Promise<ClassFeatureLibrary[]> {
    return db
      .select()
      .from(classFeaturesLibrary)
      .where(
        and(
          eq(classFeaturesLibrary.className, className),
          eq(classFeaturesLibrary.subclassName, subclassName),
          lte(classFeaturesLibrary.levelAcquired, level),
        ),
      )
      .orderBy(asc(classFeaturesLibrary.levelAcquired), asc(classFeaturesLibrary.featureName));
  }

  /** Add what the new subclass row changes in the hero's maximum (Draconic Resilience). */
  private static async addSubclassHitPoints(
    character: Character,
    before: (level: number, constitution: number) => number,
  ): Promise<number> {
    const [stats] = await db
      .select({ constitution: characterStats.constitution })
      .from(characterStats)
      .where(eq(characterStats.characterId, character.id))
      .limit(1);
    if (!stats) return 0;
    const after = await heroMaxHitPoints(character);
    const gained =
      after(character.level, stats.constitution) - before(character.level, stats.constitution);
    if (gained > 0) {
      await db
        .update(characterStats)
        .set({
          maxHitPoints: sql`${characterStats.maxHitPoints} + ${gained}`,
          currentHitPoints: sql`case when ${characterStats.currentHitPoints} > 0 then ${characterStats.currentHitPoints} + ${gained} else ${characterStats.currentHitPoints} end`,
          updatedAt: new Date(),
        })
        .where(eq(characterStats.characterId, character.id));
    }
    return gained;
  }

  /**
   * Get character's subclass for a given class
   */
  static async getCharacterSubclass(
    characterId: string,
    className: string,
    userId: string,
  ): Promise<CharacterSubclass | null> {
    if (userId) {
      await this.verifyCharacterOwnership(characterId, userId);
    }

    const subclass = await db.query.characterSubclasses.findFirst({
      where: and(
        eq(characterSubclasses.characterId, characterId),
        eq(characterSubclasses.className, className),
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
    });

    return subclass || null;
  }

  /**
   * Get available subclasses for a class
   */
  static getAvailableSubclasses(className: string): AvailableSubclasses {
    const subclasses = AVAILABLE_SUBCLASSES[className] || [];

    return {
      className,
      subclasses,
    };
  }

  /**
   * Verify user owns the character (direct owner or shared owner field).
   * Throws NOT_FOUND to avoid disclosing character existence.
   */
  private static async verifyCharacterOwnership(
    characterId: string,
    userId: string,
  ): Promise<void> {
    const character = await db.query.characters.findFirst({
      where: and(
        eq(characters.id, characterId),
        or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
      ),
    });

    if (!character) {
      throw new NotFoundError('Character', characterId);
    }
  }
}
