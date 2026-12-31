/**
 * The choices a hero's levels give (#2232): which ones are owed, and taking one.
 *
 * The rules are in shared/level-up-choices.ts. This module reads the hero, asks them, and writes
 * the result. The client's word is never enough: every choice is checked against the locked row.
 *
 * @module server/services/progression/level-choice-service
 */
import { and, eq, or, sql } from 'drizzle-orm';

import { classPickHeroOf, takeClassPick } from './class-pick-service.js';
import {
  heroInFight,
  heroMaxHitPoints,
  inMilestoneCampaign,
  lockHeroForLevelChange,
} from './level-change.js';
import { countClassSpells, knowsEldritchBlast, learnSpells, spellOffer } from './spell-choice.js';
import { db } from '../../../../db/client';
import {
  characterLevelChoices,
  characters,
  characterStats,
  characterSubclasses,
} from '../../../../db/schema/index';
import { transactionContext } from '../../../../db/transaction-context';
import {
  FIRST_LEVEL_SUBCLASSES,
  hasSubclassFeatureChoice,
  storedFirstLevelSubclass,
} from '../../../../shared/class-feature-choices';
import { invocationRefusal, type InvocationHero } from '../../../../shared/eldritch-invocations';
import { huntersPreyOption } from '../../../../shared/hunters-prey';
import {
  abilityScoreIncreaseError,
  abilityScoreLevels,
  owedFeaturePicks,
  owedLevelChoices,
  owesOtherListSpells,
  SRD_SUBCLASSES,
  SUBCLASS_CHOICE_LEVELS,
  type AbilityScoreIncreases,
  type FeaturePickHero,
  type LevelChoice,
  type LevelChoiceResult,
  type LevelChoices,
  type OwedLevelChoice,
} from '../../../../shared/level-up-choices';
import { findSrdClass } from '../../../../shared/srd-class-data';
import { BusinessLogicError, NotFoundError } from '../../lib/errors.js';
import { recomputeStoredArmorClass } from '../character/character-armor-class.js';
import { invocationsOf } from '../character/eldritch-invocations.js';
import { huntersPreyOf } from '../character/hunters-prey.js';
import { parseClassLevels } from '../spell-slots/spell-slot-mechanics.js';
import { SubclassService } from '../subclass-service.js';

import type { Character } from '../../../../db/schema/index';
import type { ClassLevel, OwedClassPick } from '../../../../shared/class-picks';

type AbilityScoreChoice = Extract<LevelChoice, { kind: 'ability-score' }>;

/**
 * A hero made above level 1 has the ability score improvements of those levels in its starting
 * scores (#2125), so they are recorded as done. Runs with the insert of the hero.
 */
export async function recordStartingAbilityScoreLevels(
  tx: Pick<typeof db, 'insert'>,
  character: Pick<Character, 'id' | 'class' | 'level' | 'classLevels'>,
): Promise<void> {
  const entries = parseClassLevels(character.classLevels);
  const classLevels =
    entries.length > 1 ? entries : [{ className: character.class, level: character.level }];
  const rows = classLevels.flatMap((entry) => {
    const className = findSrdClass(entry.className)?.name;
    if (!className) return [];
    return abilityScoreLevels(className)
      .filter((level) => level <= entry.level)
      .map((classLevel) => ({
        characterId: character.id,
        className,
        classLevel,
        kind: 'ability-score' as const,
      }));
  });
  if (rows.length > 0) await tx.insert(characterLevelChoices).values(rows).onConflictDoNothing();
}

const invocationHero = async (character: Character): Promise<InvocationHero> => ({
  ...(await invocationsOf(character.id)),
  knowsEldritchBlast: await knowsEldritchBlast(character),
});

const featurePickHero = async (
  character: Character,
  classLevels: readonly ClassLevel[],
): Promise<FeaturePickHero> => {
  const has = (name: string): boolean => classLevels.some(({ className }) => className === name);
  return {
    ...(has('Ranger') ? { hunter: await huntersPreyOf(character.id) } : {}),
    ...(has('Warlock') ? { warlock: await invocationHero(character) } : {}),
    classPicks: classPickHeroOf(character, classLevels),
  };
};

/** The choices that a hero with two classes can make too. */
const FEATURE_PICKS: readonly LevelChoice['kind'][] = [
  'hunters-prey',
  'invocations',
  'fighting-style',
  'expertise',
  'metamagic',
];

/** #2413: the sheet and a backup read the wizard's choice string, so it says the new pick too. */
async function storeSubclassChoice(character: Character, className: string): Promise<void> {
  const own = FIRST_LEVEL_SUBCLASSES[className as keyof typeof FIRST_LEVEL_SUBCLASSES];
  if (!storedFirstLevelSubclass(character.classFeatures, className)) return;
  const features = character.classFeatures as Record<string, object>;
  await db
    .update(characters)
    .set({
      classFeatures: {
        ...features,
        [own.featureId]: { ...features[own.featureId], choice: own.option },
      },
    })
    .where(eq(characters.id, character.id));
}

/**
 * #2413: the subclass of a level-1 pick that gives nothing, or undefined. The wizard once offered
 * names with no feature in the library. The recorded row wins over the wizard's choice string.
 */
async function emptySubclassOf(
  character: Character,
  className: string,
  recorded: string | undefined,
): Promise<string | undefined> {
  if (SUBCLASS_CHOICE_LEVELS[className] !== 1) return undefined;
  const held = recorded ?? storedFirstLevelSubclass(character.classFeatures, className);
  if (!held || held === SRD_SUBCLASSES[className]) return undefined;
  const features = await SubclassService.subclassFeaturesUpTo(className, held, 20);
  return features.length === 0 ? held : undefined;
}

async function owedChoicesOf(character: Character): Promise<OwedLevelChoice[]> {
  // A hero with two classes owes only the picks inside a class feature (#2261). The others count the
  // hero's own level, so they wait for a level-up that knows both classes.
  const classLevels = parseClassLevels(character.classLevels);
  if (classLevels.length > 1)
    return owedFeaturePicks(await featurePickHero(character, classLevels));
  const className = findSrdClass(character.class)?.name;
  if (!className) return [];
  const [subclass] = await db
    .select({ name: characterSubclasses.subclassName })
    .from(characterSubclasses)
    .where(eq(characterSubclasses.characterId, character.id))
    .limit(1);
  const done = await db
    .select({ level: characterLevelChoices.classLevel })
    .from(characterLevelChoices)
    .where(
      and(
        eq(characterLevelChoices.characterId, character.id),
        eq(characterLevelChoices.className, className),
        eq(characterLevelChoices.kind, 'ability-score'),
      ),
    );
  return owedLevelChoices({
    className,
    level: character.level,
    hasSubclass: Boolean(subclass) || hasSubclassFeatureChoice(character.classFeatures),
    abilityScoreLevelsDone: done.map((row) => row.level),
    subclassName: subclass?.name,
    emptySubclass: await emptySubclassOf(character, className, subclass?.name),
    spellsHeld: await countClassSpells(character, className),
    featurePicks: await featurePickHero(character, [{ className, level: character.level }]),
  });
}

export class LevelChoiceService {
  /**
   * What the owner's hero owes, lowest level first. With an ability score improvement owed, also
   * the numbers the picker shows before the player confirms: the scores, and the hit points that
   * +1 and +2 Constitution give.
   */
  static async listOwed(characterId: string, userId: string): Promise<LevelChoices> {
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
    if (!character) throw new NotFoundError('Character', characterId);
    const owed = await owedChoicesOf(character);
    const className = findSrdClass(character.class)?.name ?? '';
    const owes = (kind: OwedLevelChoice['kind']): boolean =>
      owed.some((entry) => entry.kind === kind);
    return {
      owed,
      ...((await inMilestoneCampaign(character)) ? { milestone: true } : {}),
      ...(owed.length > 0 && (await heroInFight(characterId)) ? { inCombat: true } : {}),
      ...(owes('subclass') ? { subclass: await this.subclassOffer(character) } : {}),
      ...(owes('ability-score')
        ? { abilityScores: await this.abilityScoreNumbers(character) }
        : {}),
      ...(owes('cantrips') ? { cantrips: await spellOffer(character, className, 'cantrips') } : {}),
      ...(owes('spells') ? { spells: await spellOffer(character, className, 'spells') } : {}),
      ...(owesOtherListSpells(className, character.level, owed) ? { otherLists: true } : {}),
    };
  }

  private static async subclassOffer(character: Character): Promise<LevelChoices['subclass']> {
    const className = findSrdClass(character.class)?.name;
    if (!className) return undefined;
    const name = SRD_SUBCLASSES[className];
    const features = await SubclassService.subclassFeaturesUpTo(className, name, character.level);
    return {
      name,
      features: features.map((feature) => ({
        name: feature.featureName,
        level: feature.levelAcquired,
        description: feature.description,
      })),
    };
  }

  private static async abilityScoreNumbers(
    character: Character,
  ): Promise<LevelChoices['abilityScores']> {
    const [scores] = await db
      .select({
        strength: characterStats.strength,
        dexterity: characterStats.dexterity,
        constitution: characterStats.constitution,
        intelligence: characterStats.intelligence,
        wisdom: characterStats.wisdom,
        charisma: characterStats.charisma,
      })
      .from(characterStats)
      .where(eq(characterStats.characterId, character.id))
      .limit(1);
    if (!scores) return undefined;
    const maxHitPointsAt = await heroMaxHitPoints(character);
    const gain = (amount: number): number =>
      maxHitPointsAt(character.level, scores.constitution + amount) -
      maxHitPointsAt(character.level, scores.constitution);
    return {
      className: findSrdClass(character.class)?.name ?? '',
      scores,
      constitutionHitPoints: [gain(1), gain(2)],
    };
  }

  /**
   * Take one owed choice. One transaction with the hero row locked: a second press waits, then
   * finds the choice no longer owed.
   */
  static async choose(
    characterId: string,
    userId: string,
    choice: LevelChoice,
  ): Promise<LevelChoiceResult> {
    const afterCommit: Array<() => void> = [];
    const result = await db.transaction(async (tx) =>
      transactionContext.run({ database: tx, afterCommit }, async () => {
        const character = await lockHeroForLevelChange(characterId, userId, {
          inCombat: 'Make this choice after the fight ends',
          multiclass: FEATURE_PICKS.includes(choice.kind)
            ? undefined
            : 'A hero with two classes cannot make this choice here yet',
        });
        const owed = await owedChoicesOf(character);
        const entry = owed.find(
          ({ kind, level }) => kind === choice.kind && level === choice.level,
        );
        if (!entry) {
          throw new BusinessLogicError('This hero does not owe that choice', {
            reason: 'not_owed',
          });
        }
        let result: Omit<LevelChoiceResult, 'owed'> = { raised: {}, hitPointsGained: 0 };
        if (choice.kind === 'subclass') {
          const held = entry.kind === 'subclass' ? entry.held : undefined;
          result = await this.takeSubclass(character, userId, choice.subclassName, held);
        } else if (choice.kind === 'ability-score') {
          result = await this.raiseAbilityScores(character, choice);
        } else if (choice.kind === 'hunters-prey') {
          await this.takeHuntersPrey(character.id, choice);
        } else if (choice.kind === 'invocations') {
          await this.learnInvocations(
            character,
            choice.options,
            'count' in entry ? entry.count : 0,
          );
        } else if (
          choice.kind === 'fighting-style' ||
          choice.kind === 'expertise' ||
          choice.kind === 'metamagic'
        ) {
          await takeClassPick(character, entry as OwedClassPick, choice);
        } else {
          const className = findSrdClass(character.class)?.name ?? '';
          const count = 'count' in entry ? entry.count : 0;
          await learnSpells(character, className, choice.kind, choice.spellIds, count);
        }
        // Read again: the subclass spells and the picks are on the hero row now.
        const [changed] = await db
          .select()
          .from(characters)
          .where(eq(characters.id, characterId))
          .limit(1);
        return { ...result, owed: await owedChoicesOf(changed) };
      }),
    );
    for (const publish of afterCommit) publish();
    return result;
  }

  private static async takeSubclass(
    character: Character,
    userId: string,
    subclassName: string,
    held: string | undefined,
  ): Promise<Omit<LevelChoiceResult, 'owed'>> {
    const className = findSrdClass(character.class)?.name;
    if (!className || SRD_SUBCLASSES[className] !== subclassName) {
      throw new BusinessLogicError('This class cannot take that subclass here', {
        reason: 'not_allowed',
      });
    }
    // #2413: the empty subclass gave no feature and no spell, so only its row goes.
    if (held) {
      await db
        .delete(characterSubclasses)
        .where(
          and(
            eq(characterSubclasses.characterId, character.id),
            eq(characterSubclasses.className, className),
          ),
        );
    }
    const { hitPointsGained } = await SubclassService.setSubclass({
      characterId: character.id,
      className,
      subclassName,
      userId,
    });
    // After the hit points: they are counted from what the old choice string said.
    if (held) await storeSubclassChoice(character, className);
    return { raised: {}, hitPointsGained };
  }

  private static async takeHuntersPrey(
    characterId: string,
    { level, option }: Extract<LevelChoice, { kind: 'hunters-prey' }>,
  ): Promise<void> {
    const picked = huntersPreyOption(option);
    if (!picked?.inGame) {
      throw new BusinessLogicError(`${picked?.name ?? 'That option'} is not in the game yet`, {
        reason: 'not_allowed',
      });
    }
    // A row can be there: a pick that the game did not have.
    await this.storePick({
      characterId,
      className: 'Ranger',
      classLevel: level,
      kind: 'hunters-prey',
      choice: { option: picked.id },
    });
  }

  private static async learnInvocations(
    character: Character,
    options: readonly string[],
    owedCount: number,
  ): Promise<void> {
    const hero = await invocationHero(character);
    const refusal =
      (new Set(options).size !== options.length && 'The same invocation is there two times') ||
      (options.length > owedCount && `This hero can learn only ${owedCount} more`) ||
      options.map((id) => invocationRefusal(id, hero)).find((reason) => reason !== null);
    if (refusal) throw new BusinessLogicError(refusal, { reason: 'not_allowed' });
    await this.storePick({
      characterId: character.id,
      className: 'Warlock',
      // One row holds them all, at the level that gives the first ones.
      classLevel: 2,
      kind: 'invocations',
      choice: { options: [...hero.held, ...options] },
    });
  }

  private static async storePick(row: typeof characterLevelChoices.$inferInsert): Promise<void> {
    await db
      .insert(characterLevelChoices)
      .values(row)
      .onConflictDoUpdate({
        target: [
          characterLevelChoices.characterId,
          characterLevelChoices.className,
          characterLevelChoices.classLevel,
          characterLevelChoices.kind,
        ],
        set: { choice: row.choice },
      });
  }

  private static async raiseAbilityScores(
    character: Character,
    { level, increases }: AbilityScoreChoice,
  ): Promise<Omit<LevelChoiceResult, 'owed'>> {
    const className = findSrdClass(character.class)?.name;
    const [stats] = await db
      .select()
      .from(characterStats)
      .where(eq(characterStats.characterId, character.id))
      .limit(1)
      .for('update');
    if (!stats || !className) {
      throw new BusinessLogicError('Character has no stats', { reason: 'no_stats' });
    }
    const refusal = abilityScoreIncreaseError(stats, increases);
    if (refusal) throw new BusinessLogicError(refusal, { reason: 'not_allowed' });

    const raised = Object.fromEntries(
      Object.entries(increases).map(([ability, amount]) => [
        ability,
        stats[ability as keyof AbilityScoreIncreases] + amount,
      ]),
    ) as AbilityScoreIncreases;
    // A higher Constitution modifier counts for every level the hero has. The difference is added
    // to the stored maximum, so rolled hit points are kept.
    const maxHitPointsAt = await heroMaxHitPoints(character);
    const gained =
      maxHitPointsAt(character.level, raised.constitution ?? stats.constitution) -
      maxHitPointsAt(character.level, stats.constitution);

    await db
      .update(characterStats)
      .set({
        ...raised,
        maxHitPoints: sql`${characterStats.maxHitPoints} + ${gained}`,
        currentHitPoints: sql`case when ${characterStats.currentHitPoints} > 0 then ${characterStats.currentHitPoints} + ${gained} else ${characterStats.currentHitPoints} end`,
        updatedAt: new Date(),
      })
      .where(eq(characterStats.characterId, character.id));
    await db.insert(characterLevelChoices).values({
      characterId: character.id,
      className,
      classLevel: level,
      kind: 'ability-score',
      choice: increases,
    });
    await recomputeStoredArmorClass(character.id, { heroChanged: true });
    return { raised, hitPointsGained: gained };
  }
}
