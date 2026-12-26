import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { planHasPaidFeatures } from '../../shared/plan-features';

import type { UserPlan } from '@/contexts/AuthContext';

/**
 * The waits between the plan reads after Stripe sends the user back: quick at first, then each 6 s,
 * for two minutes. The server allows 20 of these reads a minute for one address on Free
 * (`llm.perIp` in `server-bun/src/middleware/rate-limit.ts`), and the page itself takes some of
 * them. A read each 2 s ran into that limit, and Legend showed 16 s late (#2344).
 */
export const LEGEND_RETURN_POLL_WAITS_MS: readonly number[] = [
  2_000,
  3_000,
  5_000,
  ...Array<number>(19).fill(6_000),
];

/** Shown while ?success=true and the plan is still unpaid. */
export const LEGEND_RETURN_WAITING_TOAST = 'Payment received. Your plan updates in a minute.';
/** Shown once the plan read after the return is a paid plan. */
export const LEGEND_RETURN_WELCOME_TOAST = 'Welcome to Legend';

/**
 * After Stripe returns with ?success=true, the first plan read can still be
 * free. Ask again until the plan is paid, the waits end, or the page unmounts.
 * Returns true when those reads finished and the plan is still unpaid.
 */
export function useLegendReturnPoll(
  success: boolean,
  userPlan: UserPlan | null | undefined,
  refreshUserPlan: () => void,
): boolean {
  const [exhausted, setExhausted] = useState(false);
  const paid = planHasPaidFeatures(userPlan);
  // A renewed sign-in gives a new refresh function. It must not start the quick reads again.
  const refresh = useRef(refreshUserPlan);
  refresh.current = refreshUserPlan;

  useEffect(() => {
    if (!success || paid) return;
    // A new poll (a return to unpaid) starts clean.
    setExhausted(false);
    let timer: ReturnType<typeof setTimeout>;
    const waitForRead = (index: number): void => {
      timer = setTimeout(() => {
        refresh.current();
        if (index + 1 < LEGEND_RETURN_POLL_WAITS_MS.length) waitForRead(index + 1);
        else setExhausted(true);
      }, LEGEND_RETURN_POLL_WAITS_MS[index]);
    };
    waitForRead(0);
    return () => clearTimeout(timer);
  }, [success, paid]);

  return success && !paid && exhausted;
}

/**
 * The return must not say the plan is active before a paid read. A known
 * unpaid plan gets the waiting toast once. A paid plan gets the welcome
 * toast once. A plan that is still loading says neither.
 */
export function useLegendReturnNotice(
  success: boolean,
  userPlan: UserPlan | null | undefined,
  refreshUserPlan: () => void,
): boolean {
  const welcomed = useRef(false);
  const announcedWait = useRef(false);

  useEffect(() => {
    if (!success) return;
    if (planHasPaidFeatures(userPlan)) {
      if (welcomed.current) return;
      welcomed.current = true;
      toast.success(LEGEND_RETURN_WELCOME_TOAST);
      return;
    }
    if (userPlan == null || announcedWait.current) return;
    announcedWait.current = true;
    toast.success(LEGEND_RETURN_WAITING_TOAST);
  }, [success, userPlan]);

  return useLegendReturnPoll(success, userPlan, refreshUserPlan);
}
