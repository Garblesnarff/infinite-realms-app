/**
 * Grace window for a past_due Legend subscription (#2312).
 *
 * A past_due subscription keeps Legend for 21 days from `current_period_start` of the unpaid
 * period (measured against the server clock). After 21 days it reads as free even if Stripe's
 * dashboard setting leaves the subscription in `past_due` with no further webhooks.
 */

export const PAST_DUE_GRACE_DAYS = 21;
export const PAST_DUE_GRACE_MS = PAST_DUE_GRACE_DAYS * 24 * 60 * 60 * 1000;

/**
 * Returns true when `periodStart` is within the 21-day grace window of `nowMs`.
 * Accepts a Stripe Unix timestamp (seconds), a Date, or an ISO string.
 * Missing or invalid timestamps fail closed (false).
 */
export function isPastDueWithinGrace(
  periodStart: Date | string | number | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (periodStart == null) return false;
  const startMs =
    typeof periodStart === 'number'
      ? periodStart * 1000
      : periodStart instanceof Date
        ? periodStart.getTime()
        : Date.parse(periodStart);
  if (!Number.isFinite(startMs)) return false;
  return nowMs - startMs < PAST_DUE_GRACE_MS;
}

/**
 * Effective plan for a users row. If the subscription is `past_due` and more than 21 days have
 * passed since `subscriptionPeriodStart`, the effective plan drops to `'free'`.
 */
export function resolveEffectivePlan(
  plan: string | null | undefined,
  subscriptionStatus: string | null | undefined,
  subscriptionPeriodStart: Date | string | null | undefined,
  nowMs: number = Date.now(),
): string {
  const normalized = (plan ?? 'free').toLowerCase();
  if (normalized === 'free' || normalized === 'tester') return normalized;
  if (subscriptionStatus?.toLowerCase() === 'past_due') {
    return isPastDueWithinGrace(subscriptionPeriodStart, nowMs) ? normalized : 'free';
  }
  return normalized;
}
