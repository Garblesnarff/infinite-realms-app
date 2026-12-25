-- Founder funnel report: read-only. It uses only tables that exist today.
--
-- Run on the production database host with psql (it writes nothing):
--   psql "$DATABASE_URL" -v since=2026-12-01 -v exclude_ids='user_a,user_b' \
--     -f scripts/growth/founder-funnel.sql
--
-- Variables (all optional):
--   since        first signup day of the report window (default: 28 days ago)
--   exclude_ids  comma-separated users.id values to leave out (team, QA, playtest accounts).
--                Pass them on the command line. Do not commit real ids to this file.
--
-- Definitions (docs/growth/first-100-subscribers.md, section "Event and metric definitions"):
--   signup        a users row (created on the first verified sign-in, routes/v1/auth.ts)
--   started       the user owns a game_sessions row (owner by character or campaign)
--   first turn    the user's first dialogue_history row with speaker_type = 'player'.
--                 created_at is the server clock (AGENTS.md section 4); `timestamp` is not used.
--   completed     a game_sessions row with status = 'completed' (story ending, manual end or death)
--   returned      player turns on 2 or more different UTC days within 14 days of signup
--   capped        a free user with 15 or more player turns on one UTC day (the free llm quota,
--                 server-bun/src/services/ai-usage-service.ts DEFAULT_QUOTAS.free)
--   legend_now    users.plan = 'pro' and subscription_status = 'active' at the time of the run
--
-- Limits: there is no paid_at or canceled_at column, so the report cannot say WHEN a user paid
-- or left. It shows state at run time only. See the instrumentation proposal P2.

\set QUIET on
\if :{?since}
\else
  SELECT (current_date - 28)::text AS since \gset
\endif
\if :{?exclude_ids}
\else
  \set exclude_ids ''
\endif
\set QUIET off

BEGIN READ ONLY;

\echo
\echo '== 1. Funnel by signup week (the row with an empty week is the total). Window starts:' :since
WITH report_users AS (
  SELECT u.id, u.plan, u.subscription_status, u.created_at
  FROM users u
  WHERE u.created_at >= :'since'::date
    AND NOT (u.id = ANY (COALESCE(string_to_array(NULLIF(:'exclude_ids', ''), ','), '{}')))
),
user_sessions AS (
  SELECT gs.id AS session_id, COALESCE(ch.user_id, ca.user_id) AS user_id, gs.status, gs.updated_at
  FROM game_sessions gs
  LEFT JOIN characters ch ON ch.id = gs.character_id
  LEFT JOIN campaigns ca ON ca.id = gs.campaign_id
  WHERE COALESCE(ch.user_id, ca.user_id) IS NOT NULL
),
player_turns AS (
  SELECT us.user_id, dh.created_at
  FROM dialogue_history dh
  JOIN user_sessions us ON us.session_id = dh.session_id
  WHERE dh.speaker_type = 'player' AND dh.created_at IS NOT NULL
),
per_user AS (
  SELECT
    ru.id,
    ru.created_at AS signed_up_at,
    date_trunc('week', ru.created_at AT TIME ZONE 'UTC')::date AS cohort_week,
    (ru.plan = 'pro' AND ru.subscription_status = 'active') AS legend_now,
    EXISTS (SELECT 1 FROM user_sessions s WHERE s.user_id = ru.id) AS started,
    (SELECT min(pt.created_at) FROM player_turns pt WHERE pt.user_id = ru.id) AS first_turn_at,
    EXISTS (
      SELECT 1 FROM user_sessions s
      WHERE s.user_id = ru.id AND s.status = 'completed'
        AND s.updated_at <= ru.created_at + interval '7 days'
    ) AS completed_7d,
    (
      SELECT count(DISTINCT (pt.created_at AT TIME ZONE 'UTC')::date)
      FROM player_turns pt
      WHERE pt.user_id = ru.id AND pt.created_at <= ru.created_at + interval '14 days'
    ) AS play_days_14d,
    EXISTS (
      SELECT 1 FROM player_turns pt
      WHERE pt.user_id = ru.id AND ru.plan = 'free'
      GROUP BY (pt.created_at AT TIME ZONE 'UTC')::date
      HAVING count(*) >= 15
    ) AS capped_as_free,
    (
      SELECT sum(au.cost_usd) FROM ai_usage au
      WHERE au.user_id = ru.id AND au.created_at <= ru.created_at + interval '7 days'
    ) AS cost_usd_7d
  FROM report_users ru
)
SELECT
  cohort_week,
  count(*) AS signups,
  count(*) FILTER (WHERE started) AS started,
  count(*) FILTER (WHERE first_turn_at <= signed_up_at + interval '24 hours') AS first_turn_24h,
  count(*) FILTER (WHERE completed_7d) AS completed_7d,
  count(*) FILTER (WHERE play_days_14d >= 2) AS returned_14d,
  count(*) FILTER (WHERE capped_as_free) AS hit_free_cap,
  count(*) FILTER (WHERE legend_now) AS legend_now,
  round(100.0 * count(*) FILTER (WHERE legend_now) / NULLIF(count(*), 0), 1) AS legend_pct,
  round((sum(cost_usd_7d) / NULLIF(count(*) FILTER (WHERE first_turn_at IS NOT NULL), 0))::numeric, 4)
    AS cost_per_player_7d_usd
FROM per_user
GROUP BY ROLLUP (cohort_week)
ORDER BY cohort_week NULLS LAST;

\echo
\echo '== 2. All accounts (any signup date, exclusions removed): Legend base and estimated MRR at $15'
SELECT
  count(*) FILTER (WHERE plan = 'pro' AND subscription_status = 'active') AS legend_active,
  count(*) FILTER (WHERE subscription_status = 'past_due') AS past_due,
  count(*) FILTER (WHERE subscription_status IN ('canceled', 'refunded', 'disputed')) AS ended,
  15 * count(*) FILTER (WHERE plan = 'pro' AND subscription_status = 'active') AS est_mrr_usd
FROM users
WHERE NOT (id = ANY (COALESCE(string_to_array(NULLIF(:'exclude_ids', ''), ','), '{}')));

\echo
\echo '== 3. Player turns per completed session, and on how many UTC days (all dates; is the free cap of 15 a day hit before the end?)'
WITH completed AS (
  SELECT gs.id, COALESCE(ch.user_id, ca.user_id) AS user_id
  FROM game_sessions gs
  LEFT JOIN characters ch ON ch.id = gs.character_id
  LEFT JOIN campaigns ca ON ca.id = gs.campaign_id
  WHERE gs.status = 'completed'
    AND NOT (COALESCE(ch.user_id, ca.user_id) = ANY (COALESCE(string_to_array(NULLIF(:'exclude_ids', ''), ','), '{}')))
),
per_session AS (
  SELECT c.id,
    count(dh.*) AS player_turns,
    count(DISTINCT (dh.created_at AT TIME ZONE 'UTC')::date) AS play_days
  FROM completed c
  JOIN dialogue_history dh ON dh.session_id = c.id AND dh.speaker_type = 'player'
  GROUP BY c.id
)
SELECT
  count(*) AS completed_sessions,
  percentile_disc(0.5) WITHIN GROUP (ORDER BY player_turns) AS median_turns,
  percentile_disc(0.9) WITHIN GROUP (ORDER BY player_turns) AS p90_turns,
  count(*) FILTER (WHERE player_turns > 15) AS over_15_turns,
  percentile_disc(0.5) WITHIN GROUP (ORDER BY play_days) AS median_play_days
FROM per_session;

ROLLBACK;
