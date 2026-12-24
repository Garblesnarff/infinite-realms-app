/**
 * Real-Postgres test harness.
 *
 * Every unit test in this repo mocks `db`. That is exactly how the Drizzle
 * insert-select class survived for eleven weeks across 30 call sites: the failure
 * is a synchronous throw inside Drizzle's *statement builder*, so a mocked `db`
 * never executes the code that breaks, and a test asserting "insert was called"
 * passes against a write that could never have run. The same blind spot hid an
 * earlier bug for six rounds of fixes, because the `sql` mock returned plain
 * arrays where postgres.js returns a RowList (an Array subclass).
 *
 * So: the tests that matter here talk to a real database, or they do not run.
 *
 * Point TEST_DATABASE_URL (or DATABASE_URL) at a scratch Postgres carrying this
 * repo's schema and the suites light up. Provision one with:
 *
 *     createdb infinite_realms_test
 *     DATABASE_URL=postgres://localhost/infinite_realms_test \
 *       bunx drizzle-kit push --force
 *
 * Without one, `describeWithDb` degrades to `describe.skip` rather than failing,
 * so a developer or CI runner with no Postgres still gets a green, honest run --
 * and `hasRealDb` is exported so a suite can say out loud that it skipped.
 */
import { describe } from 'bun:test';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

import * as schema from '../../../../../db/schema/index';

export const realDbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || '';
export const hasRealDb = Boolean(realDbUrl);

/** `describe` that skips the whole block when no test database is configured. */
export const describeWithDb: typeof describe = hasRealDb ? describe : describe.skip;

/**
 * Keep production-module imports behind the same database gate as describeWithDb. The server's
 * eager db/client guard is an environment error, not a reason for a real-DB suite to fail when
 * it is intentionally skipped in a no-database run.
 */
export async function importWithRealDb<T>(loader: () => Promise<T>): Promise<T> {
  return hasRealDb ? loader() : ({} as T);
}

let client: ReturnType<typeof postgres> | null = null;

export function realDb(): ReturnType<typeof drizzle<typeof schema>> {
  if (!hasRealDb) throw new Error('realDb() called without TEST_DATABASE_URL/DATABASE_URL');
  client ??= postgres(realDbUrl, { max: 2, connect_timeout: 10, onnotice: () => {} });
  return drizzle(client, { schema });
}

export async function closeRealDb(): Promise<void> {
  await client?.end({ timeout: 5 });
  client = null;
}

/** Unique-per-run id so parallel suites and repeat runs never collide. */
let counter = 0;
export function testId(prefix: string): string {
  counter += 1;
  return `${prefix}-${process.pid}-${counter}`;
}

/**
 * #2261: no hero rests in a fight. Runs `run` with the hero's active fights closed, then opens them
 * again, for a suite that rests a hero and goes on in the same encounter.
 */
export async function betweenFights<T>(characterId: string, run: () => Promise<T>): Promise<T> {
  // Raw client: Drizzle's relation setup breaks when another suite mocks the schema.
  const raw = postgres(realDbUrl, { max: 1, connect_timeout: 10, onnotice: () => {} });
  try {
    const closed = await raw<{ id: string }[]>`
      UPDATE combat_encounters SET status = 'completed'
      WHERE status = 'active' AND id IN (
        SELECT encounter_id FROM combat_participants WHERE character_id = ${characterId}
      ) RETURNING id`;
    try {
      return await run();
    } finally {
      const ids = closed.map((row) => row.id);
      await raw`UPDATE combat_encounters SET status = 'active' WHERE id = ANY(${ids}::uuid[])`;
    }
  } finally {
    await raw.end({ timeout: 5 });
  }
}

/**
 * #1344: the Legend gate on POST /v1/characters reads the plan from the users table, not
 * from the auth mock. A fixture user that creates custom heroes needs a paid row first.
 */
export async function grantLegendPlan(userId: string): Promise<void> {
  // Raw client: Drizzle's relation setup breaks when another suite mocks the schema.
  const raw = postgres(realDbUrl, { max: 1, connect_timeout: 10, onnotice: () => {} });
  try {
    await raw`INSERT INTO users (id, email, plan) VALUES (${userId}, ${`${userId}@fixture.test`}, 'pro')
              ON CONFLICT (id) DO UPDATE SET plan = 'pro'`;
  } finally {
    await raw.end({ timeout: 5 });
  }
}
