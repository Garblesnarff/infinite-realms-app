-- #882: terminal memory extraction jobs drop their prompt (set to NULL on the
-- completed / failed transition and by the retention sweep). The column must
-- accept NULL for that. Additive relaxation only: no data is changed by this
-- migration, and existing rows keep their prompt until a transition or the sweep.
ALTER TABLE "memory_extraction_jobs" ALTER COLUMN "prompt" DROP NOT NULL;
