import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { planHasPaidFeatures } from '../../shared/plan-features';

import type { UserPlan } from '@/contexts/AuthContext';

/** How often the account page re-reads the plan after Stripe sends the user back. */
export const LEGEND_RETURN_POLL_MS = 2000;
/** Extra reads after the immediate refresh. 15 × 2s is 30s. */
export const LEGEND_RETURN_POLL_LIMIT = 15;

/** Shown while ?success=true and the plan is still unpaid. */
export const LEGEND_RETURN_WAITING_TOAST = 'Payment received. Your plan updates in a minute.';
/** Shown once the plan read after the return is a paid plan. */
export const LEGEND_RETURN_WELCOME_TOAST = 'Welcome to Legend';

/**
 * After Stripe returns with ?success=true, the first plan read can still be
 * free. Ask again until the plan is paid, 30s pass, or the page unmounts.
 * Returns true when those reads finished and the plan is still unpaid.
 */
export function useLegendReturnPoll(
  success: boolean,
  userPlan: UserPlan | null | undefined,
  refreshUserPlan: () => void,
): boolean {
  const [exhausted, setExhausted] = useState(false);
  const paid = planHasPaidFeatures(userPlan);

  useEffect(() => {
    if (!success || paid) return;
    // A new poll (a new refresh function, or a return to unpaid) starts clean.
    setExhausted(false);
    let attempts = 0;
    const timer = setInterval(() => {
      attempts += 1;
      refreshUserPlan();
      if (attempts >= LEGEND_RETURN_POLL_LIMIT) {
        clearInterval(timer);
        setExhausted(true);
      }
    }, LEGEND_RETURN_POLL_MS);
    return () => clearInterval(timer);
  }, [success, paid, refreshUserPlan]);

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
