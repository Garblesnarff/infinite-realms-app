import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';

import { useLegendReturnNotice } from './legend-return-poll';
import { readQuota } from './read-quota';
import { planHasPaidFeatures } from '../../shared/plan-features';

import type { UserPlan } from '@/contexts/AuthContext';

import { fetchWithAuth } from '@/infrastructure/api/rest-client';
import logger from '@/lib/logger';
import { analytics } from '@/services/analytics';
import { getAccessToken } from '@/services/auth/TokenService';

export { LEGEND_RETURN_POLL_WAITS_MS } from './legend-return-poll';

export interface SubscriptionStatus {
  plan: string;
  stripeCustomerId: string | null;
  subscriptionId: string | null;
  status: string;
  /** The day a canceled subscription ends; null or absent when it renews. */
  cancelAt?: string | null;
  /** The day his last subscription ended; null or absent while he has one, or when it is not known. */
  endedAt?: string | null;
}

export interface QuotaEntry {
  used: number;
  limit: number;
  remaining: number;
  /** This quota's own reset time (voice resets monthly, the rest daily). */
  resetAt?: string;
}

export interface QuotaStatus {
  plan: UserPlan;
  type: string;
  used: number;
  limit: number;
  remaining: number;
  resetAt: string;
  /** Every displayable quota from the server quota config (#2510).
   * `voice` is in characters; `llm` and `image` are counts. */
  quotas: {
    llm: QuotaEntry;
    image: QuotaEntry;
    voice: QuotaEntry;
  };
}

const LEGEND_PRICE = '$15';

/** The one place of the price in the client. It is the price of `priceId` in Stripe. */
export const ACCOUNT_UPGRADE_PRICE = {
  amount: LEGEND_PRICE,
  label: `${LEGEND_PRICE}/month`,
  /** For a sentence. */
  words: `${LEGEND_PRICE} a month`,
  priceId: 'price_1SjvhgAKOXZDug1mTxPZdKnK',
} as const;

const CHECKOUT_STARTED_KEY = 'ir-checkout-started';
const CHECKOUT_COUNTED_KEY = 'ir-checkout-counted';

/**
 * True the first time that a paid checkout comes back to this browser. The address keeps
 * `?success=true`, so a reload, the back button and a second tab come here again.
 */
function isUncountedCheckout(): boolean {
  try {
    const checkout = localStorage.getItem(CHECKOUT_STARTED_KEY) ?? 'unknown';
    if (localStorage.getItem(CHECKOUT_COUNTED_KEY) === checkout) return false;
    localStorage.setItem(CHECKOUT_COUNTED_KEY, checkout);
  } catch {
    // No storage: count it.
  }
  return true;
}

/**
 * What Stripe said when a player who has paid pressed "Check my payment" (#2393). `none`: Stripe
 * has no payment of him. `processing`: it is on its way. `failed`: Stripe could not be asked.
 */
export type PaymentCheck = 'none' | 'processing' | 'failed';

export type QuotaLoad = 'loading' | 'ready' | 'unavailable';

export interface UseAccountBillingReturn {
  subscription: SubscriptionStatus | null;
  quota: QuotaStatus | null;
  /** Whether the usage numbers loaded. The account page always shows a usage block. */
  quotaLoad: QuotaLoad;
  loading: boolean;
  handleUpgrade: () => Promise<void>;
  handleManageSubscription: () => Promise<void>;
  /** True after the Stripe-return poll ends and the plan is still unpaid. */
  legendReturnUnresolved: boolean;
  /** True while that poll still runs. The page offers no second purchase then (#2312). */
  legendReturnWaiting: boolean;
  /** Back from the payment, and Legend is there: the page offers the way on (#2344). */
  legendReturnDone: boolean;
  /** Back from Checkout without paying: the page says so, with the way back (#2393). */
  checkoutCanceled: boolean;
  /** Asks the server for a payment whose message did not come. It never opens a page to pay. */
  handleCheckPayment: () => Promise<void>;
  /** Null: not asked yet, or Legend is there. */
  paymentCheck: PaymentCheck | null;
}

const askForCheckout = (): Promise<Response> =>
  fetchWithAuth('/v1/billing/create-checkout-session', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      priceId: ACCOUNT_UPGRADE_PRICE.priceId,
    }),
  });

/**
 * Handles Stripe checkout/portal actions and loads subscription + quota
 * status for the account page, including reacting to Stripe redirect
 * success/cancel query params.
 */
export function useAccountBilling(
  userPlan: UserPlan | null | undefined,
  refreshUserPlan: () => void,
): UseAccountBillingReturn {
  const [searchParams] = useSearchParams();
  const [loading, setLoading] = useState(false);
  const [subscription, setSubscription] = useState<SubscriptionStatus | null>(null);
  const [quota, setQuota] = useState<QuotaStatus | null>(null);
  const [quotaLoad, setQuotaLoad] = useState<QuotaLoad>('loading');
  const [billingReads, setBillingReads] = useState(0);
  const [paymentCheck, setPaymentCheck] = useState<PaymentCheck | null>(null);

  // Check for success/cancel params from Stripe redirect
  useEffect(() => {
    const success = searchParams.get('success');
    const canceled = searchParams.get('canceled');

    if (success === 'true') {
      if (isUncountedCheckout()) {
        analytics.track('checkout_completed', { source: 'stripe_redirect' });
      }
      refreshUserPlan();
    } else if (canceled === 'true') {
      analytics.track('checkout_canceled', { source: 'stripe_redirect' });
    }
  }, [searchParams, refreshUserPlan]);

  const returnedFromStripe = searchParams.get('success') === 'true';
  const legendReturnUnresolved = useLegendReturnNotice(
    returnedFromStripe,
    userPlan,
    refreshUserPlan,
  );
  const legendReturnWaiting =
    returnedFromStripe && !planHasPaidFeatures(userPlan) && !legendReturnUnresolved;

  const legendReturnDone = returnedFromStripe && planHasPaidFeatures(userPlan);
  const checkoutCanceled = searchParams.get('canceled') === 'true';

  // A renewed sign-in gives a new refresh function. It must not read the billing again.
  const refreshPlan = useRef(refreshUserPlan);
  refreshPlan.current = refreshUserPlan;

  const lastQuota = useRef<{ body: ReturnType<typeof readQuota>; billingReads: number } | null>(
    null,
  );

  /** The plan of the numbers on the page. */
  const shownPlan = useRef<string | null>(null);

  // Fetch subscription and quota status
  useEffect(() => {
    // The plan of a page load comes from the quota body that is read here already (#2344). Only
    // another plan, or a new read after a refusal, asks the server again.
    const quotaOfThisPlan = async (): ReturnType<typeof readQuota> => {
      const earlier = lastQuota.current;
      if (earlier?.billingReads === billingReads) {
        const body = await earlier.body.catch(() => null);
        if (body && (body.plan ?? 'free') === userPlan) return body;
      }
      return readQuota();
    };
    // Right after a payment the numbers of the old plan stood on the Legend card.
    let isCurrent = true;
    if (userPlan && shownPlan.current && shownPlan.current !== userPlan) {
      shownPlan.current = null;
      setQuota(null);
      setSubscription(null);
      setQuotaLoad('loading');
    }
    const fetchData = async (): Promise<void> => {
      try {
        if (!getAccessToken()) {
          setQuota(null);
          setQuotaLoad('unavailable');
          return;
        }
        // ⚡ Bolt: Parallelize subscription and quota fetching to reduce loading latency
        // on the account page. This executes both requests concurrently.
        const quotaBody = quotaOfThisPlan();
        lastQuota.current = { body: quotaBody, billingReads };
        const [subRes, data] = await Promise.all([
          fetchWithAuth('/v1/billing/subscription'),
          quotaBody,
        ]);
        const subscriptionBody = subRes.ok ? await subRes.json() : null;
        if (!isCurrent) return;

        if (subscriptionBody) setSubscription(subscriptionBody);

        // This page asks for the numbers when it opens; the plan in them can be a new one (#2393).
        if (data && userPlan && (data.plan ?? 'free') !== userPlan) refreshPlan.current();

        if (data) {
          // The quota endpoint returns { plan, limits: { daily: {...}, monthly: { voice } }, usage,
          // remaining, resetAt, quotas: { llm, image, voice } }; map it onto
          // the client QuotaStatus shape so the usage card shows numbers
          // instead of "/" (#2343 C6). All numbers come from the server
          // quota config; the client keeps no copy of them (#2510). The
          // limits fallback only covers an older server during deploy skew.
          const daily = data.limits?.daily ?? {};
          const entry = (
            serverEntry:
              | { limit?: number; usage?: number; remaining?: number; resetAt?: string }
              | undefined,
            limitFallback: number,
          ): QuotaEntry => ({
            used: serverEntry?.usage ?? 0,
            limit: serverEntry?.limit ?? limitFallback,
            remaining:
              serverEntry?.remaining ??
              Math.max(0, (serverEntry?.limit ?? limitFallback) - (serverEntry?.usage ?? 0)),
            ...(serverEntry?.resetAt ? { resetAt: serverEntry.resetAt } : {}),
          });
          const llmEntry = entry(data.quotas?.llm, daily.llm ?? -1);
          setQuotaLoad('ready');
          shownPlan.current = data.plan ?? 'free';
          setQuota({
            plan: data.plan ?? 'free',
            type: 'llm',
            used: data.usage ?? llmEntry.used,
            limit: data.limits?.daily?.llm ?? llmEntry.limit,
            remaining: data.remaining ?? llmEntry.remaining,
            resetAt: data.resetAt ?? '',
            quotas: {
              llm: llmEntry,
              image: entry(data.quotas?.image, daily.image ?? -1),
              // Voice is a monthly bucket in characters (#58); the server no
              // longer reports a daily voice limit, so the -1 fallback covers
              // an older server that reports no voice entry at all.
              voice: entry(data.quotas?.voice, -1),
            },
          });
        } else {
          setQuota(null);
          setQuotaLoad('unavailable');
        }
      } catch (error) {
        if (!isCurrent) return;
        setQuota(null);
        setQuotaLoad('unavailable');
        logger.error('Failed to fetch account billing data:', { error });
      }
    };

    fetchData();
    return () => {
      isCurrent = false;
    };
  }, [userPlan, billingReads]);

  const handleUpgrade = useCallback(async (): Promise<void> => {
    setLoading(true);
    analytics.track('upgrade_clicked', {
      price: ACCOUNT_UPGRADE_PRICE.label,
      priceId: ACCOUNT_UPGRADE_PRICE.priceId,
    });
    try {
      if (!getAccessToken()) {
        toast.error('Please sign in to upgrade');
        return;
      }
      const response = await askForCheckout();

      if (!response.ok) {
        const error = await response.json();
        analytics.track('checkout_error', { error: error.error || 'unknown' });
        // A 409 means the server knows a subscription this page does not show. Read both again.
        if (response.status === 409) {
          refreshUserPlan();
          setBillingReads((reads) => reads + 1);
        }
        throw new Error(error.error || 'Failed to create checkout session');
      }

      const { id, url } = await response.json();
      if (url) {
        analytics.track('checkout_redirected', { priceId: ACCOUNT_UPGRADE_PRICE.priceId });
        try {
          localStorage.setItem(CHECKOUT_STARTED_KEY, String(id));
        } catch {
          // No storage: the return is counted each time that the page loads.
        }
        window.location.href = url;
      }
    } catch (error) {
      logger.error('Upgrade error:', { error });
      toast.error(error instanceof Error ? error.message : 'Failed to start upgrade');
    } finally {
      setLoading(false);
    }
  }, [refreshUserPlan]);

  /**
   * The Checkout route asks Stripe first. When the player has a subscription there, it repairs his
   * plan and answers 409 (#2312). A page to pay in the answer means that Stripe has no payment.
   */
  const handleCheckPayment = useCallback(async (): Promise<void> => {
    setLoading(true);
    setPaymentCheck(null);
    try {
      const response = await askForCheckout();
      if (response.ok) {
        setPaymentCheck('none');
        return;
      }
      const { code } = await response.json();
      if (code === 'PAYMENT_PROCESSING') {
        setPaymentCheck('processing');
        return;
      }
      if (code !== 'ALREADY_LEGEND' && code !== 'PAYMENT_PAST_DUE') {
        throw new Error(`Checkout answered ${response.status}`);
      }
      refreshUserPlan();
      setBillingReads((reads) => reads + 1);
    } catch (error) {
      logger.error('Payment check failed:', { error });
      setPaymentCheck('failed');
    } finally {
      setLoading(false);
    }
  }, [refreshUserPlan]);

  const handleManageSubscription = useCallback(async (): Promise<void> => {
    setLoading(true);
    analytics.track('manage_subscription_clicked');
    try {
      if (!getAccessToken()) {
        toast.error('Please sign in');
        return;
      }
      const response = await fetchWithAuth('/v1/billing/portal-session', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to open billing portal');
      }

      const { url } = await response.json();
      if (url) {
        window.location.href = url;
      }
    } catch (error) {
      logger.error('Portal error:', { error });
      toast.error(error instanceof Error ? error.message : 'Failed to open billing portal');
    } finally {
      setLoading(false);
    }
  }, []);

  // ⚡ Bolt: Wrapped the hook's return value in useMemo to enforce referential stability,
  // preventing unnecessary downstream component re-renders when consumed high up in the hierarchy.
  return useMemo(
    () => ({
      subscription,
      quota,
      quotaLoad,
      loading,
      handleUpgrade,
      handleManageSubscription,
      legendReturnUnresolved,
      legendReturnWaiting,
      legendReturnDone,
      checkoutCanceled,
      handleCheckPayment,
      paymentCheck,
    }),
    [
      subscription,
      quota,
      quotaLoad,
      loading,
      handleUpgrade,
      handleManageSubscription,
      legendReturnUnresolved,
      legendReturnWaiting,
      legendReturnDone,
      checkoutCanceled,
      handleCheckPayment,
      paymentCheck,
    ],
  );
}
