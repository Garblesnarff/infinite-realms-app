/**
 * The body of `GET /v1/llm/quota`, on both sides of the wire (#2321).
 *
 * `story-turns-left-2321.real-db.test.ts` asserts that the real route answers exactly this for the
 * units in the real `ai_usage` table; the client tests feed it to the real game screen.
 */
const DAILY = {
  free: { llm: 15, llm_system: 500, image: 1 },
  pro: { llm: 40, llm_system: 1000, image: 2 },
  tester: { llm: 500, llm_system: 5000, image: 50 },
} as const;
const VOICE_UNITS = { free: 0, pro: 540, tester: 6000 } as const;

export type QuotaFixturePlan = keyof typeof DAILY;

/** The plan's daily limit of story turns. */
export const dailyStoryTurns = (plan: QuotaFixturePlan): number => DAILY[plan].llm;

/** The body with `remaining` story turns left; no image and no voice line was used. */
export function quotaStatusBody(
  plan: QuotaFixturePlan,
  remaining: number,
  resets: { daily: string; monthly: string },
): Record<string, unknown> {
  const usage = DAILY[plan].llm - remaining;
  const unused = (limit: number, resetAt: string): Record<string, unknown> => ({
    limit,
    usage: 0,
    remaining: limit,
    resetAt,
  });
  return {
    plan,
    limits: { daily: DAILY[plan], monthly: { voice: VOICE_UNITS[plan] } },
    usage,
    remaining,
    resetAt: resets.daily,
    quotas: {
      llm: { limit: DAILY[plan].llm, usage, remaining, resetAt: resets.daily },
      image: unused(DAILY[plan].image, resets.daily),
      voice: unused(VOICE_UNITS[plan] * 100, resets.monthly),
    },
  };
}
