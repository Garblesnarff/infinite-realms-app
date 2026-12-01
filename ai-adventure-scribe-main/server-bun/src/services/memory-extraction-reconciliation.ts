import { sql } from 'drizzle-orm';

import { STALE_RUNNING_JOB_MS } from './memory-extraction-job-store.js';
import { db } from '../../../db/client';
import { memoryExtractionJobs } from '../../../db/schema/index';
import { logger } from '../lib/logger.js';

/**
 * Alert-only reconciliation of memory extraction jobs (#880). It reads the table,
 * counts the rows that need a human, and writes one log line. It never changes a
 * row: a completed job with charged=false may already have consumed its quota
 * (the ambiguous-outcome case), so repairing it automatically could double-charge.
 */

/** How often the reconciliation runs. Not on the request path. */
export const MEMORY_EXTRACTION_RECONCILE_INTERVAL_MS = 15 * 60 * 1000;

/** Failed jobs count over this window, so the number reflects recent trouble, not history. */
export const MEMORY_EXTRACTION_RECONCILE_FAILED_WINDOW_MS = 24 * 60 * 60 * 1000;

/** A completed job still uncharged after this long is reported. */
export const MEMORY_EXTRACTION_RECONCILE_UNCHARGED_AFTER_MS = 60 * 60 * 1000;

export interface MemoryExtractionReconciliation {
  /** Running rows whose heartbeat (or updated_at for legacy rows) is past the stale window. */
  stuck: number;
  /** Failed rows updated within the failed window. */
  failedRecent: number;
  /** Completed rows with charged=false, completed longer ago than the uncharged threshold. */
  unchargedCompleted: number;
}

/** Count stuck, recently failed and uncharged-completed jobs in one query, and log one line. */
export async function reconcileMemoryExtractionJobs(
  now: Date = new Date(),
): Promise<MemoryExtractionReconciliation> {
  const staleBefore = new Date(now.getTime() - STALE_RUNNING_JOB_MS).toISOString();
  const failedSince = new Date(
    now.getTime() - MEMORY_EXTRACTION_RECONCILE_FAILED_WINDOW_MS,
  ).toISOString();
  const unchargedBefore = new Date(
    now.getTime() - MEMORY_EXTRACTION_RECONCILE_UNCHARGED_AFTER_MS,
  ).toISOString();
  const [counts] = await db
    .select({
      stuck: sql<number>`count(*) filter (where ${memoryExtractionJobs.status} = 'running' and coalesce(${memoryExtractionJobs.heartbeatAt}, ${memoryExtractionJobs.updatedAt}) < ${staleBefore}::timestamptz)::int`,
      failedRecent: sql<number>`count(*) filter (where ${memoryExtractionJobs.status} = 'failed' and ${memoryExtractionJobs.updatedAt} >= ${failedSince}::timestamptz)::int`,
      unchargedCompleted: sql<number>`count(*) filter (where ${memoryExtractionJobs.status} = 'completed' and ${memoryExtractionJobs.charged} = false and coalesce(${memoryExtractionJobs.completedAt}, ${memoryExtractionJobs.updatedAt}) < ${unchargedBefore}::timestamptz)::int`,
    })
    .from(memoryExtractionJobs);
  const result: MemoryExtractionReconciliation = {
    stuck: counts?.stuck ?? 0,
    failedRecent: counts?.failedRecent ?? 0,
    unchargedCompleted: counts?.unchargedCompleted ?? 0,
  };
  const fields = { msg: 'memory_extraction.reconciliation', ...result };
  if (result.stuck > 0 || result.unchargedCompleted > 0) {
    logger.warn(fields);
  } else {
    logger.info(fields);
  }
  return result;
}

let reconcileInFlight = false;

/**
 * Run the reconciliation on an interval for the process's lifetime. Unref'd, and a
 * slow run is never started twice. Failures are logged and the next tick retries.
 */
export function startMemoryExtractionReconciliation(
  intervalMs = MEMORY_EXTRACTION_RECONCILE_INTERVAL_MS,
): ReturnType<typeof setInterval> {
  const tick = (): void => {
    if (reconcileInFlight) return;
    reconcileInFlight = true;
    void reconcileMemoryExtractionJobs()
      .catch((error: unknown) => {
        logger.error({
          msg: 'memory_extraction.reconciliation_failed',
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        reconcileInFlight = false;
      });
  };
  const interval = setInterval(tick, intervalMs);
  interval.unref?.();
  return interval;
}
