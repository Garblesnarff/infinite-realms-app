import { useEffect } from 'react';

import { planHasPaidFeatures } from '../../shared/plan-features';

import type { UserPlan } from '@/contexts/AuthContext';

/** How often the account page re-reads the plan after Stripe sends the user back. */
export const LEGEND_RETURN_POLL_MS = 2000;
/** Extra reads after the immediate refresh. 15 × 2s is 30s. */
export const LEGEND_RETURN_POLL_LIMIT = 15;

/**
 * After Stripe returns with ?success=true, the first plan read can still be
 * free. Ask again until the plan is paid, 30s pass, or the page unmounts.
 */
export function useLegendReturnPoll(
  success: boolean,
  userPlan: UserPlan | null | undefined,
  refreshUserPlan: () => void,
): void {
  useEffect(() => {
    if (!success) return;
    if (planHasPaidFeatures(userPlan)) return;
    let attempts = 0;
    const timer = setInterval(() => {
      attempts += 1;
      refreshUserPlan();
      if (attempts >= LEGEND_RETURN_POLL_LIMIT) clearInterval(timer);
    }, LEGEND_RETURN_POLL_MS);
    return () => clearInterval(timer);
  }, [success, userPlan, refreshUserPlan]);
}
