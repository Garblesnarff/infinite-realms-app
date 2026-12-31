import { useEffect, useState } from 'react';

import { planHasPaidFeatures } from '../../../shared/plan-features';

import type { SessionListApiRow } from '../../../shared/session-list-contract';

import { useOptionalAuth } from '@/contexts/AuthContext';
import logger from '@/lib/logger';
import { userDataApi } from '@/services/user-data-api';

/** True only for a plan that is loaded and is Free. A plan that is not known is never shown as Free (#351). */
export const isFreePlan = (plan: string | null | undefined): boolean =>
  plan != null && !planHasPaidFeatures(plan);

export const useIsFreePlan = (): boolean => isFreePlan(useOptionalAuth()?.userPlan);

/**
 * A hero keeps the id of a campaign that was deleted. That is no home (the server has the same rule).
 * Without a campaign list nothing is known to be a home, and the server decides.
 */
export const existingCampaignId = (
  id: string | null | undefined,
  campaigns: ReadonlyArray<{ id: string }> | undefined,
): string | null => campaigns?.find((campaign) => campaign.id === id)?.id ?? null;

type Filter = { characterId: string } | { campaignId: string };

/**
 * The sessions behind the Free rule (`shared/hero-adventure-rule.ts`). `rows` is null when they are
 * not read: the plan is not Free, or the read failed. Then nothing is locked and the server decides.
 */
export function useSessionsForFreeRule(
  filter: Filter,
  enabled: boolean,
): { rows: SessionListApiRow[] | null; isLoading: boolean } {
  const [state, setState] = useState<{
    key: string;
    rows: SessionListApiRow[] | null;
  }>();
  const key = JSON.stringify(filter);

  useEffect(() => {
    if (!enabled) return;
    let current = true;
    const load = async (): Promise<void> => {
      let rows: SessionListApiRow[] | null = [];
      try {
        const limit = 100;
        for (let offset = 0; ; offset += limit) {
          const page = await userDataApi.listSessions({
            ...(JSON.parse(key) as Filter),
            limit,
            offset,
          });
          rows.push(...page);
          if (page.length < limit) break;
        }
      } catch (error) {
        logger.error('Error reading the sessions for the plan rule:', error);
        rows = null;
      }
      if (current) setState({ key, rows });
    };
    void load();
    return () => {
      current = false;
    };
  }, [enabled, key]);

  const loaded = state?.key === key ? state : undefined;
  return { rows: (enabled && loaded?.rows) || null, isLoading: enabled && !loaded };
}
