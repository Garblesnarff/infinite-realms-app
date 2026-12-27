/** Plan names the server can put on a user. `tester` is for playtest accounts (#2474). */
export type UserPlan = 'free' | 'pro' | 'enterprise' | 'tester';

/** Story turns a day. The server's quota, the price page and the account page read it here (#2344). */
export const STORY_TURNS_A_DAY = { free: 15, pro: 40 } as const;

/** Pictures a day. The same places read it here (#2393). */
export const PICTURES_A_DAY = { free: 1, pro: 2 } as const;

/** Minutes of premium voice a month on Legend; Free has none. The server counts characters (#58). */
export const PREMIUM_VOICE_MINUTES_A_MONTH = 60;

/** Plans that get the paid feature set. Every plan feature gate goes through planHasPaidFeatures. */
const PAID_FEATURE_PLANS: ReadonlySet<string> = new Set(['pro', 'enterprise', 'tester']);

export function planHasPaidFeatures(plan: string | null | undefined): boolean {
  return plan != null && PAID_FEATURE_PLANS.has(plan.toLowerCase());
}

/**
 * Legend (pro), enterprise, and playtest accounts default to metered premium
 * voice. Free, and a plan that has not loaded, default to in-browser Kokoro.
 */
export function planDefaultsToPremiumVoice(plan: string | null | undefined): boolean {
  return planHasPaidFeatures(plan);
}
