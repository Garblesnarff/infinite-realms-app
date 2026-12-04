/**
 * The #253 racial-bonus backfill, applied twice against a real Postgres.
 *
 * The unit suite for `scripts/backfill-racial-ability-bonuses.ts` drives the apply with a
 * fake SQL client, so it proves the query construction and nothing about what Postgres
 * ends up holding. This suite seeds three characters, runs the real `runBackfill` with
 * `--apply` twice, and reads the rows back:
 *
 *   - a REPAIR row: a Hill Dwarf Fighter saved before the #250 fix with base scores;
 *   - a MANUAL-REVIEW row: the same shape, but the character was edited after the fix
 *     (`updated_at`), so it may already hold the bonus and must not be touched;
 *   - a CORRECT row: a Hill Dwarf already at the score cap, so there is nothing to add.
 *
 * Only the read path is adapted: `runBackfill` reads through a Supabase client, so the
 * adapter below answers `.from(t).select(cols).range(a, b)` with a real SELECT against the
 * scratch database, limited to this suite's rows. The writes are the script's own
 * transaction (`applyPlanAtomically`) through `DATABASE_URL`, and the ledger is the real
 * `data_repairs` table from migration 0047.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, expect, test } from 'bun:test';
import postgres from 'postgres';

import { describeWithDb, hasRealDb, realDbUrl } from './fixtures/real-db.js';

// A computed specifier keeps the server typecheck from following the script into the client's
// `@/` aliases (src/data/races), which the server tsconfig does not map. The shape below is the
// part of the script's API this suite calls.
interface BackfillScript {
  applyPlanAtomically(sql: unknown, plan: unknown): Promise<void>;
  runBackfill(options: {
    dryRun: boolean;
    client: unknown;
    progressFile: string;
    excludedCampaignIds: string[];
    expectRepairSet?: number | null;
  }): Promise<{
    summary: { needingRepair: number; needsManualReview: number; alreadyCorrect: number };
    breakdown: { repairSet: number; alreadyApplied: number };
    applied: number;
    failed: number;
  }>;
}
const SCRIPT_PATH = '../../../../scripts/backfill-racial-ability-bonuses.js';
const script: BackfillScript | null = hasRealDb
  ? ((await import(SCRIPT_PATH)) as BackfillScript)
  : null;

const USER_ID = `racial-backfill-user-${process.pid}`;
// Before the #250 cutoff (2026-10-11T08:29:14Z), so the rows are backfill candidates.
const CREATED_BEFORE_FIX = '2026-10-01T12:00:00Z';
const EDITED_BEFORE_FIX = '2026-10-05T12:00:00Z';
const EDITED_AFTER_FIX = '2026-11-01T12:00:00Z';

if (!hasRealDb) {
  console.warn('[racial-bonus-backfill] SKIPPED: set DATABASE_URL to a scratch Postgres to run.');
}

describeWithDb('racial-bonus backfill apply, twice, on a real database (#253)', () => {
  const sql = hasRealDb ? postgres(realDbUrl, { max: 2, onnotice: () => {} }) : (null as never);
  let progressDir: string;
  let repairId: string;
  let reviewId: string;
  let correctId: string;
  let seededIds: string[] = [];
  let previousDatabaseUrl: string | undefined;

  /**
   * One page of a table, as real rows scoped to this suite. Fixed statements (no string-built
   * SQL): the script's `columns` argument is ignored, so a page holds every column, a superset of
   * what the script reads. Pages are ordered by a unique key, as the script asks.
   */
  async function readPage(table: string, offset: number, limit: number): Promise<unknown[]> {
    const ids = seededIds;
    switch (table) {
      case 'characters':
        return [
          ...(await sql`SELECT * FROM characters WHERE user_id = ${USER_ID} ORDER BY id OFFSET ${offset} LIMIT ${limit}`),
        ];
      case 'character_stats':
        return [
          ...(await sql`SELECT * FROM character_stats WHERE character_id = ANY(${ids}::uuid[]) ORDER BY id OFFSET ${offset} LIMIT ${limit}`),
        ];
      case 'game_sessions':
        return [
          ...(await sql`SELECT * FROM game_sessions WHERE character_id = ANY(${ids}::uuid[]) ORDER BY id OFFSET ${offset} LIMIT ${limit}`),
        ];
      case 'character_equipment':
        return [
          ...(await sql`SELECT * FROM character_equipment WHERE character_id = ANY(${ids}::uuid[]) ORDER BY id OFFSET ${offset} LIMIT ${limit}`),
        ];
      case 'inventory_items':
        return [
          ...(await sql`SELECT * FROM inventory_items WHERE character_id = ANY(${ids}::uuid[]) ORDER BY id OFFSET ${offset} LIMIT ${limit}`),
        ];
      case 'character_subclasses':
        return [
          ...(await sql`SELECT * FROM character_subclasses WHERE character_id = ANY(${ids}::uuid[]) ORDER BY id OFFSET ${offset} LIMIT ${limit}`),
        ];
      case 'data_repairs':
        return [
          ...(await sql`SELECT * FROM data_repairs WHERE character_id = ANY(${ids}::uuid[]) ORDER BY character_id OFFSET ${offset} LIMIT ${limit}`),
        ];
      case 'starter_character_templates':
        return [
          ...(await sql`SELECT * FROM starter_character_templates ORDER BY id OFFSET ${offset} LIMIT ${limit}`),
        ];
      default:
        throw new Error(`readPage: unexpected table ${table}`);
    }
  }

  /** A Supabase-shaped read client over real SELECTs, limited to this suite's rows. */
  const readClient = () =>
    ({
      from: (table: string) => ({
        select: (_columns: string) => ({
          order: (_orderBy: string) => ({
            range: async (from: number, to: number) => ({
              data: await readPage(table, from, to - from + 1),
              error: null,
            }),
          }),
        }),
      }),
    }) as never;

  async function seedCharacter(updatedAt: string, constitution: number, wisdom: number) {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO characters (user_id, name, race, subrace, class, level, created_at, updated_at)
      VALUES (${USER_ID}, 'Backfill Fixture', 'Dwarf', 'Hill Dwarf', 'Fighter', 1,
              ${CREATED_BEFORE_FIX}, ${updatedAt})
      RETURNING id`;
    const id = (row as { id: string }).id;
    await sql`
      INSERT INTO character_stats (character_id, strength, dexterity, constitution, intelligence,
                                   wisdom, charisma, armor_class, max_hit_points, current_hit_points)
      VALUES (${id}, 12, 14, ${constitution}, 11, ${wisdom}, 9, 12, 12, 12)`;
    return id;
  }

  async function statsOf(id: string) {
    const [row] = await sql`
      SELECT strength, dexterity, constitution, intelligence, wisdom, charisma,
             armor_class, max_hit_points, current_hit_points
      FROM character_stats WHERE character_id = ${id}`;
    return row as Record<string, number>;
  }

  async function ledgerFor(ids: string[]) {
    return sql<{ character_id: string; repair_name: string; previous: any; new: any }[]>`
      SELECT character_id, repair_name, previous, new FROM data_repairs
      WHERE character_id = ANY(${ids}::uuid[]) ORDER BY character_id`;
  }

  beforeAll(async () => {
    previousDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = realDbUrl;
    progressDir = mkdtempSync(join(tmpdir(), 'racial-backfill-'));
    repairId = await seedCharacter(EDITED_BEFORE_FIX, 13, 10);
    reviewId = await seedCharacter(EDITED_AFTER_FIX, 13, 10);
    correctId = await seedCharacter(EDITED_BEFORE_FIX, 20, 20);
    seededIds = [repairId, reviewId, correctId];
  });

  afterAll(async () => {
    if (hasRealDb) {
      await sql`DELETE FROM data_repairs WHERE character_id = ANY(${seededIds}::uuid[])`;
      await sql`DELETE FROM character_stats WHERE character_id = ANY(${seededIds}::uuid[])`;
      await sql`DELETE FROM characters WHERE user_id = ${USER_ID}`;
      await sql.end({ timeout: 5 });
      process.env.DATABASE_URL = previousDatabaseUrl;
    }
    if (progressDir) rmSync(progressDir, { recursive: true, force: true });
  });

  test('plans one repair, one manual review and one correct row', async () => {
    const result = await script!.runBackfill({
      dryRun: true,
      client: readClient(),
      progressFile: join(progressDir, 'dry.json'),
      excludedCampaignIds: [],
    });
    expect(result.summary.needingRepair).toBe(1);
    expect(result.summary.needsManualReview).toBe(1);
    expect(result.summary.alreadyCorrect).toBe(1);
    expect(result.breakdown.repairSet).toBe(1);
    expect(result.applied).toBe(0);
    expect(await statsOf(repairId)).toMatchObject({ constitution: 13, wisdom: 10 });
  });

  test('applies once, then a second run with no progress file changes nothing', async () => {
    const run = (progressFile: string, expectRepairSet: number) =>
      script!.runBackfill({
        dryRun: false,
        client: readClient(),
        progressFile,
        excludedCampaignIds: [],
        expectRepairSet,
      });

    // The count guard stops the run before the first write.
    await expect(run(join(progressDir, 'wrong.json'), 2)).rejects.toThrow(
      /does not match the plan's repair set/,
    );
    expect(await statsOf(repairId)).toMatchObject({ constitution: 13, wisdom: 10 });
    expect(await ledgerFor(seededIds)).toHaveLength(0);

    // Run 1: Hill Dwarf = CON +2, WIS +1; AC stays 12 (DEX is unchanged); HP 12 -> 13.
    const first = await run(join(progressDir, 'first.json'), 1);
    expect(first.applied).toBe(1);
    expect(first.failed).toBe(0);
    expect(await statsOf(repairId)).toEqual({
      strength: 12,
      dexterity: 14,
      constitution: 15,
      intelligence: 11,
      wisdom: 11,
      charisma: 9,
      armor_class: 12,
      max_hit_points: 13,
      current_hit_points: 13,
    });

    // Run 2: a different, empty progress file, so only the ledger can stop a repeat.
    // The repaired row still looks like it lacks the bonus to planRow (15 + 2 != 15).
    await expect(run(join(progressDir, 'second-wrong.json'), 1)).rejects.toThrow(
      /does not match the plan's repair set \(0\)/,
    );
    const second = await run(join(progressDir, 'second.json'), 0);
    expect(second.breakdown.alreadyApplied).toBe(1);
    expect(second.breakdown.repairSet).toBe(0);
    expect(second.applied).toBe(0);

    // End state: the repair row was repaired exactly once; the other two rows never moved.
    expect(await statsOf(repairId)).toMatchObject({
      constitution: 15,
      wisdom: 11,
      max_hit_points: 13,
    });
    expect(await statsOf(reviewId)).toMatchObject({
      constitution: 13,
      wisdom: 10,
      max_hit_points: 12,
    });
    expect(await statsOf(correctId)).toMatchObject({
      constitution: 20,
      wisdom: 20,
      max_hit_points: 12,
    });

    const ledger = await ledgerFor(seededIds);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]?.character_id).toBe(repairId);
    expect(ledger[0]?.repair_name).toBe('racial-ability-bonuses-253');
    expect(ledger[0]?.previous).toMatchObject({
      scores: { constitution: 13, wisdom: 10 },
      armorClass: 12,
      maxHitPoints: 12,
      currentHitPoints: 12,
    });
    expect(ledger[0]?.new).toMatchObject({
      scores: { constitution: 15, wisdom: 11 },
      armorClass: 12,
      maxHitPoints: 13,
      currentHitPoints: 13,
    });
  });

  test('the ledger primary key rolls the transaction back when a row is already recorded', async () => {
    // The plan-time ledger read can be stale. Seed a row whose stats still match the plan (so the
    // optimistic check passes) but whose ledger row exists: only the ledger insert can stop it.
    const guardedId = await seedCharacter(EDITED_BEFORE_FIX, 13, 10);
    seededIds.push(guardedId);
    await sql`
      INSERT INTO data_repairs (repair_name, character_id, previous, new)
      VALUES ('racial-ability-bonuses-253', ${guardedId}, '{}'::jsonb, '{}'::jsonb)`;
    const before = await statsOf(guardedId);
    const plan = {
      characterId: guardedId,
      previousScores: {
        strength: 12,
        dexterity: 14,
        constitution: 13,
        intelligence: 11,
        wisdom: 10,
        charisma: 9,
      },
      newScores: {
        strength: 12,
        dexterity: 14,
        constitution: 15,
        intelligence: 11,
        wisdom: 11,
        charisma: 9,
      },
      previousArmorClass: 12,
      newArmorClass: 12,
      previousMaxHitPoints: 12,
      newMaxHitPoints: 13,
      previousCurrentHitPoints: 12,
      newCurrentHitPoints: 13,
      acNotRecomputed: false,
      hpNotRecomputed: false,
    };
    await expect(script!.applyPlanAtomically(sql, plan)).rejects.toThrow(
      /already in the data_repairs ledger/,
    );
    expect(await statsOf(guardedId)).toEqual(before);
  });
});
