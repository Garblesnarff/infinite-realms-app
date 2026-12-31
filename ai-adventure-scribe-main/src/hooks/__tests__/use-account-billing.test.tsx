/* eslint-disable @typescript-eslint/no-explicit-any */
import { render, renderHook, act, screen, waitFor } from '@testing-library/react';
import { useCallback, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { planHasPaidFeatures } from '../../../shared/plan-features';
import {
  LEGEND_RETURN_POLL_WAITS_MS,
  LEGEND_RETURN_WAITING_TOAST,
  LEGEND_RETURN_WELCOME_TOAST,
} from '../legend-return-poll';
import { useAccountBilling, ACCOUNT_UPGRADE_PRICE } from '../use-account-billing';

import { AccountPlanCard } from '@/pages/account/AccountPlanCard';
import { analytics } from '@/services/analytics';

// Mock react-router-dom
vi.mock('react-router-dom', () => ({
  useSearchParams: vi.fn(),
}));

// Mock sonner
vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

// Mock analytics
vi.mock('@/services/analytics', () => ({
  analytics: {
    track: vi.fn(),
  },
}));

const [FIRST_WAIT, ...LATER_WAITS] = LEGEND_RETURN_POLL_WAITS_MS;
const REST_OF_POLL = LATER_WAITS.reduce((sum, wait) => sum + wait, 0);

describe('useAccountBilling', () => {
  const refreshUserPlan = vi.fn();
  const mockSearchParams = new URLSearchParams();
  const originalLocation = window.location;

  beforeEach(() => {
    vi.clearAllMocks();
    (useSearchParams as any).mockReturnValue([mockSearchParams]);

    // Mock localStorage
    const store: any = {};
    const localStorageMock = {
      getItem: vi.fn((key) => store[key] || null),
      setItem: vi.fn((key, value) => {
        store[key] = value.toString();
      }),
      clear: vi.fn(() => {
        for (const key in store) delete store[key];
      }),
    };
    Object.defineProperty(window, 'localStorage', {
      value: localStorageMock,
      writable: true,
      configurable: true,
    });

    // Mock window.location
    delete (window as any).location;
    window.location = { ...originalLocation, href: '' } as any;

    // Mock fetch
    global.fetch = vi.fn() as any;
  });

  afterEach(() => {
    window.location = originalLocation as any;
    mockSearchParams.delete('success');
    mockSearchParams.delete('canceled');
  });

  it('should handle success redirect param', () => {
    mockSearchParams.set('success', 'true');
    const { unmount } = renderHook(() => useAccountBilling('free', refreshUserPlan));

    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith(LEGEND_RETURN_WAITING_TOAST);
    expect(toast.success).not.toHaveBeenCalledWith(LEGEND_RETURN_WELCOME_TOAST);
    expect(analytics.track).toHaveBeenCalledWith('checkout_completed', {
      source: 'stripe_redirect',
    });
    expect(refreshUserPlan).toHaveBeenCalled();
    unmount();
  });

  it('shows Legend after a late plan refresh without signing out', async () => {
    vi.useFakeTimers();
    mockSearchParams.set('success', 'true');
    let refreshCalls = 0;

    function LegendReturnHarness(): JSX.Element {
      const [plan, setPlan] = useState<'free' | 'pro'>('free');
      const refreshUserPlan = useCallback(() => {
        refreshCalls += 1;
        if (refreshCalls >= 2) setPlan('pro');
      }, []);
      const billing = useAccountBilling(plan, refreshUserPlan);
      return (
        <AccountPlanCard
          isPro={planHasPaidFeatures(plan)}
          subscription={billing.subscription}
          loading={billing.loading}
          upgradePriceLabel={ACCOUNT_UPGRADE_PRICE.label}
          onUpgrade={() => {}}
          onManageSubscription={() => {}}
        />
      );
    }

    try {
      const view = render(<LegendReturnHarness />);
      expect(screen.getByText('Free Tier')).toBeInTheDocument();
      expect(refreshCalls).toBe(1);
      expect(window.location.href).toBe('');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(FIRST_WAIT);
      });

      expect(screen.getByText('Legend Tier')).toBeInTheDocument();
      expect(refreshCalls).toBe(2);
      expect(window.location.href).toBe('');
      expect(toast.success).toHaveBeenCalledTimes(2);
      expect(toast.success).toHaveBeenNthCalledWith(1, LEGEND_RETURN_WAITING_TOAST);
      expect(toast.success).toHaveBeenNthCalledWith(2, LEGEND_RETURN_WELCOME_TOAST);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(REST_OF_POLL);
      });
      expect(refreshCalls).toBe(2);
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says Welcome to Legend when the return already has a paid plan', () => {
    mockSearchParams.set('success', 'true');
    const { unmount } = renderHook(() => useAccountBilling('pro', refreshUserPlan));

    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith(LEGEND_RETURN_WELCOME_TOAST);
    expect(toast.success).not.toHaveBeenCalledWith(LEGEND_RETURN_WAITING_TOAST);
    unmount();
  });

  it('shows one line when the poll ends and the plan is still unpaid', async () => {
    vi.useFakeTimers();
    mockSearchParams.set('success', 'true');

    function UnpaidReturnHarness(): JSX.Element {
      const billing = useAccountBilling('free', refreshUserPlan);
      return (
        <AccountPlanCard
          isPro={false}
          subscription={billing.subscription}
          loading={billing.loading}
          paymentNotSeen={billing.legendReturnUnresolved}
          upgradePriceLabel={ACCOUNT_UPGRADE_PRICE.label}
          onUpgrade={() => {}}
          onManageSubscription={() => {}}
        />
      );
    }

    try {
      const view = render(<UnpaidReturnHarness />);
      expect(screen.getByText('Free Tier')).toBeInTheDocument();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(toast.success).toHaveBeenCalledTimes(1);
      expect(toast.success).toHaveBeenCalledWith(LEGEND_RETURN_WAITING_TOAST);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(FIRST_WAIT);
      });
      expect(screen.queryByRole('status')).not.toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(REST_OF_POLL);
      });

      const note = screen.getByRole('status');
      expect(note).toHaveTextContent('Thank you for your payment. Legend has not started yet.');
      expect(note).toHaveTextContent(
        'You do not need to pay again. Press the button, and we ask Stripe for your payment. If it takes long, contact us.',
      );
      expect(screen.getByRole('link', { name: 'contact us' })).toHaveAttribute('href', '/contact');
      expect(screen.getByText('Free Tier')).toBeInTheDocument();
      expect(toast.success).not.toHaveBeenCalledWith(LEGEND_RETURN_WELCOME_TOAST);
      expect(refreshUserPlan).toHaveBeenCalledTimes(1 + LEGEND_RETURN_POLL_WAITS_MS.length);
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('should handle canceled redirect param', () => {
    mockSearchParams.set('canceled', 'true');
    const { result } = renderHook(() => useAccountBilling('free', refreshUserPlan));

    // The page says it, beside the way back (#2393).
    expect(result.current.checkoutCanceled).toBe(true);
    expect(analytics.track).toHaveBeenCalledWith('checkout_canceled', {
      source: 'stripe_redirect',
    });
  });

  it('should fetch subscription and quota on mount', async () => {
    window.localStorage.setItem('workos_access_token', 'test-token');

    const mockSubscription = { plan: 'legend', status: 'active' };
    // Fixture copies the real GET /v1/llm/quota producer shape
    // (AIUsageService.getQuotaStatus for llm + getAllQuotaStatuses.quotas):
    // { plan, limits: { daily, monthly }, usage, remaining, resetAt, quotas }
    // where quotas.voice is in characters with its own monthly resetAt (#58)
    // and llm/image are counts (#2510).
    const mockQuota = {
      plan: 'pro',
      limits: {
        daily: { llm: 40, llm_system: 1000, image: 2 },
        monthly: { voice: 540 },
      },
      usage: 5,
      remaining: 35,
      resetAt: '2026-09-29T00:00:00.000Z',
      quotas: {
        llm: { limit: 40, usage: 5, remaining: 35 },
        image: { limit: 2, usage: 1, remaining: 1 },
        voice: {
          limit: 54000,
          usage: 0,
          remaining: 54000,
          resetAt: '2026-10-01T00:00:00.000Z',
        },
      },
    };

    (global.fetch as any).mockImplementation((url: string) => {
      if (url.endsWith('/v1/billing/subscription')) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve(mockSubscription),
        });
      }
      if (url.endsWith('/v1/llm/quota')) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve(mockQuota),
        });
      }
      return Promise.reject(new Error('Unknown URL'));
    });

    const { result } = renderHook(() => useAccountBilling('free', refreshUserPlan));

    await waitFor(() => {
      expect(result.current.quotaLoad).toBe('ready');
      expect(result.current.subscription).toEqual(mockSubscription);
      expect(result.current.quota).toEqual({
        plan: 'pro',
        type: 'llm',
        used: 5,
        limit: 40,
        remaining: 35,
        resetAt: '2026-09-29T00:00:00.000Z',
        quotas: {
          llm: { used: 5, limit: 40, remaining: 35 },
          image: { used: 1, limit: 2, remaining: 1 },
          voice: {
            used: 0,
            limit: 54000,
            remaining: 54000,
            resetAt: '2026-10-01T00:00:00.000Z',
          },
        },
      });
    });
  });

  it('marks usage unavailable when there is no sign-in token', async () => {
    const { result } = renderHook(() => useAccountBilling('free', refreshUserPlan));

    await waitFor(() => {
      expect(result.current.quotaLoad).toBe('unavailable');
    });
    expect(result.current.quota).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('marks usage unavailable when the quota request fails', async () => {
    window.localStorage.setItem('workos_access_token', 'test-token');
    (global.fetch as any).mockImplementation((url: string) => {
      if (url.endsWith('/v1/billing/subscription')) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ plan: 'free' }) });
      }
      if (url.endsWith('/v1/llm/quota')) {
        return Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) });
      }
      return Promise.reject(new Error('Unknown URL'));
    });

    const { result } = renderHook(() => useAccountBilling('free', refreshUserPlan));

    await waitFor(() => {
      expect(result.current.quotaLoad).toBe('unavailable');
    });
    expect(result.current.quota).toBeNull();
  });

  it('should re-fetch subscription when userPlan changes', async () => {
    window.localStorage.setItem('workos_access_token', 'test-token');

    (global.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({}),
    });

    const { rerender } = renderHook(
      ({ userPlan }) => useAccountBilling(userPlan, refreshUserPlan),
      {
        initialProps: { userPlan: 'free' as any },
      },
    );

    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/v1/billing/subscription'),
      expect.any(Object),
    );
    vi.clearAllMocks();

    rerender({ userPlan: 'legend' as any });
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/v1/billing/subscription'),
      expect.any(Object),
    );
  });

  it("shows no numbers of the old plan while the new plan's numbers load (#2393)", async () => {
    window.localStorage.setItem('workos_access_token', 'test-token');
    const answers: Array<(plan: string) => void> = [];
    (global.fetch as any).mockImplementation((url: string) =>
      url.endsWith('/v1/llm/quota')
        ? new Promise((resolve) => {
            answers.push((plan) =>
              resolve({ ok: true, json: () => Promise.resolve({ plan, usage: 1, remaining: 14 }) }),
            );
          })
        : Promise.resolve({ ok: true, json: () => Promise.resolve({ status: 'none' }) }),
    );
    const { result, rerender } = renderHook(
      ({ userPlan }) => useAccountBilling(userPlan, refreshUserPlan),
      { initialProps: { userPlan: 'free' as any } },
    );
    await act(async () => answers[0]('free'));
    await waitFor(() => expect(result.current.quota?.plan).toBe('free'));

    rerender({ userPlan: 'pro' as any });
    await waitFor(() => expect(answers).toHaveLength(2));
    expect(result.current).toMatchObject({ quota: null, subscription: null, quotaLoad: 'loading' });

    await act(async () => answers[1]('pro'));
    await waitFor(() => expect(result.current.quota?.plan).toBe('pro'));
    expect(result.current.quotaLoad).toBe('ready');
  });

  it('should handle handleUpgrade successfully', async () => {
    window.localStorage.setItem('workos_access_token', 'test-token');
    const checkoutUrl = 'https://stripe.com/checkout';

    (global.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ url: checkoutUrl }),
    });

    const { result } = renderHook(() => useAccountBilling('free', refreshUserPlan));

    await act(async () => {
      await result.current.handleUpgrade();
    });

    expect(analytics.track).toHaveBeenCalledWith('upgrade_clicked', expect.any(Object));
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/v1/billing/create-checkout-session'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ priceId: ACCOUNT_UPGRADE_PRICE.priceId }),
      }),
    );
    expect(window.location.href).toBe(checkoutUrl);
  });

  it('should handle handleUpgrade failure (no token)', async () => {
    const { result } = renderHook(() => useAccountBilling('free', refreshUserPlan));

    await act(async () => {
      await result.current.handleUpgrade();
    });

    expect(toast.error).toHaveBeenCalledWith('Please sign in to upgrade');
  });

  it('should handle handleManageSubscription successfully', async () => {
    window.localStorage.setItem('workos_access_token', 'test-token');
    const portalUrl = 'https://stripe.com/portal';

    (global.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ url: portalUrl }),
    });

    const { result } = renderHook(() => useAccountBilling('free', refreshUserPlan));

    await act(async () => {
      await result.current.handleManageSubscription();
    });

    expect(analytics.track).toHaveBeenCalledWith('manage_subscription_clicked');
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/v1/billing/portal-session'),
      expect.objectContaining({
        method: 'POST',
      }),
    );
    expect(window.location.href).toBe(portalUrl);
  });

  it('should handle handleManageSubscription failure (no token)', async () => {
    const { result } = renderHook(() => useAccountBilling('free', refreshUserPlan));

    await act(async () => {
      await result.current.handleManageSubscription();
    });

    expect(toast.error).toHaveBeenCalledWith('Please sign in');
  });

  it('should handle API errors in handleUpgrade', async () => {
    window.localStorage.setItem('workos_access_token', 'test-token');

    (global.fetch as any).mockResolvedValue({
      ok: false,
      json: () => Promise.resolve({ error: 'Stripe error' }),
    });

    const { result } = renderHook(() => useAccountBilling('free', refreshUserPlan));

    await act(async () => {
      await result.current.handleUpgrade();
    });

    expect(toast.error).toHaveBeenCalledWith('Stripe error');
    expect(analytics.track).toHaveBeenCalledWith('checkout_error', { error: 'Stripe error' });
  });

  it('should handle API errors without error message in handleUpgrade', async () => {
    window.localStorage.setItem('workos_access_token', 'test-token');

    (global.fetch as any).mockResolvedValue({
      ok: false,
      json: () => Promise.resolve({}),
    });

    const { result } = renderHook(() => useAccountBilling('free', refreshUserPlan));

    await act(async () => {
      await result.current.handleUpgrade();
    });

    expect(toast.error).toHaveBeenCalledWith('Failed to create checkout session');
    expect(analytics.track).toHaveBeenCalledWith('checkout_error', { error: 'unknown' });
  });

  it('should handle unexpected errors in handleUpgrade', async () => {
    window.localStorage.setItem('workos_access_token', 'test-token');

    (global.fetch as any).mockRejectedValue(new Error('Network error'));

    const { result } = renderHook(() => useAccountBilling('free', refreshUserPlan));

    await act(async () => {
      await result.current.handleUpgrade();
    });

    expect(toast.error).toHaveBeenCalledWith('Network error');
  });

  it('should handle non-Error objects thrown in handleUpgrade', async () => {
    window.localStorage.setItem('workos_access_token', 'test-token');

    (global.fetch as any).mockRejectedValue('String error');

    const { result } = renderHook(() => useAccountBilling('free', refreshUserPlan));

    await act(async () => {
      await result.current.handleUpgrade();
    });

    expect(toast.error).toHaveBeenCalledWith('Failed to start upgrade');
  });

  it('should handle API errors in handleManageSubscription', async () => {
    window.localStorage.setItem('workos_access_token', 'test-token');

    (global.fetch as any).mockResolvedValue({
      ok: false,
      json: () => Promise.resolve({ error: 'Portal error' }),
    });

    const { result } = renderHook(() => useAccountBilling('free', refreshUserPlan));

    await act(async () => {
      await result.current.handleManageSubscription();
    });

    expect(toast.error).toHaveBeenCalledWith('Portal error');
  });

  it('should handle API errors without error message in handleManageSubscription', async () => {
    window.localStorage.setItem('workos_access_token', 'test-token');

    (global.fetch as any).mockResolvedValue({
      ok: false,
      json: () => Promise.resolve({}),
    });

    const { result } = renderHook(() => useAccountBilling('free', refreshUserPlan));

    await act(async () => {
      await result.current.handleManageSubscription();
    });

    expect(toast.error).toHaveBeenCalledWith('Failed to open billing portal');
  });

  it('should handle unexpected errors in handleManageSubscription', async () => {
    window.localStorage.setItem('workos_access_token', 'test-token');

    (global.fetch as any).mockRejectedValue(new Error('Network error'));

    const { result } = renderHook(() => useAccountBilling('free', refreshUserPlan));

    await act(async () => {
      await result.current.handleManageSubscription();
    });

    expect(toast.error).toHaveBeenCalledWith('Network error');
  });

  it('should handle non-Error objects thrown in handleManageSubscription', async () => {
    window.localStorage.setItem('workos_access_token', 'test-token');

    (global.fetch as any).mockRejectedValue('String error');

    const { result } = renderHook(() => useAccountBilling('free', refreshUserPlan));

    await act(async () => {
      await result.current.handleManageSubscription();
    });

    expect(toast.error).toHaveBeenCalledWith('Failed to open billing portal');
  });
});
