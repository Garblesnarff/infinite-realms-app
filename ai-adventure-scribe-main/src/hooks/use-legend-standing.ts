import { useEffect, useState } from 'react';

import type { SubscriptionStatus } from '@/hooks/use-account-billing';

import { fetchWithAuth } from '@/infrastructure/api/rest-client';
import { getAccessToken } from '@/services/auth/TokenService';

/**
 * What a player without Legend can do about it (#2312, #2393). `buy`: he has none, or his last one
 * ended. `card`: he has one and its payment failed. `account`: he has one that Stripe or the bank
 * still looks at. With the last two the server starts no second Checkout.
 */
export type LegendStanding = 'buy' | 'card' | 'account';

const ENDED_STATUSES = ['canceled', 'refunded', 'incomplete_expired'];

export function legendStanding(
  subscription: Pick<SubscriptionStatus, 'subscriptionId' | 'status'> | null | undefined,
): LegendStanding {
  if (subscription?.status === 'past_due' || subscription?.status === 'unpaid') return 'card';
  return subscription?.subscriptionId && !ENDED_STATUSES.includes(subscription.status)
    ? 'account'
    : 'buy';
}

/** One read for each sign-in token; the places that offer Legend share it. */
let last: { token: string | null; read: Promise<LegendStanding> } | null = null;

async function readStanding(): Promise<LegendStanding> {
  try {
    const response = await fetchWithAuth('/v1/billing/subscription', { retryBudgetMs: 0 });
    if (response.ok) return legendStanding(await response.json());
  } catch {
    // The plan page reads it again and says what is true there.
  }
  last = null;
  return 'buy';
}

/** Null while it is not known. Ask only for a player on the Free plan. */
export function useLegendStanding(): LegendStanding | null {
  const [standing, setStanding] = useState<LegendStanding | null>(null);
  useEffect(() => {
    const token = getAccessToken();
    if (last?.token !== token) last = { token, read: readStanding() };
    let left = false;
    void last?.read.then((read) => {
      if (!left) setStanding(read);
    });
    return () => {
      left = true;
    };
  }, []);
  return standing;
}
