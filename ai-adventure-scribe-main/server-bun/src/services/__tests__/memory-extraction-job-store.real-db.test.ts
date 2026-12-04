/**
 * #846: the persisted-job store against a real Postgres.
 *
 * The unit suites mock the store with an in-memory Map that re-implements the
 * guarded transitions — so the SQL itself (the WHERE guards, the attempts cap,
 * the stale-running predicate) never executes there. This suite runs the real
 * store functions: claim, guarded complete + charge flag, release, the
 * exhaustion sweep, the accept-path reservation count, and the restart path
 * (persist in one "process", resume in another) through the real
 * persistMemoryExtractionJob / resumePendingMemoryExtractionJobs, with the
 * quota charge landing in a real ai_usage row exactly once.
 *
 * The model call is the only mocked boundary: the provider transport returns
 * an empty extraction, so no memories are written and no session fixture chain
 * is needed (the jobs table holds no FK to game_sessions by design).
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL — see fixtures/real-db.ts.
 * Without one the suite skips, per the harness contract.
 */
import { randomUUID } from 'crypto';

// The restart path charges through AIUsageService -> lib/db, which validates
// the full env; the real-db CI job only sets the database URLs, so provide
// harmless dummy values for the rest (additive only — never override a value
// the environment already provides).
process.env.PORT ??= '8888';
process.env.CORS_ORIGIN ??= 'http://localhost:3000';
process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';

import { afterAll, beforeAll, expect, mock, setSystemTime, test } from 'bun:test';
import { eq, inArray, sql } from 'drizzle-orm';

import {
  closeRealDb,
  describeWithDb,
  importWithRealDb,
  realDb,
  testId,
} from './fixtures/real-db.js';
import { aiUsage, memoryExtractionJobs } from '../../../../db/schema/index';

// The job module's only external effect besides the DB is the model call.
mock.module('../llm-provider-service.js', () => ({
  LLMProviderService: {
    extract: async () => ({ text: '[]' }),
  },
}));

const store = await importWithRealDb(() => import('../memory-extraction-job-store.js'));
const jobModule = await importWithRealDb(() => import('../memory-extraction-job.js'));
const reconciliation = await importWithRealDb(
  () => import('../memory-extraction-reconciliation.js'),
);

const USER = testId('mej-user');
const OTHER_USER = testId('mej-other');
// The restart test gets its own user so its ai_usage delta is exactly one row,
// independent of whatever the other tests left runnable for USER.
const RESTART_USER = testId('mej-restart');
// The #883 cap tests get their own users so their active counts are exact.
const BURST_USER = testId('mej-burst');
const BURST_STORM_USER = testId('mej-burst-storm');
// The resume-sweep tests get their own users so their ai_usage deltas are exact.
const SWEEP_USER = testId('mej-sweep');
const DRAIN_USER = testId('mej-drain');
const createdJobIds: string[] = [];

function newRow(id: string, userId = USER) {
  return {
    id,
    userId,
    plan: 'free',
    sessionId: randomUUID(),
    campaignId: null,
    characterId: null,
    kind: 'memories' as const,
    prompt: 'extract: the bridge is out',
    payloadHash: 'c'.repeat(64),
    maxTokens: 1000,
    turn: null,
    status: 'pending' as const,
    attempts: 0,
    charged: false,
    error: null,
  };
}

async function persist(id: string, userId = USER) {
  const row = await store.persistMemoryExtractionJob(newRow(id, userId));
  createdJobIds.push(id);
  return row;
}

describeWithDb('memory extraction job store (real DB, #846)', () => {
  beforeAll(() => {
    if (!store.persistMemoryExtractionJob) throw new Error('store not loaded');
  });

  afterAll(async () => {
    const db = realDb();
    for (const id of createdJobIds) {
      await db.delete(memoryExtractionJobs).where(eq(memoryExtractionJobs.id, id));
    }
    await db.delete(aiUsage).where(eq(aiUsage.userId, USER));
    await db.delete(aiUsage).where(eq(aiUsage.userId, OTHER_USER));
    await db.delete(aiUsage).where(eq(aiUsage.userId, RESTART_USER));
    await db.delete(aiUsage).where(eq(aiUsage.userId, SWEEP_USER));
    await db.delete(aiUsage).where(eq(aiUsage.userId, DRAIN_USER));
    await closeRealDb();
  });

  test('persist -> claim is single-winner; a second claim stands down', async () => {
    const id = randomUUID();
    const persisted = await persist(id);
    expect(persisted.status).toBe('pending');
    expect(persisted.attempts).toBe(0);

    const claimed = await store.claimMemoryExtractionJob(id, 'pending');
    expect(claimed).not.toBeNull();
    expect(claimed!.status).toBe('running');
    expect(claimed!.attempts).toBe(1);

    // The row is running now: a pending-claim and a fresh running-claim both lose.
    expect(await store.claimMemoryExtractionJob(id, 'pending')).toBeNull();
    expect(await store.claimMemoryExtractionJob(id, 'running')).toBeNull();
  });

  test('guarded complete fires once; the charge flag flips once', async () => {
    const id = randomUUID();
    await persist(id);
    await store.claimMemoryExtractionJob(id, 'pending');

    expect(await store.completeMemoryExtractionJob(id, false)).toBe(true);
    // Already completed: the guarded transition cannot fire again, so a raced
    // executor can never reach the charge a second time.
    expect(await store.completeMemoryExtractionJob(id, false)).toBe(false);
    expect(await store.markMemoryExtractionJobCharged(id)).toBe(true);
    expect(await store.markMemoryExtractionJobCharged(id)).toBe(false);

    const row = await store.getMemoryExtractionJob(id);
    expect(row).toMatchObject({ status: 'completed', charged: true });
  });

  test('the prompt scrub touches at most one batch per run and drains over repeated runs (#882)', async () => {
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    for (const id of ids) {
      await persist(id);
      await store.claimMemoryExtractionJob(id, 'pending');
      await store.completeMemoryExtractionJob(id, false);
    }
    // Age the three rows past the retention window, as if they predate the transition scrub.
    const db = realDb();
    const old = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
    await db
      .update(memoryExtractionJobs)
      .set({ prompt: 'extract: legacy', updatedAt: old })
      .where(inArray(memoryExtractionJobs.id, ids));

    const cutoff = new Date(Date.now() - jobModule.MEMORY_EXTRACTION_PROMPT_RETENTION_MS);
    const firstRun = await store.scrubTerminalMemoryExtractionPrompts(cutoff, 2);
    expect(firstRun).toBeLessThanOrEqual(2);

    // Keep running until nothing is left: every run is bounded, the backlog still drains.
    let total = firstRun;
    for (let i = 0; i < 10; i += 1) {
      const next = await store.scrubTerminalMemoryExtractionPrompts(cutoff, 2);
      expect(next).toBeLessThanOrEqual(2);
      if (next === 0) break;
      total += next;
    }
    expect(total).toBeGreaterThanOrEqual(3);
    for (const id of ids) {
      expect((await store.getMemoryExtractionJob(id))!.prompt).toBeNull();
    }
  });

  test('terminal transitions null the prompt in the same write; the sweep blanks old terminal rows only (#882)', async () => {
    const completedId = randomUUID();
    const failedId = randomUUID();
    const pendingId = randomUUID();
    const legacyId = randomUUID();
    const recentId = randomUUID();
    await persist(completedId);
    await persist(failedId);
    await persist(pendingId);
    await persist(legacyId);
    await persist(recentId);

    await store.claimMemoryExtractionJob(completedId, 'pending');
    await store.completeMemoryExtractionJob(completedId, false);
    await store.claimMemoryExtractionJob(failedId, 'pending');
    await store.failMemoryExtractionJob(failedId, 'terminal');

    // Pending rows keep the prompt: a resume needs it.
    expect((await store.getMemoryExtractionJob(pendingId))!.prompt).toBe(
      'extract: the bridge is out',
    );
    expect((await store.getMemoryExtractionJob(completedId))!.prompt).toBeNull();
    expect((await store.getMemoryExtractionJob(failedId))!.prompt).toBeNull();

    // Rows that reached a terminal state before the transition scrub still hold their prompt.
    // A 30-day-old legacy row is past the retention window; the recent one is not.
    const db = realDb();
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    await db
      .update(memoryExtractionJobs)
      .set({ status: 'completed', completedAt: thirtyDaysAgo, updatedAt: thirtyDaysAgo })
      .where(eq(memoryExtractionJobs.id, legacyId));
    await db
      .update(memoryExtractionJobs)
      .set({ status: 'failed', updatedAt: new Date() })
      .where(eq(memoryExtractionJobs.id, recentId));

    const retentionCutoff = new Date(Date.now() - jobModule.MEMORY_EXTRACTION_PROMPT_RETENTION_MS);
    const scrubbed = await store.scrubTerminalMemoryExtractionPrompts(retentionCutoff);
    expect(scrubbed).toBeGreaterThanOrEqual(1);

    expect((await store.getMemoryExtractionJob(legacyId))!.prompt).toBeNull();
    expect((await store.getMemoryExtractionJob(recentId))!.prompt).toBe(
      'extract: the bridge is out',
    );
    expect((await store.getMemoryExtractionJob(pendingId))!.prompt).toBe(
      'extract: the bridge is out',
    );
  });

  test('a pending row whose prompt is missing fails loudly instead of running empty (#882)', async () => {
    const id = randomUUID();
    await persist(id);
    await realDb()
      .update(memoryExtractionJobs)
      .set({ prompt: null })
      .where(eq(memoryExtractionJobs.id, id));

    await jobModule.resumePendingMemoryExtractionJobs();
    // The execution is detached; poll until the settle lands.
    let row = await store.getMemoryExtractionJob(id);
    for (let i = 0; i < 50 && row?.status !== 'failed'; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      row = await store.getMemoryExtractionJob(id);
    }
    expect(row).toMatchObject({ status: 'failed', error: 'prompt missing', charged: false });
  });

  test('heartbeat (#881): a live heartbeat keeps a running row unclaimable; a stale one makes it reclaimable', async () => {
    const id = randomUUID();
    await persist(id);
    const t0 = new Date('2026-12-01T12:00:00.000Z');
    const at = (minutes: number): Date => new Date(t0.getTime() + minutes * 60_000);
    try {
      setSystemTime(t0);
      expect(await store.claimMemoryExtractionJob(id, 'pending')).toMatchObject({ attempts: 1 });

      // The executor beats at 14 min. At 16 min that beat is 2 min old: inside the window.
      setSystemTime(at(14));
      expect(await store.heartbeatMemoryExtractionJob(id, 1)).toBe(true);
      setSystemTime(at(16));
      expect((await store.listRunnableMemoryExtractionJobs(100)).map((r) => r.id)).not.toContain(
        id,
      );
      expect(await store.claimMemoryExtractionJob(id, 'running')).toBeNull();

      // updated_at is still the claim time (t0), 16 min old: only the heartbeat keeps this row live.
      expect((await store.getMemoryExtractionJob(id))!.updatedAt.getTime()).toBe(t0.getTime());

      // No further beat: at 30 min the last heartbeat (14 min) is 16 min old, past the window.
      setSystemTime(at(30));
      expect((await store.listRunnableMemoryExtractionJobs(100)).map((r) => r.id)).toContain(id);
      expect(await store.claimMemoryExtractionJob(id, 'running')).toMatchObject({ attempts: 2 });
    } finally {
      setSystemTime();
    }
  });

  test('heartbeat (#881): a reclaimed executor cannot refresh the new claim (attempts fence)', async () => {
    const id = randomUUID();
    await persist(id);
    await store.claimMemoryExtractionJob(id, 'pending');
    const before = (await store.getMemoryExtractionJob(id))!.heartbeatAt;
    // The live claim is attempts=1; an executor still holding attempts=0 must not touch it.
    expect(await store.heartbeatMemoryExtractionJob(id, 0)).toBe(false);
    expect((await store.getMemoryExtractionJob(id))!.heartbeatAt).toEqual(before);
  });

  test('heartbeat (#881): a legacy running row with no heartbeat falls back to updated_at', async () => {
    const id = randomUUID();
    await persist(id);
    await realDb()
      .update(memoryExtractionJobs)
      .set({
        status: 'running',
        attempts: 1,
        heartbeatAt: null,
        updatedAt: new Date(Date.now() - 30 * 60_000),
      })
      .where(eq(memoryExtractionJobs.id, id));
    expect((await store.listRunnableMemoryExtractionJobs(100)).map((r) => r.id)).toContain(id);
  });

  test('reconciliation (#880): counts stuck, recently failed and uncharged jobs, and writes nothing', async () => {
    const stuckId = randomUUID();
    const failedId = randomUUID();
    const unchargedId = randomUUID();
    await persist(stuckId);
    await persist(failedId);
    await persist(unchargedId);
    const db = realDb();
    const ids = [stuckId, failedId, unchargedId];
    const snapshot = () =>
      db
        .select({
          id: memoryExtractionJobs.id,
          status: memoryExtractionJobs.status,
          charged: memoryExtractionJobs.charged,
          updatedAt: memoryExtractionJobs.updatedAt,
          completedAt: memoryExtractionJobs.completedAt,
          heartbeatAt: memoryExtractionJobs.heartbeatAt,
        })
        .from(memoryExtractionJobs)
        .where(inArray(memoryExtractionJobs.id, ids))
        .orderBy(memoryExtractionJobs.id);

    const before = await reconciliation.reconcileMemoryExtractionJobs();

    // stuck: running with a heartbeat 30 min old (past the 15 min window)
    const thirtyMinAgo = new Date(Date.now() - 30 * 60_000);
    await db
      .update(memoryExtractionJobs)
      .set({ status: 'running', attempts: 1, heartbeatAt: thirtyMinAgo, updatedAt: thirtyMinAgo })
      .where(eq(memoryExtractionJobs.id, stuckId));
    // failed: terminal failure, updated now (inside the 24 h window)
    await store.claimMemoryExtractionJob(failedId, 'pending');
    await store.failMemoryExtractionJob(failedId, 'boom');
    // uncharged: completed, charge never landed, completed 2 h ago (past the 1 h threshold)
    await store.claimMemoryExtractionJob(unchargedId, 'pending');
    await store.completeMemoryExtractionJob(unchargedId, false);
    await db
      .update(memoryExtractionJobs)
      .set({ completedAt: new Date(Date.now() - 2 * 60 * 60_000) })
      .where(eq(memoryExtractionJobs.id, unchargedId));

    const rowsBefore = await snapshot();
    const after = await reconciliation.reconcileMemoryExtractionJobs();

    expect(after.stuck - before.stuck).toBe(1);
    expect(after.failedRecent - before.failedRecent).toBe(1);
    expect(after.unchargedCompleted - before.unchargedCompleted).toBe(1);
    // Alert-only: the reconciliation must not change any of the three rows.
    expect(await snapshot()).toEqual(rowsBefore);
  });

  test('release returns a running job to pending; fail is terminal and running-only', async () => {
    const id = randomUUID();
    await persist(id);
    // Fail/release require 'running': on a pending row both are no-ops.
    expect(await store.failMemoryExtractionJob(id, 'nope')).toBe(false);
    expect(await store.releaseMemoryExtractionJob(id, 'nope')).toBe(false);

    await store.claimMemoryExtractionJob(id, 'pending');
    expect(await store.releaseMemoryExtractionJob(id, 'model outage')).toBe(true);
    expect(await store.getMemoryExtractionJob(id)).toMatchObject({
      status: 'pending',
      error: 'model outage',
    });

    await store.claimMemoryExtractionJob(id, 'pending');
    expect(await store.failMemoryExtractionJob(id, 'terminal')).toBe(true);
    expect(await store.getMemoryExtractionJob(id)).toMatchObject({ status: 'failed' });
  });

  test('attempts cap: a row at the cap is unclaimable, unlisted, and swept to failed', async () => {
    const id = randomUUID();
    await persist(id);
    const db = realDb();
    await db
      .update(memoryExtractionJobs)
      .set({
        status: 'running',
        attempts: store.MAX_MEMORY_EXTRACTION_JOB_ATTEMPTS,
        updatedAt: new Date(Date.now() - 20 * 60 * 1000),
      })
      .where(eq(memoryExtractionJobs.id, id));

    expect(await store.claimMemoryExtractionJob(id, 'running')).toBeNull();
    const runnable = await store.listRunnableMemoryExtractionJobs(100);
    expect(runnable.map((r) => r.id)).not.toContain(id);

    const swept = await store.failExhaustedMemoryExtractionJobs();
    expect(swept).toBeGreaterThanOrEqual(1);
    expect(await store.getMemoryExtractionJob(id)).toMatchObject({ status: 'failed' });
  });

  test('countActive counts pending + running for the accept-path reservation', async () => {
    const pendingId = randomUUID();
    const runningId = randomUUID();
    const doneId = randomUUID();
    await persist(pendingId);
    await persist(runningId);
    await persist(doneId);
    await store.claimMemoryExtractionJob(runningId, 'pending');
    await store.claimMemoryExtractionJob(doneId, 'pending');
    await store.completeMemoryExtractionJob(doneId, true);

    expect(await store.countActiveMemoryExtractionJobs(USER)).toBeGreaterThanOrEqual(2);
    const mine = await store.countActiveMemoryExtractionJobs(OTHER_USER);
    expect(mine).toBe(0);
  });

  test('restart path: a job persisted by a dead process is resumed and charged once', async () => {
    const id = randomUUID();
    await persist(id, RESTART_USER);

    // "Process 2" boots: resume claims the pending row, the (mocked) model
    // returns an empty extraction, the job completes and the real quota
    // service consumes exactly one llm_system unit for the job's user.
    const before = await realDb()
      .select({ count: sql<number>`count(*)::int` })
      .from(aiUsage)
      .where(eq(aiUsage.userId, RESTART_USER));
    await jobModule.resumePendingMemoryExtractionJobs();

    let row = await store.getMemoryExtractionJob(id);
    // Wait for charged too: the charge lands right after the completed
    // transition in the same execution, and reading in between is a race.
    for (let i = 0; i < 50 && !(row?.status === 'completed' && row?.charged); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      row = await store.getMemoryExtractionJob(id);
    }
    expect(row).toMatchObject({ status: 'completed', charged: true });

    const after = await realDb()
      .select({ count: sql<number>`count(*)::int` })
      .from(aiUsage)
      .where(eq(aiUsage.userId, RESTART_USER));
    expect(after[0].count - before[0].count).toBe(1);
  });

  test('capped persist: sequential accepts fill to the cap, then refuse (#883)', async () => {
    const cap = 2;
    // Single-accept happy path: below the cap the row persists as pending,
    // exactly as the uncapped persist leaves it.
    const first = await store.persistMemoryExtractionJobWithinActiveCap(
      newRow(randomUUID(), BURST_USER),
      cap,
    );
    if (first) createdJobIds.push(first.id);
    expect(first).toMatchObject({ status: 'pending', userId: BURST_USER });

    const second = await store.persistMemoryExtractionJobWithinActiveCap(
      newRow(randomUUID(), BURST_USER),
      cap,
    );
    if (second) createdJobIds.push(second.id);
    expect(second).not.toBeNull();

    // At the cap the capped persist refuses with null and inserts nothing.
    const third = await store.persistMemoryExtractionJobWithinActiveCap(
      newRow(randomUUID(), BURST_USER),
      cap,
    );
    expect(third).toBeNull();
    expect(await store.countActiveMemoryExtractionJobs(BURST_USER)).toBe(cap);
  });

  test('capped persist: a concurrent accept storm never exceeds the cap (#883)', async () => {
    const cap = 3;
    const fired = 8;
    // The pre-#883 accept path counted and inserted in two separate steps, so
    // a storm like this could land every insert before any count moved. The
    // advisory lock serializes count+insert per user: exactly cap accepts win.
    const results = await Promise.all(
      Array.from({ length: fired }, () =>
        store.persistMemoryExtractionJobWithinActiveCap(
          newRow(randomUUID(), BURST_STORM_USER),
          cap,
        ),
      ),
    );
    for (const row of results) if (row) createdJobIds.push(row.id);
    expect(results.filter((row) => row !== null)).toHaveLength(cap);
    expect(results.filter((row) => row === null)).toHaveLength(fired - cap);
    expect(await store.countActiveMemoryExtractionJobs(BURST_STORM_USER)).toBe(cap);
  });

  test('resume sweep: a fresh running row is not runnable; once stale it completes, charged once', async () => {
    const id = randomUUID();
    await persist(id, SWEEP_USER);
    const db = realDb();

    // A process claimed the row (attempt 1) and died just now: running with a
    // fresh updated_at. The stale predicate must not list it, and a resume
    // sweep must leave it alone — a live executor could still hold it.
    await db
      .update(memoryExtractionJobs)
      .set({ status: 'running', attempts: 1, updatedAt: new Date() })
      .where(eq(memoryExtractionJobs.id, id));
    const runnable = await store.listRunnableMemoryExtractionJobs(100);
    expect(runnable.map((r) => r.id)).not.toContain(id);
    await jobModule.resumePendingMemoryExtractionJobs();
    expect(await store.getMemoryExtractionJob(id)).toMatchObject({
      status: 'running',
      attempts: 1,
    });

    // The stale window passes with no further restart: the row becomes
    // runnable, and the next sweep claims it (attempt 2), completes it, and
    // charges exactly one unit to its user.
    await db
      .update(memoryExtractionJobs)
      .set({ updatedAt: new Date(Date.now() - store.STALE_RUNNING_JOB_MS - 60_000) })
      .where(eq(memoryExtractionJobs.id, id));
    expect((await store.listRunnableMemoryExtractionJobs(100)).map((r) => r.id)).toContain(id);

    const before = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(aiUsage)
      .where(eq(aiUsage.userId, SWEEP_USER));
    await jobModule.resumePendingMemoryExtractionJobs();

    let row = await store.getMemoryExtractionJob(id);
    for (let i = 0; i < 50 && !(row?.status === 'completed' && row?.charged); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      row = await store.getMemoryExtractionJob(id);
    }
    expect(row).toMatchObject({ status: 'completed', attempts: 2, charged: true });

    const after = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(aiUsage)
      .where(eq(aiUsage.userId, SWEEP_USER));
    expect(after[0].count - before[0].count).toBe(1);
  });

  test('resume drain: a 105-row backlog drains in one call at page size 50 against the real store', async () => {
    const total = 105;
    const ids = Array.from({ length: total }, () => randomUUID());
    await Promise.all(ids.map((id) => persist(id, DRAIN_USER)));

    // One call, page size 50: the drain re-lists against real SQL until the
    // backlog is claimed — rows past the first page are not left for a later
    // sweep or restart.
    const { resumed } = await jobModule.resumePendingMemoryExtractionJobs(50);
    expect(resumed).toBe(total);

    // Executions finish detached; poll until every row is completed and every
    // charge (the consume lands after the completed transition) has landed.
    const db = realDb();
    let completed = 0;
    let charges = 0;
    for (let i = 0; i < 100 && (completed < total || charges < total); i += 1) {
      const rows = await db
        .select({ status: memoryExtractionJobs.status })
        .from(memoryExtractionJobs)
        .where(inArray(memoryExtractionJobs.id, ids));
      completed = rows.filter((r) => r.status === 'completed').length;
      const usage = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(aiUsage)
        .where(eq(aiUsage.userId, DRAIN_USER));
      charges = usage[0].count;
      if (completed < total || charges < total) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    expect(completed).toBe(total);
    expect(charges).toBe(total);
  });
});
