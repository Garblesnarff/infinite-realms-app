/**
 * #2356: the log of a session (`session_state.combatLog`) holds the engine's roll results. The check
 * of the DM's reply reads it (`dm/narration-outcome.ts`). A page saves its whole copy of
 * `session_state`, and that copy can be older than the row. So a save adds entries, and never takes
 * away or moves an entry that the row holds.
 */
import { sql, type SQL } from 'drizzle-orm';

import { gameSessions } from '../../../../db/schema/index';

const LOG_KEY = 'combatLog';
/** The page keeps this many too (`SessionStateService.appendCombatLog`). */
export const MAX_LOG_ENTRIES = 500;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The state without its log. Each of the wrappers in `updateSession` repeats the state that it wraps:
 * the innermost one is in the statement 512 times. A log of 500 entries must not be in there.
 */
export function withoutRollLog(incoming: unknown): unknown {
  if (!isRecord(incoming)) return incoming;
  const { [LOG_KEY]: _log, ...rest } = incoming;
  return rest;
}

/**
 * `merged` plus the log: the entries of the row, then the new ones of the client. The client adds at
 * the end of what it read, so its new entries stand after the last one that the row holds too. When
 * the row holds none of them, they are all new, but a full log has dropped its oldest entries, so
 * what is older than its first entry does not come back.
 *
 * `receivedAt` is the time of the database. `timestamp` comes from the player's clock.
 */
export function rollLogPreservingState(incoming: unknown, merged: SQL): SQL {
  const sent = isRecord(incoming) ? incoming[LOG_KEY] : undefined;
  const client = sql`${JSON.stringify(Array.isArray(sent) ? sent : [])}::jsonb`;
  const row = sql`${gameSessions.sessionState} -> ${LOG_KEY}::text`;
  const key = (entry: SQL): SQL =>
    sql`CASE WHEN jsonb_typeof(${entry}) = 'object' THEN ${entry} - 'receivedAt' ELSE ${entry} END`;
  // Subqueries, no WITH: when two saves wait for one row, PostgreSQL reads that row again for the
  // second, but it kept the first result of a WITH, and an entry was lost.
  return sql`(${merged}) || (
    SELECT CASE WHEN count(*) > 0 OR ${Array.isArray(sent)}::boolean
      THEN jsonb_build_object(${LOG_KEY}::text, COALESCE(jsonb_agg(e.value ORDER BY e.part, e.ord), '[]'::jsonb))
      ELSE '{}'::jsonb END
    FROM (
      SELECT a.value, a.part, a.ord
      FROM (SELECT CASE WHEN jsonb_typeof(${row}) = 'array' THEN ${row} ELSE '[]'::jsonb END AS log, ${client} AS sent) AS both_logs
      CROSS JOIN LATERAL (
        SELECT max(c.ord) AS ord
        FROM jsonb_array_elements(both_logs.sent) WITH ORDINALITY AS c(value, ord)
        JOIN jsonb_array_elements(both_logs.log) AS s(value) ON ${key(sql`s.value`)} = ${key(sql`c.value`)}
      ) AS known
      CROSS JOIN LATERAL (
        SELECT s.value, 0 AS part, s.ord
        FROM jsonb_array_elements(both_logs.log) WITH ORDINALITY AS s(value, ord)
        UNION ALL
        SELECT CASE WHEN jsonb_typeof(c.value) = 'object'
          THEN c.value || jsonb_build_object('receivedAt', now()) ELSE c.value END, 1, c.ord
        FROM jsonb_array_elements(both_logs.sent) WITH ORDINALITY AS c(value, ord)
        WHERE c.ord > COALESCE(known.ord, 0)
          AND (known.ord IS NOT NULL
            OR jsonb_array_length(both_logs.log) < ${MAX_LOG_ENTRIES}::int
            OR (c.value ->> 'timestamp') COLLATE "C" > (both_logs.log -> 0 ->> 'timestamp'))
      ) AS a
      ORDER BY a.part DESC, a.ord DESC LIMIT ${MAX_LOG_ENTRIES}::int
    ) AS e
  )`;
}
