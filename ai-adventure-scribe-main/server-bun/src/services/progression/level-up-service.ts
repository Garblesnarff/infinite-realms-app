/**
 * Level Up Service
 *
 * Handles character level-up logic, including HP increases,
 * Ability Score Improvements (ASI), and milestone leveling.
 *
 * @module server/services/progression/level-up-service
 */

import { eq, and, or, exists, sql } from 'drizzle-orm';

import { heroMaxHitPoints, lockHeroForLevelChange } from './level-change.js';
import { ProgressionMechanics } from './progression-mechanics.js';
import { db } from '../../../../db/client';
import {
  experienceEvents,
  levelProgression,
  characters,
  characterStats,
  characterHitDice,
} from '../../../../db/schema/index';
import { transactionContext } from '../../../../db/transaction-context';
import { findSrdClassForHitPoints } from '../../../../shared/level-1-hit-points';
import { abilityScoreLevels } from '../../../../shared/level-up-choices';
import { levelUpReady } from '../../../../shared/xp-tables';
import { NotFoundError, ValidationError, BusinessLogicError } from '../../lib/errors.js';
import { grantAlwaysPreparedSubclassSpells } from '../character/always-prepared-spell-grant.js';
import { ClassFeaturesService } from '../class-features-service.js';
import { ProgressionService } from '../progression-service.js';
import { SpellSlotDataAccess } from '../spell-slots/spell-slot-data-access.js';
import { parseClassLevels } from '../spell-slots/spell-slot-mechanics.js';

import type {
  LevelUpInput,
  LevelUpResult,
  HitPointIncrease,
  ClassFeature,
} from '../../types/progression.js';

export class LevelUpService {
  /**
   * #2213: the player's Level Up button. One level for each call, only when the XP has reached
   * it, out of combat. Hit points take the class average. Ability score, subclass and new-spell
   * choices are not made here.
   */
  static async levelUpWhenReady(characterId: string, userId: string): Promise<LevelUpResult> {
    // One transaction, so a failure part-way leaves the hero at the old level, and the row
    // lock makes a second press wait and then read the new level.
    const afterCommit: Array<() => void> = [];
    const result = await db.transaction(async (tx) =>
      transactionContext.run({ database: tx, afterCommit }, async () => {
        const character = await lockHeroForLevelChange(characterId, userId, {
          inCombat: 'Level up after the fight ends',
          multiclass: 'Level up each class on the Advancement tab',
        });
        if (!levelUpReady(character.level ?? 1, character.experiencePoints ?? 0)) {
          throw new BusinessLogicError('Not enough XP for the next level', { reason: 'xp' });
        }

        await ProgressionService.initializeProgression(characterId, userId);
        return this.levelUp({ characterId }, userId);
      }),
    );
    for (const publish of afterCommit) publish();
    return result;
  }

  /**
   * Perform a level-up for a character
   */
  static async levelUp(input: LevelUpInput, userId: string): Promise<LevelUpResult> {
    const { characterId, hpRoll, featSelected, spellsLearned } = input;

    // Get character
    const character = await db.query.characters.findFirst({
      where: and(
        eq(characters.id, characterId),
        or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
      ),
      with: {
        stats: true,
      },
    });

    if (!character) {
      throw new NotFoundError('Character', characterId);
    }

    if (!character.stats) {
      throw new BusinessLogicError('Character has no stats', { characterId });
    }

    // The sheet's level is the truth: the progression row does not follow every level writer.
    const oldLevel = character.level ?? 1;
    const newLevel = oldLevel + 1;

    if (newLevel > 20) {
      throw new BusinessLogicError('Character is already at maximum level (20)', {
        characterId,
        currentLevel: oldLevel,
      });
    }

    // Calculate HP increase
    const className = character.class || 'Fighter';
    const dieType = ProgressionMechanics.getHitDieType(className);
    const conModifier = ProgressionMechanics.calculateConModifier(character.stats.constitution);
    const averageRoll = Math.floor(parseInt(dieType.substring(1)) / 2) + 1;
    const roll = hpRoll || ProgressionMechanics.rollHitDie(dieType, true);
    // One level of the same formula creation uses (Hill Dwarf, Draconic and Tough included),
    // added to the stored maximum so earlier rolled hit points are kept.
    const maxHitPointsAt = await heroMaxHitPoints({ ...character, class: className });
    const constitution = character.stats.constitution;
    const hpGained = findSrdClassForHitPoints(className)
      ? Math.max(
          1,
          maxHitPointsAt(newLevel, constitution) -
            maxHitPointsAt(oldLevel, constitution) +
            (hpRoll ? hpRoll - averageRoll : 0),
        )
      : Math.max(1, roll + conModifier);

    // Claim the level first: a second press that read the same level writes nothing.
    const claimed = await db
      .update(characters)
      .set({ level: newLevel, updatedAt: new Date() })
      .where(
        and(
          eq(characters.id, characterId),
          eq(characters.level, oldLevel),
          or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
        ),
      )
      .returning({ id: characters.id });
    if (claimed.length === 0) {
      throw new BusinessLogicError('This level was already applied', { reason: 'stale' });
    }

    const hpIncrease: HitPointIncrease = {
      roll,
      conModifier,
      totalGained: hpGained,
    };

    // ⚡ Bolt: Parallelize level and progression updates.
    // #273: XP is cumulative in 2014 rules -- levelling up never removes surplus XP.
    const newTotalXp = Math.max(
      character.experiencePoints ?? 0,
      ProgressionMechanics.getXPForLevel(newLevel),
    );
    const charUpdate = db
      .update(characters)
      .set({
        level: newLevel,
        experiencePoints: newTotalXp,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(characters.id, characterId),
          or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
        ),
      );

    const progressionUpdate = db
      .update(levelProgression)
      .set({
        currentLevel: newLevel,
        currentXp: newTotalXp,
        totalXp: newTotalXp,
        xpToNextLevel: ProgressionMechanics.calculateXPToNextLevel(newLevel, newTotalXp),
        lastLevelUp: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(levelProgression.characterId, characterId),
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

    await Promise.all([charUpdate, progressionUpdate]);

    // The gain is added to whatever is stored.
    await db
      .update(characterStats)
      .set({
        maxHitPoints: sql`${characterStats.maxHitPoints} + ${hpGained}`,
        currentHitPoints: sql`case when ${characterStats.currentHitPoints} > 0 then ${characterStats.currentHitPoints} + ${hpGained} else ${characterStats.currentHitPoints} end`,
        updatedAt: new Date(),
      })
      .where(eq(characterStats.characterId, characterId));

    const [singleClass, ...otherClasses] = parseClassLevels(character.classLevels);
    if (singleClass && otherClasses.length === 0 && Array.isArray(character.classLevels)) {
      await db
        .update(characters)
        .set({
          classLevels: character.classLevels.map((entry) => ({
            ...(entry as Record<string, unknown>),
            level: newLevel,
          })),
        })
        .where(eq(characters.id, characterId));
    }
    if (character.totalLevel != null) {
      await db
        .update(characters)
        .set({ totalLevel: newLevel })
        .where(eq(characters.id, characterId));
    }
    await db
      .update(characterHitDice)
      .set({ totalDice: newLevel })
      .where(eq(characterHitDice.characterId, characterId));

    // #270: the new level may grant more (or fewer) slots. Totals come from
    // the single slot source; spent slots survive, clamped to the new total.
    await SpellSlotDataAccess.syncSpellSlotTotals(characterId, userId);
    await ClassFeaturesService.grantFeaturesForLevel(characterId, className, newLevel, userId);
    await grantAlwaysPreparedSubclassSpells(characterId, userId);

    // Get class features for this level (placeholder)
    const newClassFeatures: ClassFeature[] = [];
    if (abilityScoreLevels(className).includes(newLevel)) {
      newClassFeatures.push({
        name: 'Ability Score Improvement',
        level: newLevel,
        description: 'Increase one ability score by 2, or two ability scores by 1 each',
      });
    }

    return {
      characterId,
      oldLevel,
      newLevel,
      hpIncrease,
      featSelected,
      newClassFeatures,
      newSpells: spellsLearned,
      proficiencyBonus: ProgressionMechanics.calculateProficiencyBonus(newLevel),
      timestamp: new Date(),
    };
  }

  /**
   * Set character level directly (milestone leveling)
   */
  static async setLevel(
    characterId: string,
    level: number,
    userId: string,
    reason?: string,
  ): Promise<{ oldLevel: number; newLevel: number }> {
    if (level < 1 || level > 20) {
      throw new ValidationError('Level must be between 1 and 20', { level });
    }

    // Get current progression
    const results = await db
      .select({ progression: levelProgression })
      .from(levelProgression)
      .innerJoin(characters, eq(levelProgression.characterId, characters.id))
      .where(
        and(
          eq(levelProgression.characterId, characterId),
          or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
        ),
      )
      .limit(1);

    let progression = results[0]?.progression;

    if (!progression) {
      progression = await ProgressionService.initializeProgression(characterId, userId);
    }

    const oldLevel = progression.currentLevel;
    const newTotalXp = ProgressionMechanics.getXPForLevel(level);

    // ⚡ Bolt: Parallelize independent database updates for milestone leveling.
    // Progression update, character level update, and event logging are independent operations.
    // 🛡️ Sentinel: Added .returning() and check for updated rows to prevent unauthorized access success.
    const progressionUpdate = db
      .update(levelProgression)
      .set({
        currentLevel: level,
        currentXp: newTotalXp,
        totalXp: newTotalXp,
        xpToNextLevel: ProgressionMechanics.calculateXPToNextLevel(level, newTotalXp),
        lastLevelUp: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(levelProgression.characterId, characterId),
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

    const charUpdate = db
      .update(characters)
      .set({
        level,
        experiencePoints: newTotalXp,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(characters.id, characterId),
          or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
        ),
      )
      .returning();

    // Was an insert-select projecting 5 of experience_events' 7 columns, which
    // Drizzle rejects at build time -- milestone level-ups have never written an
    // XP event. The progression UPDATE carries the same ownership filter, so
    // gating the insert on its result keeps the authorization guarantee.
    const [progRows] = await Promise.all([progressionUpdate, charUpdate]);

    if (progRows.length === 0) {
      // 🛡️ Sentinel: Throw NotFoundError for unauthorized access to mask resource existence.
      throw new NotFoundError('Character progression', characterId);
    }

    await db.insert(experienceEvents).values({
      characterId,
      sessionId: null,
      xpGained: 0,
      source: 'milestone',
      description: reason || `Milestone level set to ${level}`,
    });

    // #270: same re-sync as levelUp — a milestone set can raise or lower the
    // granted slot totals.
    await SpellSlotDataAccess.syncSpellSlotTotals(characterId, userId);
    await grantAlwaysPreparedSubclassSpells(characterId, userId);

    return { oldLevel, newLevel: level };
  }
}
