/**
 * Character Spell Service
 *
 * Handles character spell management operations including:
 * - Saving character spells to junction table
 * - Updating comma-separated spell columns for backward compatibility
 * - Parsing spell strings
 *
 * Extracted from CharacterService.
 *
 * @module server/services/character/character-spell-service
 */

import { TRPCError } from '@trpc/server';
import { and, eq, exists, inArray, or, sql, type SQL } from 'drizzle-orm';

import { grantAlwaysPreparedSubclassSpells } from './always-prepared-spell-grant.js';
import { db } from '../../../../db/client';
import {
  characterPermissions,
  characterSpells,
  characters,
  classes,
  classSpells,
  spells,
} from '../../../../db/schema/index';
import { THAUMATURGY_SPELL_ID } from '../../../../shared/racial-spell-ids';
import { racialSpellsOf } from '../../../../shared/racial-spells';
import { slugForLookup } from '../../../../shared/slug-for-lookup';
import { canonicalSpellId, RETIRED_SPELL_ID_TO_CANONICAL } from '../../../../shared/spell-aliases';
import { findSrdClass } from '../../../../shared/srd-class-data';
import { NotFoundError } from '../../lib/errors.js';

import type { Character } from '../../../../db/schema/index';

/**
 * Map any raw retired spell id to its canonical id; every other id passes
 * through unchanged. (#1803, #254.) A save that names a retired id keeps the spell under
 * the canonical id: migration 0043 removes the retired rows, and the canonical rows carry
 * the same class links, so class validation is unchanged. The map is in
 * shared/spell-aliases.ts, one source with the client's (#1909).
 */
export function mapRetiredSpellIdsToCanonical(spellIds: readonly string[]): string[] {
  return spellIds.map((id) => RETIRED_SPELL_ID_TO_CANONICAL[id] ?? id);
}

const SPELL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Maps a spell uuid, slug or display name to its `spells` row id; undefined when no row matches. */
export async function spellRefResolver(): Promise<(ref: string) => string | undefined> {
  const catalog = await db.select({ id: spells.id, name: spells.name }).from(spells);
  const bySlug = new Map(catalog.map((row) => [slugForLookup(row.name ?? ''), row.id]));
  return (ref) => (SPELL_UUID.test(ref) ? ref : bySlug.get(slugForLookup(canonicalSpellId(ref))));
}

/**
 * #2373: reads the refs of a comma list as spells of the catalog, each spell once, with the name
 * that the client's catalog knows it by. A list holds names, slugs or, in an old hero, uuids. A ref
 * that the catalog does not have stays as it is written, so no spell drops out. The key is the
 * catalog id; `id` is that id for a name, and the slug for a slug.
 */
export async function spellListReader(): Promise<
  (refs: readonly string[]) => Map<string, { id: string; name: string }>
> {
  const resolve = await spellRefResolver();
  const names = new Map(
    (await db.select({ id: spells.id, name: spells.name }).from(spells)).map((row) => [
      row.id,
      row.name,
    ]),
  );
  return (refs) => {
    const read = new Map<string, { id: string; name: string }>();
    for (const ref of refs) {
      const found = resolve(ref)?.toLowerCase() ?? ref;
      const key = RETIRED_SPELL_ID_TO_CANONICAL[found] ?? found;
      const name = names.get(key) ?? ref;
      const isSlug = ref === slugForLookup(ref) && !SPELL_UUID.test(ref);
      if (!read.has(key)) read.set(key, { id: isSlug ? ref : key, name });
    }
    return read;
  };
}

/**
 * #1896: the client sends a spell outside its id map as the spell's slug ("longstrider"). Each
 * slug resolves to its `spells` row by name. A slug no row matches fails the save with a clear
 * message; it never drops out of the save.
 */
async function resolveSpellSlugs(spellIds: readonly string[]): Promise<string[]> {
  if (spellIds.every((id) => SPELL_UUID.test(id))) return [...spellIds];
  const resolve = await spellRefResolver();
  const unknown = spellIds.filter((id) => resolve(id) === undefined);
  if (unknown.length > 0) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `Unknown spells: ${unknown.join(', ')}. Your saved spells were not changed.`,
    });
  }
  return spellIds.map((id) => resolve(id) as string);
}

/**
 * #2327: the cantrips of a save that the hero's race gives, so the class list does not decide them:
 * the fixed ones (Forest Gnome, Drow, Tiefling), and the one that a High Elf picks from the wizard
 * list. A High Elf's pick that is on the class list too needs no exception.
 */
async function racialCantripIds(
  hero: Pick<Character, 'race' | 'subrace'>,
  classId: string,
  spellIds: readonly string[],
): Promise<string[]> {
  const racial = racialSpellsOf(hero.race, hero.subrace);
  if (!racial || spellIds.length === 0) return [];
  const resolve = await spellRefResolver();
  const fixed = new Set(racial.cantrips.map((slug) => resolve(slug)));
  const ids = [...new Set(spellIds)].filter((id) => fixed.has(id));
  if (!racial.bonusCantrips) return ids;
  const lists = await db
    .select({ spellId: classSpells.spellId, classId: classes.id, className: classes.name })
    .from(classSpells)
    .innerJoin(classes, eq(classSpells.classId, classes.id))
    .innerJoin(spells, eq(classSpells.spellId, spells.id))
    .where(and(inArray(classSpells.spellId, [...spellIds]), eq(spells.level, 0)));
  const own = new Set(lists.filter((row) => row.classId === classId).map((row) => row.spellId));
  const picks = lists.filter(
    (row) => row.className.toLowerCase() === racial.bonusCantripSource && !own.has(row.spellId),
  );
  return [...ids, ...picks.slice(0, racial.bonusCantrips).map((row) => row.spellId)];
}

export class CharacterSpellService {
  /** #2136: the sheet names a spell by its catalog slug; `character_spells` keys it by uuid. */
  static async resolveSpellId(ref: string): Promise<string | undefined> {
    return SPELL_UUID.test(ref) ? ref : (await spellRefResolver())(ref);
  }

  /**
   * Write the `character_spells` rows of the leveled spells that only the text columns list: a
   * premade has no rows (#2291). The columns say what is prepared; with nothing there, the sheet
   * shows every known spell as prepared, so the rows say the same. The caller has checked ownership.
   */
  static async addRowsForListedSpells(
    character: Pick<Character, 'id' | 'class' | 'knownSpells' | 'preparedSpells'>,
  ): Promise<void> {
    const resolve = await spellRefResolver();
    const idsOf = (column: string | null): string[] =>
      this.parseSpells(column).flatMap((ref) => resolve(ref) ?? []);
    const prepared = new Set(idsOf(character.preparedSpells));
    const listed = [...new Set([...idsOf(character.knownSpells), ...prepared])].sort();
    const [classRow] = await db
      .select({ id: classes.id })
      .from(classes)
      .where(eq(sql`lower(${classes.name})`, (character.class ?? '').trim().toLowerCase()))
      .limit(1);
    if (!classRow || !listed.length) return;
    await db
      .insert(characterSpells)
      .values(
        listed.map((spellId) => ({
          characterId: character.id,
          spellId,
          sourceClassId: classRow.id,
          isPrepared: prepared.size === 0 || prepared.has(spellId),
        })),
      )
      .onConflictDoNothing();
  }

  /**
   * Prepare or unprepare one spell the character holds (#2136). The two stores change together:
   * `character_spells.is_prepared`, and the `characters.prepared_spells` column that every
   * reload reads. Entries for other spells stay as they are; an empty column is first filled
   * from the rows. The caller has checked ownership.
   */
  static async setSpellPrepared(
    characterId: string,
    spellId: string,
    isPrepared: boolean,
  ): Promise<{ id: string; isPrepared: boolean | null } | undefined> {
    const resolve = await spellRefResolver();
    return db.transaction(async (tx) => {
      // The same per-character lock as the spell save, so two toggles cannot lose one entry.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${characterId}::text, 0))`,
      );
      const [updated] = await tx
        .update(characterSpells)
        .set({ isPrepared, updatedAt: new Date() })
        .where(
          and(eq(characterSpells.characterId, characterId), eq(characterSpells.spellId, spellId)),
        )
        .returning({ id: characterSpells.id, isPrepared: characterSpells.isPrepared });
      if (!updated) return undefined;

      const [character] = await tx
        .select({ preparedSpells: characters.preparedSpells })
        .from(characters)
        .where(eq(characters.id, characterId))
        .for('update');
      const rows = await tx
        .select({
          spellId: characterSpells.spellId,
          name: spells.name,
          level: spells.level,
          isPrepared: characterSpells.isPrepared,
          isAlwaysPrepared: characterSpells.isAlwaysPrepared,
        })
        .from(characterSpells)
        .innerJoin(spells, eq(characterSpells.spellId, spells.id))
        .where(eq(characterSpells.characterId, characterId));

      const stored = (character?.preparedSpells ?? '')
        .split(',')
        .map((ref) => ref.trim())
        .filter(Boolean);
      const listed = stored.length
        ? stored
        : rows
            .filter((row) => row.level > 0 && row.isPrepared && !row.isAlwaysPrepared)
            .map((row) => row.name);
      const next = listed.filter((ref) => resolve(ref) !== spellId);
      const name = rows.find((row) => row.spellId === spellId)?.name;
      if (isPrepared && name) next.push(name);

      await tx
        .update(characters)
        .set({ preparedSpells: next.join(','), updatedAt: new Date() })
        .where(eq(characters.id, characterId));
      return updated;
    });
  }

  /**
   * Update character spells (comma-separated text fields)
   */
  static async updateSpells(
    characterId: string,
    userId: string,
    spellData: {
      cantrips?: string[];
      knownSpells?: string[];
      preparedSpells?: string[];
      ritualSpells?: string[];
    },
    options: { fillEmptyOnly?: boolean } = {},
  ): Promise<Character | null> {
    // Legacy spell columns are also populated by the character-create payload. The create-time
    // selection is authoritative, so this sync may only fill a column that is still NULL/empty.
    // Keep the condition in SQL so a concurrent create/update cannot be overwritten between a
    // read and a write.
    type LegacySpellColumn = 'cantrips' | 'knownSpells' | 'preparedSpells' | 'ritualSpells';
    const updates: Partial<Record<LegacySpellColumn, string | SQL<unknown>>> = {};

    const valueForColumn = (column: unknown, value: string): string | SQL<unknown> =>
      options.fillEmptyOnly
        ? sql`
            CASE
              WHEN ${column} IS NULL OR btrim(${column}) = ''
                THEN ${value}
              ELSE ${column}
            END`
        : value;

    if (spellData.cantrips !== undefined) {
      updates.cantrips = valueForColumn(characters.cantrips, spellData.cantrips.join(','));
    }
    if (spellData.knownSpells !== undefined) {
      updates.knownSpells = valueForColumn(characters.knownSpells, spellData.knownSpells.join(','));
    }
    if (spellData.preparedSpells !== undefined) {
      updates.preparedSpells = valueForColumn(
        characters.preparedSpells,
        spellData.preparedSpells.join(','),
      );
    }
    if (spellData.ritualSpells !== undefined) {
      updates.ritualSpells = valueForColumn(
        characters.ritualSpells,
        spellData.ritualSpells.join(','),
      );
    }

    // Direct update to characters table with ownership check
    const [updated] = await db
      .update(characters)
      .set({
        ...updates,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(characters.id, characterId),
          or(
            eq(characters.userId, userId),
            eq(characters.ownerId, userId),
            exists(
              db
                .select({ one: sql`1` })
                .from(characterPermissions)
                .where(
                  and(
                    eq(characterPermissions.characterId, characters.id),
                    eq(characterPermissions.userId, userId),
                    inArray(characterPermissions.permissionLevel, ['editor', 'owner']),
                  ),
                ),
            ),
          ),
        ),
      )
      .returning();

    return (updated as Character) || null;
  }

  /**
   * Parse comma-separated spell string to array
   */
  static parseSpells(spellString: string | null): string[] {
    if (!spellString || spellString.trim() === '') return [];
    return spellString
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }

  /**
   * Save character spells (junction table and character columns) with ownership verification.
   * This is a security-hardened method that replaces direct Supabase calls.
   */
  static async saveCharacterSpells(
    characterId: string,
    userId: string,
    spellIds: string[],
    className: string,
    preparedSpellIds?: string[],
  ): Promise<{ success: boolean; message: string }> {
    // #1909: the owner check runs first, so a caller who cannot edit the character learns
    // nothing about the catalog (an unknown spell or class is a 404 for them, not a 400).
    const character = await db.query.characters.findFirst({
      where: and(
        eq(characters.id, characterId),
        or(
          eq(characters.userId, userId),
          eq(characters.ownerId, userId),
          exists(
            db
              .select({ one: sql`1` })
              .from(characterPermissions)
              .where(
                and(
                  eq(characterPermissions.characterId, characters.id),
                  eq(characterPermissions.userId, userId),
                  inArray(characterPermissions.permissionLevel, ['editor', 'owner']),
                ),
              ),
          ),
        ),
      ),
    });
    if (!character) throw new NotFoundError('Character', characterId);

    // #1803: canonicalize retired ids before validation, so the save stores the
    // canonical spell. Applied to both arrays: `spells` and `prepared`.
    // #1896: a spell sent by slug resolves from the spells table first.
    const canonicalSpellIds = mapRetiredSpellIdsToCanonical(await resolveSpellSlugs(spellIds));
    const canonicalPreparedSpellIds =
      preparedSpellIds === undefined
        ? undefined
        : mapRetiredSpellIdsToCanonical(await resolveSpellSlugs(preparedSpellIds));

    // Get class ID
    const [classData] = await db
      .select({ id: classes.id })
      .from(classes)
      .where(eq(classes.name, className))
      .limit(1);

    if (!classData) {
      // The lookup above is exact, so only the canonical SRD name (what the client sends) can
      // mean "catalog not seeded yet". An alias such as "wizard" stays "Invalid class name".
      const srdClass = findSrdClass(className);
      const seedMissing = srdClass !== undefined && srdClass.name === className;
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: seedMissing
          ? `The spell catalog for ${srdClass.name} is not loaded on this server yet. Your saved spells were not changed.`
          : 'Invalid class name',
      });
    }

    // #1909: a Wizard prepares only from the spellbook, which is the `spells` sent in this save.
    if (className === 'Wizard' && canonicalPreparedSpellIds !== undefined) {
      const spellbook = new Set(canonicalSpellIds);
      const notInSpellbook = [...new Set(canonicalPreparedSpellIds)].filter(
        (id) => !spellbook.has(id),
      );
      if (notInSpellbook.length > 0) {
        const named = await db
          .select({ id: spells.id, name: spells.name })
          .from(spells)
          .where(inArray(spells.id, notInSpellbook));
        const nameById = new Map(named.map((s) => [s.id, s.name]));
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Not in the spellbook, so it cannot be prepared: ${notInSpellbook
            .map((id) => nameById.get(id) ?? id)
            .join(', ')}. Your saved spells were not changed.`,
        });
      }
    }

    const racialSpellIds = new Set<string>();
    if (canonicalSpellIds.includes(THAUMATURGY_SPELL_ID)) {
      const [catalogSpell] = await db
        .select({ id: spells.id })
        .from(spells)
        .where(
          and(
            eq(spells.id, THAUMATURGY_SPELL_ID),
            eq(spells.name, 'Thaumaturgy'),
            eq(spells.level, 0),
          ),
        )
        .limit(1);
      if (!catalogSpell)
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Thaumaturgy is temporarily unavailable. Your saved spells were not changed.',
        });
    }
    for (const id of await racialCantripIds(character, classData.id, canonicalSpellIds)) {
      racialSpellIds.add(id);
    }

    // Validate spells in batch if any were provided
    if (canonicalSpellIds.length > 0) {
      const validClassSpells = await db
        .select({
          spellId: classSpells.spellId,
          spellName: spells.name,
        })
        .from(classSpells)
        .innerJoin(spells, eq(classSpells.spellId, spells.id))
        .where(
          and(
            eq(classSpells.classId, classData.id),
            inArray(classSpells.spellId, canonicalSpellIds),
          ),
        );

      const validSpellIds = new Set(validClassSpells.map((s: { spellId: string }) => s.spellId));
      const invalidSpellIds = canonicalSpellIds.filter(
        (id) => !validSpellIds.has(id) && !racialSpellIds.has(id),
      );

      if (invalidSpellIds.length > 0) {
        // Get names for invalid spells for better error reporting
        const invalidSpellData = await db
          .select({ name: spells.name })
          .from(spells)
          .where(inArray(spells.id, invalidSpellIds));

        const invalidNames = invalidSpellData.map((s: { name: string | null }) => s.name);
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Invalid spells for ${className}: ${invalidNames.join(', ')}`,
        });
      }
    }

    await db.transaction(async (tx) => {
      // Same per-character lock as the always-prepared grant, so a save and a grant (or two
      // saves) for one character queue instead of racing on (character_id, spell_id).
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${characterId}::text, 0))`,
      );
      // Clear existing spells with ownership check in WHERE clause for defense-in-depth
      const deleted = await tx
        .delete(characterSpells)
        .where(
          and(
            eq(characterSpells.characterId, characterId),
            eq(characterSpells.sourceClassId, classData.id),
            exists(
              tx
                .select({ one: sql`1` })
                .from(characters)
                .where(
                  and(
                    eq(characters.id, characterId),
                    or(
                      eq(characters.userId, userId),
                      eq(characters.ownerId, userId),
                      exists(
                        tx
                          .select({ one: sql`1` })
                          .from(characterPermissions)
                          .where(
                            and(
                              eq(characterPermissions.characterId, characters.id),
                              eq(characterPermissions.userId, userId),
                              inArray(characterPermissions.permissionLevel, ['editor', 'owner']),
                            ),
                          ),
                      ),
                    ),
                  ),
                ),
            ),
          ),
        )
        .returning({ id: characterSpells.id });

      let insertedCount = 0;

      // The ownership check used to ride along inside an insert-select. Its projection
      // covered 5 of character_spells' 10 columns, so Drizzle rejected the statement
      // before it was ever sent -- every spell write on this path had been failing
      // since it shipped. Split into an explicit authorization query plus a plain
      // insert. The pattern is now banned outright by the insert-select rule in
      // eslint.config.js.
      if (canonicalSpellIds.length > 0) {
        const editable = await tx
          .select({ one: sql`1` })
          .from(characters)
          .where(
            and(
              eq(characters.id, characterId),
              or(
                eq(characters.userId, userId),
                eq(characters.ownerId, userId),
                exists(
                  tx
                    .select({ one: sql`1` })
                    .from(characterPermissions)
                    .where(
                      and(
                        eq(characterPermissions.characterId, characters.id),
                        eq(characterPermissions.userId, userId),
                        inArray(characterPermissions.permissionLevel, ['editor', 'owner']),
                      ),
                    ),
                ),
              ),
            ),
          )
          .limit(1);

        if (editable.length === 0) {
          throw new NotFoundError('Character', characterId);
        }

        // Still one query for the spell list rather than N: the insert-select was
        // reading rows out of class_spells, not just proving ownership.
        const grantable = await tx
          .select({ spellId: classSpells.spellId })
          .from(classSpells)
          .where(
            and(
              eq(classSpells.classId, classData.id),
              inArray(classSpells.spellId, canonicalSpellIds),
            ),
          );

        for (const spellId of racialSpellIds)
          if (!grantable.some((row) => row.spellId === spellId)) grantable.push({ spellId });

        // Dedupe by spellId so a class_spells table with duplicate rows never
        // produces duplicate (character_id, spell_id) inserts.
        // Sorted so concurrent saves take row locks in the same order.
        const dedupedGrantable = Array.from(
          new Map(grantable.map((row) => [row.spellId, row])).values(),
        ).sort((x, y) => x.spellId.localeCompare(y.spellId));

        if (dedupedGrantable.length > 0) {
          // #2710: when the caller sends an explicit prepared set, write
          // isPrepared per spell. When omitted, keep the old behaviour
          // (all true) so existing callers don't break.
          const preparedSet =
            canonicalPreparedSpellIds !== undefined ? new Set(canonicalPreparedSpellIds) : null;
          const inserted = await tx
            .insert(characterSpells)
            .values(
              dedupedGrantable.map((row) => ({
                characterId,
                spellId: row.spellId,
                sourceClassId: classData.id,
                isPrepared: preparedSet ? preparedSet.has(row.spellId) : true,
                sourceFeature: racialSpellIds.has(row.spellId) ? 'racial' : 'base',
              })),
            )
            .onConflictDoUpdate({
              target: [characterSpells.characterId, characterSpells.spellId],
              set: {
                isPrepared: sql`excluded.is_prepared OR ${characterSpells.isAlwaysPrepared}`,
                updatedAt: new Date(),
              },
            })
            .returning({ id: characterSpells.id });

          insertedCount = inserted.length;
        }
      }

      // ⚡ Bolt: Verify character existence/ownership only if no rows were affected by DELETE or INSERT.
      // This maintains the NotFoundError contract while skipping the extra query in most cases.
      if (deleted.length === 0 && (canonicalSpellIds.length === 0 || insertedCount === 0)) {
        const characterExists = await tx.query.characters.findFirst({
          where: and(
            eq(characters.id, characterId),
            or(
              eq(characters.userId, userId),
              eq(characters.ownerId, userId),
              exists(
                tx
                  .select({ one: sql`1` })
                  .from(characterPermissions)
                  .where(
                    and(
                      eq(characterPermissions.characterId, characters.id),
                      eq(characterPermissions.userId, userId),
                      inArray(characterPermissions.permissionLevel, ['editor', 'owner']),
                    ),
                  ),
              ),
            ),
          ),
          columns: { id: true },
        });

        if (!characterExists) {
          throw new NotFoundError('Character', characterId);
        }
      }
    });

    // ⚡ Bolt: Maintain data consistency by syncing with comma-separated columns on characters table.
    // Optimized to use SQL aggregation (string_agg) instead of fetching every spell row.
    // This reduces data transfer and memory usage by processing the concatenation in the database.
    // #211: the preparedSpells legacy column must hold only the prepared names, not every
    // leveled spell — the junction table's is_prepared flags are authoritative here.
    const [spellSummary] = await db
      .select({
        cantrips: sql<string>`string_agg(${spells.name}, ',') FILTER (WHERE ${spells.level} = 0)`,
        leveled: sql<string>`string_agg(${spells.name}, ',') FILTER (WHERE ${spells.level} > 0)`,
        prepared: sql<string>`string_agg(${spells.name}, ',') FILTER (WHERE ${spells.level} > 0 AND ${characterSpells.isPrepared})`,
      })
      .from(characterSpells)
      .innerJoin(spells, eq(characterSpells.spellId, spells.id))
      .innerJoin(characters, eq(characterSpells.characterId, characters.id))
      .where(
        and(
          eq(characterSpells.characterId, characterId),
          or(
            eq(characters.userId, userId),
            eq(characters.ownerId, userId),
            exists(
              db
                .select({ one: sql`1` })
                .from(characterPermissions)
                .where(
                  and(
                    eq(characterPermissions.characterId, characters.id),
                    eq(characterPermissions.userId, userId),
                  ),
                ),
            ),
          ),
        ),
      );

    // Update the character table columns directly with aggregated results
    await this.updateSpells(
      characterId,
      userId,
      {
        cantrips: spellSummary?.cantrips ? spellSummary.cantrips.split(',') : [],
        knownSpells: spellSummary?.leveled ? spellSummary.leveled.split(',') : [],
        preparedSpells: spellSummary?.prepared ? spellSummary.prepared.split(',') : [],
      },
      { fillEmptyOnly: true },
    );

    await grantAlwaysPreparedSubclassSpells(characterId, userId);

    return { success: true, message: 'Character spells saved successfully' };
  }
}
