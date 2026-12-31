/**
 * AI Usage Service for Bun/Elysia
 *
 * Manages AI usage quotas and consumption tracking for different plan types.
 * Uses postgres.js for database queries.
 *
 * Ported from /server/src/services/ai-usage-service.ts
 */

import { getModelPricing } from './model-pricing.js';
import {
  PICTURES_A_DAY,
  PREMIUM_VOICE_MINUTES_A_MONTH,
  STORY_TURNS_A_DAY,
} from '../../../shared/plan-features.js';
import { VOICE_CHARS_PER_MINUTE } from '../../../shared/voice-request.js';
import { sql } from '../lib/db.js';
import { logger } from '../lib/logger.js';
import { QuotaUnavailableError } from '../lib/quota-errors.js';

export type UsageType = 'llm' | 'llm_system' | 'image' | 'voice';

/** One voice quota unit is this many characters. A 100-character line costs 1. */
export const VOICE_CHARS_PER_UNIT = 100;

/** Monthly voice caps, in quota units (not characters, not calls). One unit is
 * VOICE_CHARS_PER_UNIT characters (#58). pro (Legend) 540 units = 54,000
 * characters = 60 premium minutes a month. tester and enterprise keep their
 * old daily caps scaled ×30, so their monthly spend ceiling is unchanged.
 * Free voice stays 0 (#2178).
 */
const VOICE_MONTHLY_UNIT_LIMITS = {
  pro: (PREMIUM_VOICE_MINUTES_A_MONTH * VOICE_CHARS_PER_MINUTE) / VOICE_CHARS_PER_UNIT,
  tester: 6000,
  enterprise: 60000,
} as const;

/** ElevenLabs Flash/Turbo list price. cost_usd = characters * this / 1000. */
export const ELEVENLABS_USD_PER_1K_CHARS = 0.05;

export function elevenLabsCharacterCostUsd(characters: number): number {
  const count = Math.max(0, Math.floor(characters));
  return (count * ELEVENLABS_USD_PER_1K_CHARS) / 1000;
}

export function voiceQuotaUnits(characters: number): number {
  const count = Math.max(0, Math.floor(characters));
  return Math.ceil(count / VOICE_CHARS_PER_UNIT);
}

export type QuotaConfig = {
  /** Caps that reset every UTC day. Voice is not here: it is monthly (#58). */
  daily: Record<Exclude<UsageType, 'voice'>, number>;
  /** Caps that reset on the 1st of the month (UTC). Only voice is monthly. */
  monthly: Record<'voice', number>;
};

export { QuotaUnavailableError } from '../lib/quota-errors.js';

/** #46: how many failed turns a player gets back each day. */
export const OUTAGE_REFUNDS_PER_DAY = 5;
/**
 * #2373: a picture that did not come is never counted, so its cost needs another limit: after this
 * many failed calls in a day no more are made for this player. One press makes at most two calls,
 * so this is five presses that fail. A refusal without a picture costs less than one cent; a paid
 * picture that we could not read costs up to 12 cents ($60 for a million image tokens, 2,048 a
 * call). So one player can cost at most about $1.40 a day with nothing to show for it.
 */
export const FAILED_PICTURES_PER_DAY = 10;
/** `ai_usage.provider` of those refund rows. */
const OUTAGE_REFUND_MARK = 'outage-refund';

/** A provider's token count as a whole number; missing or unreadable is 0. */
const tokenCount = (value: number | undefined): number =>
  value != null && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;

export class AIUsageService {
  static async recordProviderUsage(opts: {
    userId: string;
    orgId?: string | null;
    /** Game session this cost belongs to, when the caller knows it (#2218, #2242). */
    sessionId?: string | null;
    plan: string;
    type: UsageType;
    provider: string;
    model?: string;
    inputTokens: number;
    outputTokens: number;
    /**
     * The parts of `inputTokens` that the provider read from, and wrote to, its prompt
     * cache (#2267). Both are inside `inputTokens`, not beside it. Each is priced at the
     * model's own cache rate, or at the input rate when that rate is not known.
     */
    cachedInputTokens?: number;
    cacheWriteTokens?: number;
    /**
     * The part of `outputTokens` that is image output, when the provider reports
     * it (OpenRouter: usage.completion_tokens_details.image_tokens). Priced at the
     * model's image-output rate; the rest of `outputTokens` is priced as text.
     * Leave undefined when the provider gives no breakdown: an image call is then
     * priced entirely at the image rate (the higher one) and the column stays NULL.
     */
    imageOutputTokens?: number;
    /**
     * Dollar amount already computed by the caller. Voice uses a per-character
     * price, which the per-million token table cannot express. When omitted,
     * cost is derived from model-pricing.
     */
    costUsd?: number;
    /** Pinned period key from the reservation being charged (#1804). When omitted, the current period is used. */
    periodStart?: string;
  }): Promise<number | null> {
    const model = opts.model || 'unknown';
    const pricing = getModelPricing(model);
    const explicitCost =
      opts.costUsd != null && Number.isFinite(opts.costUsd) ? Math.max(0, opts.costUsd) : undefined;
    if (!pricing && explicitCost == null) {
      logger.warn({
        msg: 'AI_USAGE_UNKNOWN_MODEL_PRICING',
        provider: opts.provider,
        model,
      });
    }
    const inputTokens = Math.max(0, Math.floor(opts.inputTokens));
    const outputTokens = Math.max(0, Math.floor(opts.outputTokens));
    let cacheReadTokens = tokenCount(opts.cachedInputTokens);
    let cacheWriteTokens = tokenCount(opts.cacheWriteTokens);
    if (cacheReadTokens + cacheWriteTokens > inputTokens) {
      // The parts are more than the whole: the breakdown is not usable, so full price.
      logger.warn({
        msg: 'AI_USAGE_CACHE_TOKENS_MISMATCH',
        provider: opts.provider,
        model,
        inputTokens,
        cacheReadTokens,
        cacheWriteTokens,
      });
      cacheReadTokens = 0;
      cacheWriteTokens = 0;
    }
    const inputRate = pricing?.input ?? 0;
    const reportedImageOutputTokens =
      opts.imageOutputTokens == null || !Number.isFinite(opts.imageOutputTokens)
        ? null
        : Math.min(outputTokens, Math.max(0, Math.floor(opts.imageOutputTokens)));
    const pricedImageOutputTokens =
      reportedImageOutputTokens ??
      (opts.type === 'image' && pricing?.imageOutput != null ? outputTokens : 0);
    const textOutputTokens = outputTokens - pricedImageOutputTokens;
    const costUsd =
      explicitCost ??
      ((inputTokens - cacheReadTokens - cacheWriteTokens) * inputRate +
        cacheReadTokens * (pricing?.cacheRead ?? inputRate) +
        cacheWriteTokens * (pricing?.cacheWrite ?? inputRate) +
        textOutputTokens * (pricing?.output ?? 0) +
        pricedImageOutputTokens * (pricing?.imageOutput ?? pricing?.output ?? 0)) /
        1_000_000;
    const period = opts.periodStart ?? AIUsageService.periodKey(opts.type);

    try {
      await AIUsageService.ensureTable();

      // #350 FIX round 2: return the row id so the deploy smoke can delete the
      // rows its probe turn created.
      const inserted = await sql`
        INSERT INTO ai_usage (
          org_id, user_id, plan, type, units, period_start,
          provider, model, input_tokens, output_tokens, total_tokens, cost_usd,
          image_output_tokens, session_id
        ) VALUES (
          ${opts.orgId || null}, ${opts.userId}, ${opts.plan}, ${opts.type}, 0, ${period},
          ${opts.provider}, ${model}, ${inputTokens}, ${outputTokens}, ${inputTokens + outputTokens}, ${costUsd},
          ${reportedImageOutputTokens}, ${opts.sessionId || null}
        )
        RETURNING id
      `;
      const usageId = inserted.length > 0 && inserted[0].id != null ? Number(inserted[0].id) : null;
      const totals = await sql`
        SELECT COALESCE(SUM(cost_usd), 0) AS cost_usd
        FROM ai_usage WHERE user_id = ${opts.userId} AND period_start = ${period}
      `;
      logger.info({
        msg: 'AI_USAGE_DAILY_COST',
        userId: opts.userId,
        period,
        costUsd: Number(totals[0]?.cost_usd || 0),
      });
      return Number.isFinite(usageId) ? usageId : null;
    } catch (error) {
      // Was previously swallowed with no severity guarantee: if this insert fails
      // (e.g. the ai_usage table is missing the provider/model/token/cost columns
      // it writes to) usage tracking silently stops. Always surface at >= warn.
      logger.warn({
        msg: 'AI_USAGE_DETAIL_DB_ERROR',
        error: error instanceof Error ? error.message : error,
        userId: opts.userId,
        orgId: opts.orgId || null,
        provider: opts.provider,
        model,
      });
      // The insert failed: there is no row id to hand back.
      return null;
    }
  }

  private static readonly DEFAULT_QUOTAS: Record<string, QuotaConfig> = {
    free: {
      // llm: User-initiated chat messages (15/day, #2510)
      // llm_system: Background tasks like memory extraction, world building (500/day - generous for side effects)
      // image 1/day (#2510). voice 0: ElevenLabs is off; browser/Kokoro only (#2178).
      // Voice limits are in units of VOICE_CHARS_PER_UNIT characters (ceil(chars / 100) per call).
      daily: { llm: STORY_TURNS_A_DAY.free, llm_system: 500, image: PICTURES_A_DAY.free },
      monthly: { voice: 0 },
    },
    pro: {
      // Legend (#2510): 40 messages, 2 images a day; 540 voice units
      // (54,000 premium-voice characters = 60 minutes) a month (#58).
      daily: {
        llm: STORY_TURNS_A_DAY.pro,
        llm_system: 1000,
        image: PICTURES_A_DAY.pro,
      },
      monthly: { voice: VOICE_MONTHLY_UNIT_LIMITS.pro },
    },
    enterprise: {
      daily: {
        llm: 1000,
        llm_system: 5000,
        image: 500,
      },
      monthly: { voice: VOICE_MONTHLY_UNIT_LIMITS.enterprise },
    },
    // Playtest accounts (#2474). Own plan so their spend stays out of the plan='pro' rows.
    tester: {
      daily: {
        llm: 500,
        llm_system: 5000,
        image: 50,
      },
      monthly: { voice: VOICE_MONTHLY_UNIT_LIMITS.tester },
    },
  };

  // Read only by getQuotaStatus's display fallback. Nothing writes it since #2673 step 3b.
  private static readonly memTotals = new Map<string, { units: number; period: string }>();

  // Track if DB table has been initialized in this process
  private static dbInitialized = false;

  /**
   * Ensure the ai_usage table exists and has all columns written by both
   * recordProviderUsage() (provider/model/token/cost detail columns) and
   * checkQuotaAndConsume() (quota-only columns). Idempotent and run at most
   * once per process; safe to call from either write path.
   */
  private static async ensureTable(): Promise<void> {
    if (AIUsageService.dbInitialized) return;

    await sql`
      CREATE TABLE IF NOT EXISTS ai_usage (
        org_id TEXT,
        user_id TEXT,
        plan TEXT,
        type TEXT,
        units INTEGER NOT NULL,
        period_start DATE NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        provider TEXT,
        model TEXT,
        input_tokens INTEGER,
        output_tokens INTEGER,
        total_tokens INTEGER,
        cost_usd NUMERIC,
        -- #350 FIX round 3: stable row id for the deploy smoke's cleanup
        -- (DELETE /v1/llm/usage by id). Existing tables get it from
        -- migration 0020_ai_usage_id_pk; this covers fresh databases.
        id SERIAL PRIMARY KEY
      )
    `;

    // Patch environments where the table pre-dates the provider/model/token/cost
    // columns that recordProviderUsage() writes to. Without these, every
    // detailed-usage insert throws and used to be swallowed silently.
    await sql`ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS provider TEXT`;
    await sql`ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS model TEXT`;
    await sql`ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS input_tokens INTEGER`;
    await sql`ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS output_tokens INTEGER`;
    await sql`ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS total_tokens INTEGER`;
    await sql`ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS cost_usd NUMERIC`;
    await sql`ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS session_id TEXT`;
    await sql`ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS image_output_tokens INTEGER`;
    // #350 FIX round 3: the id SERIAL PRIMARY KEY now comes from migration
    // 0020_ai_usage_id_pk (runtime DDL for schema changes is not allowed).

    AIUsageService.dbInitialized = true;
  }

  /**
   * Get quota configuration for a plan
   */
  private static getPlanQuota(plan: string): QuotaConfig {
    const p = (plan || 'free').toLowerCase();
    const quota = AIUsageService.DEFAULT_QUOTAS[p];
    return quota || AIUsageService.DEFAULT_QUOTAS['free']!;
  }

  /**
   * Period key for a usage type. Daily types key on the UTC date
   * (YYYY-MM-DD); voice keys on the first of the UTC month (YYYY-MM-01)
   * because its bucket is monthly (#58).
   */
  private static periodKey(type: UsageType, now = new Date()): string {
    const y = now.getUTCFullYear();
    const m = String(now.getUTCMonth() + 1).padStart(2, '0');
    if (type === 'voice') return `${y}-${m}-01`;
    const d = String(now.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  /**
   * Get reset time for a usage type: next UTC midnight for daily types, the
   * 1st of next month (00:00 UTC) for voice (#58).
   */
  private static getResetAt(type: UsageType, now = new Date()): string {
    if (type === 'voice') {
      return new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0),
      ).toISOString();
    }
    return new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0),
    ).toISOString();
  }

  /** Limit, period key and reset time for one plan + type. */
  private static quotaWindow(
    plan: string,
    type: UsageType,
    now = new Date(),
  ): {
    limit: number;
    periodStart: string;
    resetAt: string;
  } {
    const quota = AIUsageService.getPlanQuota(plan);
    return {
      limit: type === 'voice' ? quota.monthly.voice : quota.daily[type],
      periodStart: AIUsageService.periodKey(type, now),
      resetAt: AIUsageService.getResetAt(type, now),
    };
  }

  /**
   * Check quota availability and consume units if allowed.
   * Throws QuotaUnavailableError when the DB is unreachable: the request is refused, not allowed.
   */
  static async checkQuotaAndConsume(opts: {
    orgId?: string | null;
    userId: string;
    plan: string;
    type: UsageType;
    units?: number;
  }): Promise<{
    allowed: boolean;
    remaining: number;
    resetAt: string;
    usageId: number | null;
    /** Period key the consume was written under. Callers carry it to the refund/record calls so a month rollover cannot split the reservation (#1804). */
    periodStart: string;
    /** #2373: refused because `FAILED_PICTURES_PER_DAY` pictures did not come today. */
    failuresReached?: true;
  }> {
    const { userId, orgId, plan, type } = opts;
    const units = Math.max(1, Math.floor(opts.units ?? 1));
    const { limit, periodStart: pkey, resetAt } = AIUsageService.quotaWindow(plan, type);
    // Exclusive upper bound of the period (the reset date): the 1st of next
    // month for voice, tomorrow for daily types. Without it the voice SUM
    // would also count any future-dated row.
    const pend = resetAt.slice(0, 10);

    // Try Postgres
    try {
      await AIUsageService.ensureTable();

      // TOCTOU fix: the guarded INSERT...SELECT below only checks the SUM()
      // against `limit` at statement time. Under concurrency, two requests can
      // both read the same pre-insert SUM(), both pass the WHERE guard, and
      // both insert - overrunning the daily quota. Serialize per-user (scoped
      // by org when present) with a transaction-scoped Postgres advisory lock
      // so concurrent requests for the same scope queue instead of racing.
      // The lock key is built in JS (not `orgId || null` concatenated in SQL)
      // so a null orgId can't collapse the hashtext() input to SQL NULL.
      const lockScope = `${orgId || ''}:${userId}`;

      const outcome = await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtext(${lockScope}))`;

        if (type === 'image') {
          const [today] = await tx`
            SELECT COUNT(*) AS failed FROM ai_usage
            WHERE user_id = ${userId} AND period_start = ${pkey}
              AND type = 'image' AND provider = ${OUTAGE_REFUND_MARK}
          `;
          if (Number(today?.failed) >= FAILED_PICTURES_PER_DAY) {
            return { allowed: false, remaining: 0, usageId: null, failuresReached: true as const };
          }
        }

        // Voice is a monthly bucket (#58): the SUM counts every voice row from
        // this calendar month, including daily-shaped rows written before the
        // monthly bucket shipped, and nothing dated on/after the reset date.
        // Daily types match one period_start. The boolean parameters keep one
        // shape for both (no nested fragment, so the DB-down unit mocks still work).
        // ⚡ Bolt: Consolidated SELECT and INSERT into a single atomic query to reduce round-trips from 2 to 1.
        // This uses a subquery to verify quota availability before inserting, returning the new total on success.
        // Now safe under concurrency because the advisory lock above serializes
        // same-scope transactions.
        const result = await tx`
          INSERT INTO ai_usage (org_id, user_id, plan, type, units, period_start)
          SELECT ${orgId || null}, ${userId}, ${plan}, ${type}, ${units}, ${pkey}
          WHERE (
            SELECT COALESCE(SUM(units), 0)
            FROM ai_usage
            WHERE (org_id = ${orgId || null} OR user_id = ${userId})
              AND type = ${type}
              AND period_start >= ${pkey}
              AND (${type === 'voice'} OR period_start = ${pkey})
              AND (${type !== 'voice'} OR period_start < ${pend})
          ) + ${units} <= ${limit}
          RETURNING id, (
            SELECT COALESCE(SUM(units), 0)
            FROM ai_usage
            WHERE (org_id = ${orgId || null} OR user_id = ${userId})
              AND type = ${type}
              AND period_start >= ${pkey}
              AND (${type === 'voice'} OR period_start = ${pkey})
              AND (${type !== 'voice'} OR period_start < ${pend})
          ) AS total
        `;

        if (result.length > 0) {
          // RETURNING's subquery reads the table before this INSERT, so it is usage before this
          // call. Add this call's units to report what is left after it (#2673 step 3b).
          const usedAfter = Number(result[0].total || 0) + units;
          // #350 FIX round 2: the row id lets the deploy smoke delete the rows
          // its probe turn created.
          const usageId = typeof result[0].id === 'number' ? result[0].id : Number(result[0].id);
          return {
            allowed: true,
            remaining: Math.max(0, limit - usedAfter),
            usageId: Number.isFinite(usageId) ? usageId : null,
          };
        }

        // Quota exceeded: Fall back to a simple SELECT to get the current usage for the response
        const rows = await tx`
          SELECT COALESCE(SUM(units), 0) AS total
          FROM ai_usage
          WHERE (org_id = ${orgId || null} OR user_id = ${userId})
            AND type = ${type}
            AND period_start >= ${pkey}
            AND (${type === 'voice'} OR period_start = ${pkey})
            AND (${type !== 'voice'} OR period_start < ${pend})
        `;
        const used = Number(rows?.[0]?.total || 0);
        return { allowed: false, remaining: Math.max(0, limit - used), usageId: null };
      });

      return { ...outcome, resetAt, periodStart: pkey };
    } catch (error) {
      // Fail closed (#2673): a per-process memory counter let a free user past the
      // daily limit while the DB was down, and limits multiplied by worker count.
      logger.error({ msg: 'AI_USAGE_DB_ERROR', error, fallback: 'refuse' });
      throw new QuotaUnavailableError();
    }
  }

  /**
   * Give back units a checkQuotaAndConsume() call took. Quota is accounted as
   * SUM(units) over the period's rows (today for daily types, this calendar
   * month for voice), so a negative-units row restores the unit.
   * Used when the turn that consumed the unit never reached a model (#350:
   * provider key/credit limit) — the player must not pay for the outage.
   * Throws on DB error; callers log and move on (the turn is already degraded).
   *
   * No advisory lock (unlike checkQuotaAndConsume): each consume site refunds
   * its own unit at most once, on the same scope columns, so concurrent
   * refunds of the same unit cannot happen — the SUM still nets to zero. If
   * this is ever called from anywhere else, revisit.
   */
  static async refundQuota(opts: {
    orgId?: string | null;
    userId: string;
    plan: string;
    type: UsageType;
    units?: number;
    /** Pinned period key from the reserve that took these units (#1804). When omitted, the current period is used. */
    periodStart?: string;
  }): Promise<void> {
    const { userId, orgId, plan, type } = opts;
    const units = Math.max(1, Math.floor(opts.units ?? 1));
    const pkey = opts.periodStart ?? AIUsageService.periodKey(type);
    await AIUsageService.ensureTable();
    await sql`
      INSERT INTO ai_usage (org_id, user_id, plan, type, units, period_start)
      VALUES (${orgId || null}, ${userId}, ${plan}, ${type}, ${-units}, ${pkey})
    `;
  }

  /**
   * Delete ai_usage rows by id, scoped to the calling user (#350 FIX round 2).
   * The deploy smoke deletes the rows its probe turn created (the ids the
   * generate response carried back) so deploys stop accumulating usage rows.
   * Returns the number of rows deleted. Never touches another user's rows.
   */
  static async deleteUsageRows(opts: {
    userId: string;
    ids: number[];
  }): Promise<{ deleted: number }> {
    const { userId, ids } = opts;
    const cleanIds = [...new Set(ids)].filter(
      (id) => typeof id === 'number' && Number.isFinite(id),
    );
    if (cleanIds.length === 0) return { deleted: 0 };
    await AIUsageService.ensureTable();
    const rows = await sql`
      DELETE FROM ai_usage
      WHERE user_id = ${userId} AND id = ANY(${cleanIds})
      RETURNING id
    `;
    return { deleted: rows.length };
  }

  /**
   * #46: give back the unit of a turn that no storyteller answered, at most
   * `OUTAGE_REFUNDS_PER_DAY` times for each player and day: such a call can cost us
   * model tokens, and a caller can make it fail on purpose. The refund row's
   * `provider` marks it, so key-limit refunds (`refundQuota`) are not counted and
   * have no limit. A picture is always given back (#2373), and does not cost the player the
   * refund of a message; `checkQuotaAndConsume` limits the calls. The count and the insert run
   * under the lock that checkQuotaAndConsume takes, so parallel requests cannot pass the limit.
   * Returns false when the limit is reached and the unit stays spent.
   */
  static async refundOutage(opts: {
    userId: string;
    plan: string;
    type: UsageType;
    /** Pinned period key from the reserve that took the unit (#1804). */
    periodStart: string;
  }): Promise<boolean> {
    const { userId, plan, type, periodStart } = opts;
    await AIUsageService.ensureTable();
    return sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`:${userId}`}))`;
      const rows = await tx`
        INSERT INTO ai_usage (user_id, plan, type, units, period_start, provider)
        SELECT ${userId}, ${plan}, ${type}, -1, ${periodStart}, ${OUTAGE_REFUND_MARK}
        WHERE ${type === 'image'} OR (
          SELECT COUNT(*) FROM ai_usage
          WHERE user_id = ${userId}
            AND period_start = ${periodStart}
            AND provider = ${OUTAGE_REFUND_MARK}
            AND type <> 'image'
        ) < ${OUTAGE_REFUNDS_PER_DAY}
        RETURNING id
      `;
      return rows.length > 0;
    });
  }

  /**
   * Get current quota status without consuming units
   */
  static async getQuotaStatus(opts: {
    orgId?: string | null;
    userId: string;
    plan: string;
    type: UsageType;
  }): Promise<{
    plan: string;
    limits: QuotaConfig;
    usage: number;
    remaining: number;
    /** Voice only: remaining quota in characters (remaining units × VOICE_CHARS_PER_UNIT). */
    remainingCharacters?: number;
    resetAt: string;
  }> {
    const { userId, orgId, plan, type } = opts;
    const { limit, periodStart: pkey, resetAt } = AIUsageService.quotaWindow(plan, type);
    // Exclusive upper bound of the period (the reset date); see checkQuotaAndConsume.
    const pend = resetAt.slice(0, 10);
    const scope = orgId || userId;
    const key = `${scope}:${type}:${pkey}`;

    let used = 0;

    // Try Postgres
    try {
      const rows = await sql`
        SELECT COALESCE(SUM(units), 0) AS total
        FROM ai_usage
        WHERE (org_id = ${orgId || null} OR user_id = ${userId})
          AND type = ${type}
          AND period_start >= ${pkey}
          AND (${type === 'voice'} OR period_start = ${pkey})
          AND (${type !== 'voice'} OR period_start < ${pend})
      `;
      used = Number(rows?.[0]?.total || 0);
    } catch (error) {
      logger.error({ msg: 'AI_USAGE_DB_READ_ERROR', error, fallback: 'memory' });
      // Memory fallback
      const cur = AIUsageService.memTotals.get(key);
      used = cur && cur.period === pkey ? cur.units : 0;
    }

    const remaining = Math.max(0, limit - used);
    return {
      plan,
      limits: AIUsageService.getPlanQuota(plan),
      usage: used,
      remaining,
      ...(type === 'voice' ? { remainingCharacters: remaining * VOICE_CHARS_PER_UNIT } : {}),
      resetAt,
    };
  }

  /**
   * Fails closed before a provider call (#2673): the usage store must answer a probe. The status
   * read below falls back to memory for display, so it cannot prove the store is reachable.
   */
  static async assertUsageStoreAvailable(): Promise<void> {
    try {
      await sql`SELECT 1`;
    } catch (error) {
      logger.error({ msg: 'AI_USAGE_DB_ERROR', error, fallback: 'refuse', stage: 'precheck' });
      throw new QuotaUnavailableError();
    }
  }

  /**
   * Quota status for every displayable type at once, for the account page.
   * Voice is reported in characters (stored quota units × VOICE_CHARS_PER_UNIT)
   * so clients never convert units themselves; llm and image stay in counts.
   * Limits come from the same DEFAULT_QUOTAS the quota checks enforce, so the
   * displayed character cap always matches the value enforcement refuses at.
   * Each entry carries its own resetAt: daily types reset at the next UTC
   * midnight, voice at the 1st of next month (#58).
   */
  static async getAllQuotaStatuses(opts: {
    orgId?: string | null;
    userId: string;
    plan: string;
  }): Promise<{
    plan: string;
    resetAt: string;
    quotas: Record<
      'llm' | 'image' | 'voice',
      { limit: number; usage: number; remaining: number; resetAt: string }
    >;
  }> {
    const { userId, orgId, plan } = opts;
    const [llm, image, voice] = await Promise.all([
      AIUsageService.getQuotaStatus({ userId, orgId, plan, type: 'llm' }),
      AIUsageService.getQuotaStatus({ userId, orgId, plan, type: 'image' }),
      AIUsageService.getQuotaStatus({ userId, orgId, plan, type: 'voice' }),
    ]);
    const limitFor = (status: { limits: QuotaConfig }, type: UsageType): number =>
      type === 'voice' ? status.limits.monthly.voice : status.limits.daily[type];
    const entry = (
      status: {
        limits: QuotaConfig;
        usage: number;
        remaining: number;
        resetAt: string;
      },
      type: UsageType,
    ) => ({
      limit: limitFor(status, type),
      usage: status.usage,
      remaining: status.remaining,
      resetAt: status.resetAt,
    });
    return {
      plan,
      resetAt: llm.resetAt,
      quotas: {
        llm: entry(llm, 'llm'),
        image: entry(image, 'image'),
        voice: {
          limit: voice.limits.monthly.voice * VOICE_CHARS_PER_UNIT,
          usage: voice.usage * VOICE_CHARS_PER_UNIT,
          remaining: voice.remaining * VOICE_CHARS_PER_UNIT,
          resetAt: voice.resetAt,
        },
      },
    };
  }
}
