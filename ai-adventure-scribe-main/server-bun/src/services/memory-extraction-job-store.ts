import { and, asc, eq, inArray, isNotNull, lt, or, sql } from 'drizzle-orm';

import { db } from '../../../db/client';
import {
  memoryExtractionJobs,
  type MemoryExtractionJobRow,
  type NewMemoryExtractionJobRow,
} from '../../../db/schema/index';

/**
 * Persistence for accepted memory extraction jobs (#846).
 *
 * Every status transition is guarded by the row's current status in the WHERE
 * clause, so two processes racing the same job — a deploy handoff, a stale
 * running-job reclaim against an executor that just woke up — can never run,
 * complete, or fail the same job twice. The loser gets zero rows back and
 * stands down; only the winner runs the side effects (execution, quota
 * charge).
 */
export type { MemoryExtractionJobRow, NewMemoryExtractionJobRow };

/**
 * A running job whose heartbeat (heartbeat_at, falling back to updated_at) is
 * older than this is treated as orphaned by a dead process and becomes claimable
 * again. The executor refreshes heartbeat_at on a timer while it runs (#881), so
 * a live execution is never reclaimed however long its model calls take; this
 * window is only a dead-process detector. A missed heartbeat window (the process
 * stalls, or the DB is unreachable for the whole window) can still race a second
 * executor; the guarded completion still charges only once.
 */
export const STALE_RUNNING_JOB_MS = 15 * 60 * 1000;

/**
 * Execution budget for one job, mirrored from MAX_MEMORY_EXTRACTION_ATTEMPTS in
 * the job module (a literal here so the store stays import-cycle free): a row at
 * the cap is never claimed again — a job that kills the process mid-run must not
 * be reclaimed on every restart forever.
 */
export const MAX_MEMORY_EXTRACTION_JOB_ATTEMPTS = 3;

/** Insert the row the 202 hands back. Throws on DB error: the route must not 202 then. */
export async function persistMemoryExtractionJob(
  row: NewMemoryExtractionJobRow,
): Promise<MemoryExtractionJobRow> {
  const [inserted] = await db.insert(memoryExtractionJobs).values(row).returning();
  return inserted;
}

/**
 * Insert a job row only while the user is below `maxActiveJobs` active
 * (pending + running) jobs — the accept path's burst reservation, made atomic
 * (#883). The route used to count with countActiveMemoryExtractionJobs and
 * persist in two separate steps, so two concurrent accepts for the same user
 * could both pass the count before either insert landed, and the burst guard
 * (#846 item 5) promised more extractions than the quota will pay for.
 *
 * The count and the insert run in one transaction holding a pg advisory lock
 * keyed on the user id — the same shape as the quota consume's TOCTOU fix in
 * ai-usage-service and the hit-dice race guard in rest-hit-dice-service. The
 * lock is xact-scoped: a second accept for the user blocks until the first
 * commits, then counts the first's row. Returns null when the cap is already
 * reached; the caller refuses the accept. Throws on DB error, like persist.
 */
export async function persistMemoryExtractionJobWithinActiveCap(
  row: NewMemoryExtractionJobRow,
  maxActiveJobs: number,
): Promise<MemoryExtractionJobRow | null> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${row.userId}::text, 0))`,
    );
    const [counted] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(memoryExtractionJobs)
      .where(
        and(
          eq(memoryExtractionJobs.userId, row.userId),
          inArray(memoryExtractionJobs.status, ['pending', 'running']),
        ),
      );
    if ((counted?.count ?? 0) >= maxActiveJobs) return null;
    const [inserted] = await tx.insert(memoryExtractionJobs).values(row).returning();
    return inserted;
  });
}

/** Read a job row by id. Used after an ambiguous settle to see what actually committed. */
export async function getMemoryExtractionJob(id: string): Promise<MemoryExtractionJobRow | null> {
  const [job] = await db
    .select()
    .from(memoryExtractionJobs)
    .where(eq(memoryExtractionJobs.id, id))
    .limit(1);
  return job ?? null;
}

/**
 * Claim a job for execution: pending -> running, or stale-running -> running.
 * Rows at the attempts cap are never claimable; the exhaustion sweep fails them.
 * Bumps attempts and updated_at. Returns null when another process holds
 * the claim (or the row is not in the expected state).
 */
export async function claimMemoryExtractionJob(
  id: string,
  expectedStatus: 'pending' | 'running',
): Promise<MemoryExtractionJobRow | null> {
  const attemptsUnderCap = lt(memoryExtractionJobs.attempts, MAX_MEMORY_EXTRACTION_JOB_ATTEMPTS);
  const where =
    expectedStatus === 'pending'
      ? and(
          eq(memoryExtractionJobs.id, id),
          eq(memoryExtractionJobs.status, 'pending'),
          attemptsUnderCap,
        )
      : and(
          eq(memoryExtractionJobs.id, id),
          eq(memoryExtractionJobs.status, 'running'),
          staleRunningPredicate(new Date(Date.now() - STALE_RUNNING_JOB_MS)),
          attemptsUnderCap,
        );
  const now = new Date();
  const [claimed] = await db
    .update(memoryExtractionJobs)
    .set({
      status: 'running',
      attempts: sql`attempts + 1`,
      updatedAt: now,
      heartbeatAt: now,
    })
    .where(where)
    .returning();
  return claimed ?? null;
}

/**
 * A running row is stale when its heartbeat is older than the cutoff (#881). Rows
 * claimed before heartbeat_at existed have no heartbeat yet, so they fall back to
 * updated_at, which is the claim time for them.
 */
function staleRunningPredicate(staleBefore: Date) {
  return sql`coalesce(${memoryExtractionJobs.heartbeatAt}, ${memoryExtractionJobs.updatedAt}) < ${staleBefore.toISOString()}::timestamptz`;
}

/**
 * Refresh a running job's heartbeat (#881). Fenced on the attempts count from the
 * claim: once another process has reclaimed the row (attempts bumped), this
 * returns false and the old executor's refresh no longer touches the new claim.
 */
export async function heartbeatMemoryExtractionJob(
  id: string,
  claimedAttempts: number,
): Promise<boolean> {
  const [beat] = await db
    .update(memoryExtractionJobs)
    .set({ heartbeatAt: new Date() })
    .where(
      and(
        eq(memoryExtractionJobs.id, id),
        eq(memoryExtractionJobs.status, 'running'),
        eq(memoryExtractionJobs.attempts, claimedAttempts),
      ),
    )
    .returning({ id: memoryExtractionJobs.id });
  return beat !== undefined;
}

/** Jobs eligible to start now: under the attempts cap, pending or orphaned running. */
export async function listRunnableMemoryExtractionJobs(
  limit: number,
): Promise<MemoryExtractionJobRow[]> {
  const staleBefore = new Date(Date.now() - STALE_RUNNING_JOB_MS);
  return db
    .select()
    .from(memoryExtractionJobs)
    .where(
      and(
        lt(memoryExtractionJobs.attempts, MAX_MEMORY_EXTRACTION_JOB_ATTEMPTS),
        or(
          eq(memoryExtractionJobs.status, 'pending'),
          and(eq(memoryExtractionJobs.status, 'running'), staleRunningPredicate(staleBefore)),
        ),
      ),
    )
    .orderBy(asc(memoryExtractionJobs.createdAt))
    .limit(limit);
}

/**
 * Fail rows that burned their whole attempts budget without completing (a job
 * that kept killing its process mid-run). Runs at startup before resume so the
 * terminal state is recorded instead of the row sitting claimable forever.
 * Returns how many rows were failed.
 */
export async function failExhaustedMemoryExtractionJobs(): Promise<number> {
  const staleBefore = new Date(Date.now() - STALE_RUNNING_JOB_MS);
  const failed = await db
    .update(memoryExtractionJobs)
    .set({
      status: 'failed',
      error: 'attempts exhausted without completing',
      prompt: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        sql`${memoryExtractionJobs.attempts} >= ${MAX_MEMORY_EXTRACTION_JOB_ATTEMPTS}`,
        or(
          eq(memoryExtractionJobs.status, 'pending'),
          and(eq(memoryExtractionJobs.status, 'running'), staleRunningPredicate(staleBefore)),
        ),
      ),
    )
    .returning({ id: memoryExtractionJobs.id });
  return failed.length;
}

/**
 * A user's accepted-but-unfinished jobs (pending + running). The accept path
 * subtracts this from the remaining quota so a burst of 202s cannot promise
 * more extractions than the quota will pay for at completion.
 */
export async function countActiveMemoryExtractionJobs(userId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(memoryExtractionJobs)
    .where(
      and(
        eq(memoryExtractionJobs.userId, userId),
        inArray(memoryExtractionJobs.status, ['pending', 'running']),
      ),
    );
  return row?.count ?? 0;
}

/** Mark a running job completed. Returns false when the row left 'running' already. */
export async function completeMemoryExtractionJob(
  id: string,
  charged: boolean,
): Promise<boolean> {
  const [done] = await db
    .update(memoryExtractionJobs)
    .set({
      status: 'completed',
      charged,
      error: null,
      prompt: null,
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(memoryExtractionJobs.id, id), eq(memoryExtractionJobs.status, 'running')))
    .returning({ id: memoryExtractionJobs.id });
  return done !== undefined;
}

/**
 * Flag a completed job as quota-charged. The executor only calls this after
 * winning the completed transition, so the flag flips at most once per job.
 */
export async function markMemoryExtractionJobCharged(id: string): Promise<boolean> {
  const [updated] = await db
    .update(memoryExtractionJobs)
    .set({ charged: true, updatedAt: new Date() })
    .where(
      and(
        eq(memoryExtractionJobs.id, id),
        eq(memoryExtractionJobs.status, 'completed'),
        eq(memoryExtractionJobs.charged, false),
      ),
    )
    .returning({ id: memoryExtractionJobs.id });
  return updated !== undefined;
}

/** Release a running job back to pending for another attempt. Returns false on a lost race. */
export async function releaseMemoryExtractionJob(id: string, error: string): Promise<boolean> {
  const [released] = await db
    .update(memoryExtractionJobs)
    .set({ status: 'pending', error, updatedAt: new Date() })
    .where(and(eq(memoryExtractionJobs.id, id), eq(memoryExtractionJobs.status, 'running')))
    .returning({ id: memoryExtractionJobs.id });
  return released !== undefined;
}

/**
 * Mark a running job terminally failed (attempts exhausted). Never charges.
 * Nulls the prompt in the same write: a terminal row has no further use for it (#882).
 */
export async function failMemoryExtractionJob(id: string, error: string): Promise<boolean> {
  const [failed] = await db
    .update(memoryExtractionJobs)
    .set({ status: 'failed', error, prompt: null, updatedAt: new Date() })
    .where(and(eq(memoryExtractionJobs.id, id), eq(memoryExtractionJobs.status, 'running')))
    .returning({ id: memoryExtractionJobs.id });
  return failed !== undefined;
}

/** Rows blanked per sweep run. The sweep repeats each startup and tick, so a backlog drains over runs. */
export const MEMORY_EXTRACTION_PROMPT_SCRUB_BATCH = 500;

/**
 * Retention sweep for terminal rows (#882): null the prompt on up to `batchSize`
 * completed or failed rows last touched before `olderThan`. Bounded so the first run
 * after deploy does not rewrite every old prompt in one statement. Returns how many
 * rows were scrubbed.
 */
export async function scrubTerminalMemoryExtractionPrompts(
  olderThan: Date,
  batchSize = MEMORY_EXTRACTION_PROMPT_SCRUB_BATCH,
): Promise<number> {
  const batch = db
    .select({ id: memoryExtractionJobs.id })
    .from(memoryExtractionJobs)
    .where(
      and(
        inArray(memoryExtractionJobs.status, ['completed', 'failed']),
        isNotNull(memoryExtractionJobs.prompt),
        lt(memoryExtractionJobs.updatedAt, olderThan),
      ),
    )
    .limit(batchSize);
  const scrubbed = await db
    .update(memoryExtractionJobs)
    .set({ prompt: null })
    .where(inArray(memoryExtractionJobs.id, batch))
    .returning({ id: memoryExtractionJobs.id });
  return scrubbed.length;
}
