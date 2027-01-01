/**
 * Write always-prepared subclass spells (Life Domain, Oath of Devotion)
 * onto character_spells. The names come from the shared table the client
 * reads. Rows are is_always_prepared, so they do not count against the
 * prepared limit. Missing catalog spells are skipped; a second call adds
 * only spells the new level grants.
 */

import { and, eq, inArray, or, sql } from 'drizzle-orm';

import { db } from '../../../../db/client';
import {
  characters,
  characterSpells,
  characterSubclasses,
  classes,
  spells,
} from '../../../../db/schema/index';
import {
  ALWAYS_PREPARED_SUBCLASS_SPELLS,
  alwaysPreparedSpellNames,
} from '../../../../shared/always-prepared-subclass-spells';
import { subclassFromClassFeatureChoices } from '../../../../shared/class-feature-choices';
import { logger } from '../../lib/logger.js';
import { AVAILABLE_SUBCLASSES } from '../../types/class-features.js';
import { parseClassLevels } from '../spell-slots/spell-slot-mechanics.js';

import type { Character } from '../../../../db/schema/index';

function classLevelFor(
  character: { class: string | null; level: number | null; classLevels: unknown },
  className: string,
): number {
  // Spell slots use character.level for one class and the classLevels
  // entries only when there is more than one. Level-up writes
  // characters.level and leaves classLevels as stored at creation, so a
  // single-class paladin must be read the same way or later oath spells
  // never arrive.
  const parsed = parseClassLevels(character.classLevels);
  if (parsed.length > 1) {
    const match = parsed.find((entry) => entry.className.toLowerCase() === className.toLowerCase());
    if (match) return match.level;
  }
  return character.level ?? 1;
}

interface PreparedTarget {
  classId: string;
  catalog: { id: string; name: string; level: number }[];
}

/**
 * #2232: take the granted spells back before a lower level; the grant below then adds the ones that
 * level still gives. A spell the player also picked stays, as a normal spell. The caller holds the
 * hero's lock and has checked the owner.
 */
export async function clearAlwaysPreparedSubclassSpells(
  character: Pick<Character, 'id' | 'knownSpells'>,
): Promise<void> {
  const granted = await db
    .select({ id: characterSpells.id, name: spells.name, source: characterSpells.sourceFeature })
    .from(characterSpells)
    .innerJoin(spells, eq(characterSpells.spellId, spells.id))
    .where(
      and(
        eq(characterSpells.characterId, character.id),
        eq(characterSpells.isAlwaysPrepared, true),
      ),
    );
  if (granted.length === 0) return;
  await db
    .update(characterSpells)
    .set({ isAlwaysPrepared: false, updatedAt: new Date() })
    .where(
      inArray(
        characterSpells.id,
        granted.map((row) => row.id),
      ),
    );
  const added = granted.filter((row) => row.source === 'always-prepared');
  if (added.length === 0) return;
  await db.delete(characterSpells).where(
    inArray(
      characterSpells.id,
      added.map((row) => row.id),
    ),
  );
  const gone = new Set(added.map((row) => row.name.toLowerCase()));
  const known = (character.knownSpells ?? '').split(',').map((name) => name.trim());
  await db
    .update(characters)
    .set({
      knownSpells: known.filter((name) => name && !gone.has(name.toLowerCase())).join(','),
      updatedAt: new Date(),
    })
    .where(eq(characters.id, character.id));
}

type SubclassHolder = Pick<Character, 'id' | 'class' | 'level' | 'classLevels' | 'classFeatures'>;

async function alwaysPreparedBySubclass(
  character: SubclassHolder,
): Promise<Array<{ className: string; names: readonly string[] }>> {
  const recorded = await db
    .select({
      className: characterSubclasses.className,
      subclassName: characterSubclasses.subclassName,
    })
    .from(characterSubclasses)
    .where(eq(characterSubclasses.characterId, character.id));

  const targets = recorded.filter((row) => ALWAYS_PREPARED_SUBCLASS_SPELLS[row.subclassName]);
  if (targets.length === 0 && character.class) {
    const fromChoices = subclassFromClassFeatureChoices(
      character.classFeatures,
      AVAILABLE_SUBCLASSES[character.class] ?? [],
    );
    if (fromChoices && ALWAYS_PREPARED_SUBCLASS_SPELLS[fromChoices]) {
      targets.push({ className: character.class, subclassName: fromChoices });
    }
  }
  return targets.map(({ className, subclassName }) => ({
    className,
    names: alwaysPreparedSpellNames(subclassName, classLevelFor(character, className)),
  }));
}

/**
 * The spells that the hero's domain, circle or oath keeps prepared at this level. An older hero can
 * have them as plain names, with no row that says so (#2327).
 */
export const alwaysPreparedNames = async (character: SubclassHolder): Promise<string[]> =>
  (await alwaysPreparedBySubclass(character)).flatMap(({ names }) => names);

export async function grantAlwaysPreparedSubclassSpells(
  characterId: string,
  userId: string,
): Promise<void> {
  const [character] = await db
    .select({
      id: characters.id,
      class: characters.class,
      level: characters.level,
      classLevels: characters.classLevels,
      classFeatures: characters.classFeatures,
      knownSpells: characters.knownSpells,
    })
    .from(characters)
    .where(
      and(
        eq(characters.id, characterId),
        or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
      ),
    )
    .limit(1);
  if (!character) return;

  const prepared: PreparedTarget[] = [];
  const namesToAdd: string[] = [];
  for (const { className, names } of await alwaysPreparedBySubclass(character)) {
    if (names.length === 0) continue;

    const [classRow] = await db
      .select({ id: classes.id })
      .from(classes)
      .where(eq(sql`lower(${classes.name})`, className.toLowerCase()))
      .limit(1);
    if (!classRow) continue;

    const catalog = await db
      .select({ id: spells.id, name: spells.name, level: spells.level })
      .from(spells)
      .where(inArray(spells.name, names));

    const foundNames = new Set(catalog.map((spell) => spell.name));
    const missingNames = names.filter((name) => !foundNames.has(name));
    if (missingNames.length > 0) {
      logger.warn({
        event: 'ALWAYS_PREPARED_SPELL_MISSING',
        missing: missingNames,
        count: missingNames.length,
      });
    }

    if (catalog.length === 0) continue;

    prepared.push({ classId: classRow.id, catalog });
    for (const spell of catalog) namesToAdd.push(spell.name);
  }

  if (prepared.length > 0) {
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${characterId}::text, 0))`,
      );
      for (const entry of prepared) {
        await tx
          .insert(characterSpells)
          .values(
            [...entry.catalog]
              .sort((x, y) => x.id.localeCompare(y.id))
              .map((spell) => ({
                characterId,
                spellId: spell.id,
                sourceClassId: entry.classId,
                isPrepared: true,
                isAlwaysPrepared: true,
                sourceFeature: 'always-prepared',
                spellLevelLearned: spell.level,
              })),
          )
          .onConflictDoUpdate({
            target: [characterSpells.characterId, characterSpells.spellId],
            set: { isAlwaysPrepared: true, isPrepared: true, updatedAt: new Date() },
          });
      }
    });
  }

  if (namesToAdd.length === 0) return;
  const known = (character.knownSpells ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  const knownKeys = new Set(known.map((name) => name.toLowerCase()));
  const appended = namesToAdd.filter((name) => !knownKeys.has(name.toLowerCase()));
  if (appended.length === 0) return;

  await db
    .update(characters)
    .set({
      knownSpells: [...known, ...appended].join(','),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(characters.id, characterId),
        or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
      ),
    );
}
