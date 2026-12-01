-- #881: a dedicated heartbeat for running memory extraction jobs. The executor
-- refreshes heartbeat_at on a timer while a job runs; the stale-running reclaim
-- reads it (falling back to updated_at for rows that predate this column). Additive:
-- nullable, no backfill.
ALTER TABLE "memory_extraction_jobs" ADD COLUMN "heartbeat_at" timestamp with time zone;
