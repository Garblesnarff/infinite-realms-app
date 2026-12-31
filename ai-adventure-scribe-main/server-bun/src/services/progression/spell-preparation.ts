/**
 * Prepare a spell, or take it off the list (#2327). 2014 5e: a cleric, druid or paladin prepares
 * from the whole class list, up to the highest level they have a slot for. A wizard prepares from
 * the spellbook only.
 *
 * @module server/services/progression/spell-preparation
 */
import { and, asc, eq, gt, inArray, or } from 'drizzle-orm';

import { heroInFight, lockHeroSpells } from './level-change.js';
import { db } from '../../../../db/client';
import {
  characters,
  characterSpells,
  characterStats,
  classes,
  classSpells,
  spells,
} from '../../../../db/schema/index';
import { transactionContext } from '../../../../db/transaction-context';
import { abilityModifier } from '../../../../shared/ability-modifier';
import { preparedSpellLimit, preparesFromClassList } from '../../../../shared/prepared-spells';
import { highestSpellLevel } from '../../../../shared/spell-slot-tables';
import { findSrdClass } from '../../../../shared/srd-class-data';
import { BusinessLogicError, NotFoundError } from '../../lib/errors.js';
import { grantAlwaysPreparedSubclassSpells } from '../character/always-prepared-spell-grant.js';
import { CharacterSpellService, spellRefResolver } from '../character/character-spell-service.js';
import { preparedToday } from '../dm/castable-spells.js';
import { parseClassLevels } from '../spell-slots/spell-slot-mechanics.js';

import type { Character } from '../../../../db/schema/index';

const refuse = (
  message: string,
  reason: 'not_allowed' | 'not_held' | 'limit' = 'not_allowed',
): never => {
  throw new BusinessLogicError(message, { reason });
};

const heldRow = async (characterId: string, spellId: string) =>
  (
    await db
      .select({
        isPrepared: characterSpells.isPrepared,
        isAlwaysPrepared: characterSpells.isAlwaysPrepared,
      })
      .from(characterSpells)
      .where(
        and(eq(characterSpells.characterId, characterId), eq(characterSpells.spellId, spellId)),
      )
  ).at(0);

/** The leveled spells of the hero that the player chose, one row each. The granted ones are not here. */
const chosenRows = async (characterId: string) =>
  db
    .select({ id: characterSpells.id, spellId: spells.id, isPrepared: characterSpells.isPrepared })
    .from(characterSpells)
    .innerJoin(spells, eq(characterSpells.spellId, spells.id))
    .where(
      and(
        eq(characterSpells.characterId, characterId),
        eq(characterSpells.isAlwaysPrepared, false),
        gt(spells.level, 0),
      ),
    );

/**
 * A cleric, druid or paladin holds what is prepared, and the class list has the rest. A row or a name
 * that stays after that would let the hero cast the spell in a fight, and with nothing prepared every
 * reader takes the whole of `known_spells` as prepared. The two stores change together: most heroes
 * have only the names. The spells of another class of the hero stay.
 */
async function keepOnlyPrepared(
  character: Pick<Character, 'id' | 'knownSpells'>,
  otherClasses: readonly string[],
): Promise<void> {
  const unprepared = (await chosenRows(character.id)).filter((row) => !row.isPrepared);
  const ofOtherClass = new Set(
    unprepared.length && otherClasses.length
      ? (
          await db
            .select({ spellId: classSpells.spellId })
            .from(classSpells)
            .innerJoin(classes, eq(classSpells.classId, classes.id))
            .where(
              and(
                inArray(classes.name, [...otherClasses]),
                inArray(
                  classSpells.spellId,
                  unprepared.map((row) => row.spellId),
                ),
              ),
            )
        ).map((row) => row.spellId)
      : [],
  );
  const gone = unprepared.filter((row) => !ofOtherClass.has(row.spellId)).map((row) => row.id);
  if (gone.length) await db.delete(characterSpells).where(inArray(characterSpells.id, gone));

  const kept = await db
    .select({ name: spells.name })
    .from(characterSpells)
    .innerJoin(spells, eq(characterSpells.spellId, spells.id))
    .where(and(eq(characterSpells.characterId, character.id), gt(spells.level, 0)))
    .orderBy(asc(spells.name));
  // A name that the catalog does not have stays as it is.
  const resolve = await spellRefResolver();
  const unknown = CharacterSpellService.parseSpells(character.knownSpells).filter(
    (ref) => resolve(ref) === undefined,
  );
  await db
    .update(characters)
    .set({
      knownSpells: [...unknown, ...kept.map((row) => row.name)].join(','),
      updatedAt: new Date(),
    })
    .where(eq(characters.id, character.id));
}

/** The class spell list and the slots decide what a cleric, druid or paladin can prepare. */
async function assertOnClassList(
  className: string,
  level: number,
  spell: { id: string; name: string; level: number },
): Promise<string> {
  const [listed] = await db
    .select({ classId: classSpells.classId })
    .from(classSpells)
    .innerJoin(classes, eq(classSpells.classId, classes.id))
    .where(and(eq(classes.name, className), eq(classSpells.spellId, spell.id)))
    .limit(1);
  if (!listed) return refuse(`${spell.name} is not on the ${className} spell list.`);
  if (spell.level > highestSpellLevel(className, level)) {
    refuse(
      `${spell.name} is a level ${spell.level} spell. Your hero has no level ${spell.level} spell slots yet.`,
    );
  }
  return listed.classId;
}

async function change(
  characterId: string,
  userId: string,
  spellRef: string,
  isPrepared: boolean,
): Promise<{ prepared: boolean }> {
  await lockHeroSpells(characterId);
  const [character] = await db
    .select()
    .from(characters)
    .where(
      and(
        eq(characters.id, characterId),
        or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
      ),
    )
    .limit(1)
    .for('update');
  if (!character) throw new NotFoundError('Character', characterId);

  const spellId = await CharacterSpellService.resolveSpellId(spellRef);
  const [spell] = spellId
    ? await db
        .select({ id: spells.id, name: spells.name, level: spells.level })
        .from(spells)
        .where(eq(spells.id, spellId))
    : [];
  if (!spell) return refuse('This spell is not in the game.', 'not_held');

  const srdClass = findSrdClass(character.class);
  const className = srdClass?.name ?? '';
  const [stats] = await db
    .select()
    .from(characterStats)
    .where(eq(characterStats.characterId, characterId))
    .limit(1);
  // A hero with one class can have an old number in `class_levels`; `level` is the right one.
  const classLevels = parseClassLevels(character.classLevels);
  const level =
    (classLevels.length > 1 &&
      classLevels.find((entry) => findSrdClass(entry.className)?.name === className)?.level) ||
    character.level;
  const ability = srdClass?.spellcasting?.ability;
  const limit = preparedSpellLimit(
    className,
    level,
    abilityModifier((ability && stats?.[ability]) ?? 10),
  );
  if (limit === null) return refuse(`${className || 'This class'} does not prepare spells.`);
  if (spell.level === 0) return refuse('A cantrip is always ready. You do not prepare it.');

  // 2014 5e: the list changes after a long rest, so never in a fight.
  if (await heroInFight(characterId)) refuse('Change your prepared spells after the fight ends.');

  const fromClassList = preparesFromClassList(className);
  const otherClasses = classLevels
    .map((entry) => findSrdClass(entry.className)?.name ?? '')
    .filter((name) => name && name !== className);
  // What the hero can cast today counts as prepared, and the sheet shows it so.
  const today = fromClassList ? await preparedToday(character) : [];

  // Most heroes have some or all of their spells only as names (#2291). Each one gets its row first,
  // or the limit below would not count it. The spells of a domain or an oath come before them: they
  // are always prepared, and an older hero has them as plain names too.
  await grantAlwaysPreparedSubclassSpells(characterId, userId);
  await CharacterSpellService.addRowsForListedSpells(character);
  if (fromClassList) {
    const resolve = await spellRefResolver();
    const ready = new Set(today.map((ref) => resolve(ref)));
    for (const isReady of [true, false]) {
      const ids = (await chosenRows(characterId))
        .filter((row) => ready.has(row.spellId) === isReady && row.isPrepared !== isReady)
        .map((row) => row.id);
      if (ids.length) {
        await db
          .update(characterSpells)
          .set({ isPrepared: isReady })
          .where(inArray(characterSpells.id, ids));
      }
    }
    await db
      .update(characters)
      .set({ preparedSpells: today.join(',') })
      .where(eq(characters.id, characterId));
  }
  const held = await heldRow(characterId, spell.id);
  if (held?.isAlwaysPrepared) {
    if (!isPrepared) refuse(`${spell.name} is always prepared. You cannot take it off the list.`);
    return { prepared: true };
  }
  if (!isPrepared) {
    if (!held) return { prepared: false };
    await CharacterSpellService.setSpellPrepared(characterId, spell.id, false);
    if (fromClassList) await keepOnlyPrepared(character, otherClasses);
    return { prepared: false };
  }
  if (held?.isPrepared) {
    // The row can say so when the text column, which the sheet reads, does not.
    await CharacterSpellService.setSpellPrepared(characterId, spell.id, true);
    return { prepared: true };
  }

  if (!fromClassList && !held) refuse(`${spell.name} is not in your spellbook.`, 'not_held');
  const classId = fromClassList ? await assertOnClassList(className, level, spell) : undefined;
  // Always-prepared spells and cantrips do not count against the limit.
  const prepared = (await chosenRows(characterId)).filter((row) => row.isPrepared).length;
  if (prepared >= limit) {
    const tooMany = prepared - limit + 1;
    refuse(
      `Your hero can prepare ${limit} ${limit === 1 ? 'spell' : 'spells'}. Take ${tooMany === 1 ? 'one' : tooMany} off the list first.`,
      'limit',
    );
  }
  if (classId && !held) {
    await db
      .insert(characterSpells)
      .values({ characterId, spellId: spell.id, sourceClassId: classId, isPrepared: false });
  }
  await CharacterSpellService.setSpellPrepared(characterId, spell.id, true);
  if (fromClassList) await keepOnlyPrepared(character, otherClasses);
  return { prepared: true };
}

/** One transaction with the hero locked, so two presses cannot pass the limit together. */
export async function prepareSpell(
  ...args: Parameters<typeof change>
): Promise<{ prepared: boolean }> {
  return db.transaction((tx) =>
    transactionContext.run({ database: tx, afterCommit: [] }, () => change(...args)),
  );
}
