import { useState, useCallback, useEffect, useMemo, useRef } from 'react';

import type { UserPlan } from '../../../shared/plan-features';

import { readQuota } from '@/hooks/read-quota';
import logger from '@/lib/logger';
import { getAccessToken } from '@/services/auth/TokenService';
import { isOffline } from '@/utils/network';

export type { UserPlan };

interface UseUserPlanProps {
  user: { id: string; email: string } | null;
  loading: boolean;
}

/**
 * Backoff for the plan refetch after a failed fetch (#351): 1s, 2s, 4s…
 * capped at 30s. A reload that hits a blip (or a tester on a flaky network)
 * must not sit on a wrong "Free Tier" label forever, but it also must not
 * hammer the quota endpoint.
 */
const PLAN_RETRY_BASE_MS = 1000;
const PLAN_RETRY_MAX_MS = 30_000;

/**
 * The last plan that a tab of this browser read, as `<user id>:<plan>`. The tab where he paid writes
 * it, and the other open tabs hear of it by the `storage` event (#2393).
 */
export const PLAN_SEEN_KEY = 'ir-plan-seen';

function tellOtherTabs(seen: string): void {
  try {
    if (localStorage.getItem(PLAN_SEEN_KEY) !== seen) localStorage.setItem(PLAN_SEEN_KEY, seen);
  } catch {
    // Storage unavailable: the other tabs read their plan when they load.
  }
}

const retryDelayMs = (attempt: number): number =>
  Math.min(PLAN_RETRY_BASE_MS * 2 ** attempt, PLAN_RETRY_MAX_MS);

/**
 * Hook to manage user plan state and fetching.
 * Extracted from AuthContext.
 *
 * #351: a failed fetch never downgrades the plan. The last known plan stays
 * rendered; when there is none, the UI shows "Plan unavailable — retry"
 * instead of "Free Tier", and the fetch retries with backoff.
 */
export function useUserPlan({ user, loading }: UseUserPlanProps): {
  userPlan: UserPlan | null;
  userPlanLoading: boolean;
  userPlanError: boolean;
  refreshUserPlan: () => Promise<void>;
} {
  const [userPlan, setUserPlan] = useState<UserPlan | null>(null);
  const [userPlanLoading, setUserPlanLoading] = useState(false);
  const [userPlanError, setUserPlanError] = useState(false);
  // The account the current plan belongs to. A response that lands after
  // sign-out or an account switch must not paint the old account's plan.
  const userIdRef = useRef<string | null>(user?.id ?? null);
  userIdRef.current = user?.id ?? null;
  const retryAttemptRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearPendingRetry = useCallback(() => {
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const fetchUserPlan = useCallback(async () => {
    if (!user) {
      clearPendingRetry();
      setUserPlan(null);
      setUserPlanLoading(false);
      return;
    }

    // Not being able to reach the server is a fetch failure (#351): it must
    // never paint "Free Tier". Keep the last known plan (if any), surface the
    // retry state, and try again with backoff — the token may appear after an
    // auth refresh and the network may come back.
    const fail = (message: string, detail?: unknown): void => {
      logger.warn(message, detail);
      setUserPlanError(true);
      setUserPlanLoading(false);
      clearPendingRetry();
      const delay = retryDelayMs(retryAttemptRef.current);
      retryAttemptRef.current += 1;
      retryTimerRef.current = setTimeout(() => {
        retryTimerRef.current = null;
        void fetchUserPlan();
      }, delay);
    };

    if (isOffline()) {
      fail('Cannot load user plan: offline');
      return;
    }

    const requestedFor = user.id;
    setUserPlanLoading(true);
    if (!getAccessToken()) {
      fail('Failed to load user plan: no authentication token');
      return;
    }
    try {
      const data = await readQuota();
      if (!data) {
        throw new Error('Failed to fetch user plan');
      }

      if (userIdRef.current !== requestedFor) return;
      clearPendingRetry();
      retryAttemptRef.current = 0;
      setUserPlanError(false);
      const plan = (data.plan as UserPlan) || 'free';
      setUserPlan(plan);
      tellOtherTabs(`${requestedFor}:${plan}`);
    } catch (error) {
      if (userIdRef.current !== requestedFor) return;
      // #351: never downgrade the label on a client error. Keep the last
      // known plan; when there is none the UI shows "Plan unavailable —
      // retry". Retry with backoff.
      fail('Failed to load user plan', error);
    } finally {
      if (userIdRef.current === requestedFor) setUserPlanLoading(false);
    }
  }, [user, clearPendingRetry]);

  // Clear user plan when user logs out or a different account signs in, so
  // the previous account's plan never shows while the new one loads.
  const userId = user?.id ?? null;
  useEffect(() => {
    clearPendingRetry();
    retryAttemptRef.current = 0;
    setUserPlan(null);
    setUserPlanError(false);
    setUserPlanLoading(false);
  }, [userId, clearPendingRetry]);

  // A retry must never fire after unmount.
  useEffect(() => clearPendingRetry, [clearPendingRetry]);

  // Fetch user plan only after auth is fully loaded (not during refresh)
  useEffect(() => {
    // Don't fetch while still loading/refreshing auth - prevents race condition
    // where we might use stale tokens
    if (loading) return;
    if (!user) return;
    fetchUserPlan();
  }, [user, loading, fetchUserPlan]);

  // Another tab read another plan for this player, so this tab asks the server once (#2393).
  useEffect(() => {
    if (!userId || userPlan === null) return;
    const onSeen = (event: StorageEvent): void => {
      if (event.key !== PLAN_SEEN_KEY || !event.newValue?.startsWith(`${userId}:`)) return;
      if (event.newValue !== `${userId}:${userPlan}`) void fetchUserPlan();
    };
    window.addEventListener('storage', onSeen);
    return () => window.removeEventListener('storage', onSeen);
  }, [userId, userPlan, fetchUserPlan]);

  const refreshUserPlan = useCallback(async () => {
    clearPendingRetry();
    // The backoff goes on from where it was; only a good read resets it. The return from the payment
    // asks each few seconds, and with a reset each refused read brought two more (#2344).
    await fetchUserPlan();
  }, [clearPendingRetry, fetchUserPlan]);

  return useMemo(
    () => ({
      userPlan,
      userPlanLoading,
      userPlanError,
      refreshUserPlan,
    }),
    [userPlan, userPlanLoading, userPlanError, refreshUserPlan],
  );
}
