/**
 * Level Up Service
 *
 * What a level gives, and the two ways to get one: the Level Up button and a set level.
 *
 * @module server/services/progression/level-up-service
 */

import { and, eq, exists, gt, inArray, or, sql } from 'drizzle-orm';

import { heroMaxHitPoints, inMilestoneCampaign, lockHeroForLevelChange } from './level-change.js';
import { ProgressionMechanics } from './progression-mechanics.js';
import { db } from '../../../../db/client';
import {
  experienceEvents,
  levelProgression,
  characters,
  characterStats,
  characterFeatures,
  characterHitDice,
  classFeaturesLibrary,
} from '../../../../db/schema/index';
import { transactionContext } from '../../../../db/transaction-context';
import { findSrdClassForHitPoints } from '../../../../shared/level-1-hit-points';
import { abilityScoreLevels } from '../../../../shared/level-up-choices';
import { levelUpReady } from '../../../../shared/xp-tables';
import { NotFoundError, ValidationError, BusinessLogicError } from '../../lib/errors.js';
import {
  clearAlwaysPreparedSubclassSpells,
  grantAlwaysPreparedSubclassSpells,
} from '../character/always-prepared-spell-grant.js';
import { ClassFeaturesService } from '../class-features-service.js';
import { ProgressionService } from '../progression-service.js';
import { SpellSlotDataAccess } from '../spell-slots/spell-slot-data-access.js';
import { parseClassLevels } from '../spell-slots/spell-slot-mechanics.js';

import type { Character, CharacterStats } from '../../../../db/schema/index';
import type {
  LevelUpInput,
  LevelUpResult,
  HitPointIncrease,
  ClassFeature,
  SetLevelResult,
} from '../../types/progression.js';

export class LevelUpService {
  /**
   * #2213: the player's Level Up button. One level for each call, only when the XP has reached
   * it, out of combat, and not in a milestone campaign. Hit points take the class average.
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
        if (await inMilestoneCampaign(character)) {
          throw new BusinessLogicError('This campaign gives levels at milestones, not for XP', {
            reason: 'milestone',
          });
        }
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

    const hpIncrease = await this.applyLevel(character, character.stats, newLevel, userId, hpRoll);

    // Get class features for this level (placeholder)
    const newClassFeatures: ClassFeature[] = [];
    if (abilityScoreLevels(character.class || 'Fighter').includes(newLevel)) {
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
   * Put the hero at any level (#2232): Quick Level Set, and the way up in a milestone campaign.
   * Up gives everything the levels on the way give. Down takes the numbers and the features of
   * the lost levels back. The choices the player made stay, so they are not owed again.
   */
  static async setLevel(
    characterId: string,
    level: number,
    userId: string,
    reason?: string,
  ): Promise<SetLevelResult> {
    if (!Number.isInteger(level) || level < 1 || level > 20) {
      throw new ValidationError('Level must be between 1 and 20', { level });
    }
    const afterCommit: Array<() => void> = [];
    const result = await db.transaction(async (tx) =>
      transactionContext.run({ database: tx, afterCommit }, async () => {
        const character = await lockHeroForLevelChange(characterId, userId, {
          inCombat: 'Change the level after the fight ends',
          multiclass: 'A hero with two classes changes level one class at a time',
        });
        const oldLevel = character.level ?? 1;
        if (level === oldLevel) return { oldLevel, newLevel: level, hitPointsGained: 0 };

        const [stats] = await db
          .select()
          .from(characterStats)
          .where(eq(characterStats.characterId, characterId))
          .limit(1);
        if (!stats) throw new BusinessLogicError('Character has no stats', { characterId });

        await ProgressionService.initializeProgression(characterId, userId);
        const { totalGained } = await this.applyLevel(character, stats, level, userId);
        await db.insert(experienceEvents).values({
          characterId,
          sessionId: null,
          xpGained: 0,
          source: 'milestone',
          description: reason || `Level set to ${level}`,
        });
        return { oldLevel, newLevel: level, hitPointsGained: totalGained };
      }),
    );
    for (const publish of afterCommit) publish();
    return result;
  }

  /**
   * The one owner of what a level gives (#2232): level, XP, hit points, hit dice, spell slots,
   * features and always-prepared spells. Level Up and setLevel both end here. The choices a level
   * gives are not made here; LevelChoiceService works them out from the sheet.
   */
  private static async applyLevel(
    character: Character,
    stats: Pick<CharacterStats, 'constitution'>,
    newLevel: number,
    userId: string,
    hpRoll?: number,
  ): Promise<HitPointIncrease> {
    const characterId = character.id;
    // The sheet's level is the truth: the progression row does not follow every level writer.
    const oldLevel = character.level ?? 1;
    const className = character.class || 'Fighter';
    const ownedHero = and(
      eq(characters.id, characterId),
      or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
    );

    const dieType = ProgressionMechanics.getHitDieType(className);
    const conModifier = ProgressionMechanics.calculateConModifier(stats.constitution);
    const averageRoll = Math.floor(parseInt(dieType.substring(1)) / 2) + 1;
    const roll = hpRoll || ProgressionMechanics.rollHitDie(dieType, true);
    // The same formula creation uses (Hill Dwarf, Draconic and Tough included), as a difference
    // on the stored maximum so earlier rolled hit points are kept.
    const maxHitPointsAt = await heroMaxHitPoints({ ...character, class: className });
    const levels = newLevel - oldLevel;
    const byFormula = findSrdClassForHitPoints(className)
      ? maxHitPointsAt(newLevel, stats.constitution) -
        maxHitPointsAt(oldLevel, stats.constitution) +
        (hpRoll ? hpRoll - averageRoll : 0)
      : levels * Math.max(1, roll + conModifier);
    const hpGained = levels > 0 ? Math.max(levels, byFormula) : byFormula;

    // #273: XP is cumulative in 2014 rules, so a higher level never removes surplus XP. A lower
    // level goes to its own threshold: with more, Level Up would be ready again at once.
    const threshold = ProgressionMechanics.getXPForLevel(newLevel);
    const newTotalXp =
      levels > 0 ? Math.max(character.experiencePoints ?? 0, threshold) : threshold;

    // Claim the level first: a second press that read the same level writes nothing.
    const [singleClass, ...otherClasses] = parseClassLevels(character.classLevels);
    const oneClassEntry =
      singleClass && otherClasses.length === 0 && Array.isArray(character.classLevels);
    const claimed = await db
      .update(characters)
      .set({
        level: newLevel,
        experiencePoints: newTotalXp,
        ...(character.totalLevel != null ? { totalLevel: newLevel } : {}),
        ...(oneClassEntry
          ? {
              classLevels: (character.classLevels as Record<string, unknown>[]).map((entry) => ({
                ...entry,
                level: newLevel,
              })),
            }
          : {}),
        updatedAt: new Date(),
      })
      .where(and(ownedHero, eq(characters.level, oldLevel)))
      .returning({ id: characters.id });
    if (claimed.length === 0) {
      throw new BusinessLogicError('This level was already applied', { reason: 'stale' });
    }

    await db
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
          exists(db.select().from(characters).where(ownedHero)),
        ),
      );

    // A hero at 0 stays at 0. The damage taken stays the same, so a level down and up does not
    // heal. A lower level cannot kill.
    const newMaximum = sql`greatest(1, ${characterStats.maxHitPoints} + ${hpGained})`;
    await db
      .update(characterStats)
      .set({
        maxHitPoints: newMaximum,
        currentHitPoints: sql`case when ${characterStats.currentHitPoints} > 0 then least(${newMaximum}, greatest(1, ${characterStats.currentHitPoints} + ${hpGained})) else ${characterStats.currentHitPoints} end`,
        updatedAt: new Date(),
      })
      .where(eq(characterStats.characterId, characterId));
    await db
      .update(characterHitDice)
      .set({ totalDice: newLevel, usedDice: sql`least(${characterHitDice.usedDice}, ${newLevel})` })
      .where(eq(characterHitDice.characterId, characterId));

    // #270: the new level may grant more (or fewer) slots. Totals come from
    // the single slot source; spent slots survive, clamped to the new total.
    await SpellSlotDataAccess.syncSpellSlotTotals(characterId, userId);
    if (levels < 0) {
      await clearAlwaysPreparedSubclassSpells(character);
      await db
        .delete(characterFeatures)
        .where(
          and(
            eq(characterFeatures.characterId, characterId),
            inArray(
              characterFeatures.featureId,
              db
                .select({ id: classFeaturesLibrary.id })
                .from(classFeaturesLibrary)
                .where(gt(classFeaturesLibrary.levelAcquired, newLevel)),
            ),
          ),
        );
    }
    for (let level = oldLevel + 1; level <= newLevel; level += 1) {
      await ClassFeaturesService.grantFeaturesForLevel(characterId, className, level, userId);
    }
    await grantAlwaysPreparedSubclassSpells(characterId, userId);
    return { roll, conModifier, totalGained: hpGained };
  }
}
