/**
 * #2312: what the account page offers after a failed card, during the return from Stripe, and
 * after a cancel. The real page and the real billing hook; only the replies of the API are canned.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LEGEND_RETURN_POLL_WAITS_MS } from '@/hooks/use-account-billing';
import AccountPage from '@/pages/AccountPage';

const auth = vi.hoisted(() => ({
  user: { email: 'player@example.test' },
  userPlan: 'free' as string,
  userPlanError: false,
  refreshUserPlan: vi.fn(),
}));
const api = vi.hoisted(() => ({
  subscription: {} as Record<string, unknown>,
  checkout: { status: 200, body: {} as Record<string, unknown> },
  calls: [] as string[],
}));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/components/feedback/SendFeedbackButton', () => ({ SendFeedbackButton: () => null }));
vi.mock('@/services/auth/TokenService', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getAccessToken: () => 'token',
}));
vi.mock('@/infrastructure/api/rest-client', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  fetchWithAuth: async (path: string) => {
    api.calls.push(path);
    if (path === '/v1/billing/subscription') return Response.json(api.subscription);
    if (path === '/v1/billing/create-checkout-session') {
      return Response.json(api.checkout.body, { status: api.checkout.status });
    }
    if (path === '/v1/billing/portal-session') return Response.json({ url: '' });
    return Response.json({ plan: auth.userPlan, quotas: {} });
  },
}));

const open = (url = '/app/account'): ReturnType<typeof render> =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <AccountPage />
    </MemoryRouter>,
  );
const button = (name: RegExp): HTMLElement | null => screen.queryByRole('button', { name });
const free = { plan: 'free', stripeCustomerId: 'cus_1', subscriptionId: null, status: 'none' };

describe('AccountPage billing (#2312)', () => {
  it('says beside the pay button what the Terms say about the first charge (#2393)', async () => {
    open();
    const terms = await screen.findByRole('link', { name: 'Terms of Service' });
    expect(terms).toHaveAttribute('href', '/terms');
    expect(terms.parentElement).toHaveTextContent(
      'Cancel any time. If you cancel in the first 7 days and email us, we refund your first charge in full. Terms of Service',
    );
    expect(screen.queryByText(/Legend (has )?ended/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Your bills' })).toBeNull();
  });

  it('after the end: the date, what he keeps, his bills, and no refund of a first charge (#2393)', async () => {
    api.subscription = { ...free, status: 'canceled', endedAt: '2027-01-25T18:00:00.000Z' };
    open();
    expect(
      await screen.findByText(
        'Your Legend ended on January 25, 2027. Your heroes and stories are kept. You can go on with each story that you have started.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('Cancel any time.')).toBeInTheDocument();
    expect(screen.queryByText(/refund/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Your bills' }));
    await waitFor(() => expect(api.calls).toContain('/v1/billing/portal-session'));
  });

  it('after the end, when Stripe does not say the day (#2393)', async () => {
    api.subscription = { ...free, status: 'refunded', endedAt: null };
    open();
    expect(await screen.findByText(/^Your Legend has ended\. Your heroes/)).toBeInTheDocument();
  });

  it.each(['past_due', 'unpaid'])(
    'sells nothing to a Legend whose renewal is %s (#2393)',
    async (status) => {
      api.subscription = { ...free, subscriptionId: 'sub_1', status };
      open();
      expect(await screen.findByRole('button', { name: /Update your card/ })).toBeInTheDocument();
      expect(button(/Upgrade/)).toBeNull();
      expect(screen.queryByText('Legend adds')).toBeNull();
    },
  );

  beforeEach(() => {
    auth.userPlan = 'free';
    auth.refreshUserPlan = vi.fn();
    api.subscription = free;
    api.checkout = { status: 200, body: {} };
    api.calls.length = 0;
  });

  it('offers the portal, not a second purchase, when the card failed', async () => {
    api.subscription = { ...free, subscriptionId: 'sub_1', status: 'past_due' };
    open();

    fireEvent.click(await screen.findByRole('button', { name: 'Update your card' }));

    await waitFor(() => expect(api.calls).toContain('/v1/billing/portal-session'));
    expect(screen.getByText(/Your last payment did not go through/)).toBeInTheDocument();
    expect(button(/Upgrade/)).toBeNull();
  });

  it('offers the upgrade again after a subscription that is over', async () => {
    api.subscription = { ...free, subscriptionId: 'sub_1', status: 'canceled' };
    open();
    await screen.findByText('Canceled');

    expect(button(/Upgrade to Legend/)).toBeInTheDocument();
    expect(button(/Update your card|Manage/)).toBeNull();
  });

  it('offers no upgrade while the return from Stripe is waited for, and none after (#2393)', async () => {
    vi.useFakeTimers();
    try {
      open('/app/account?success=true');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(LEGEND_RETURN_POLL_WAITS_MS[0]);
      });
      expect(screen.getByText(/Legend starts in a minute/)).toBeInTheDocument();
      expect(screen.queryByText(/not active/)).toBeNull();
      expect(button(/Upgrade/)).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(
          LEGEND_RETURN_POLL_WAITS_MS.reduce((sum, wait) => sum + wait, 0),
        );
      });
      expect(screen.queryByText(/Legend starts in a minute/)).not.toBeInTheDocument();
      const note = screen.getByRole('status');
      expect(note).toHaveTextContent('Thank you for your payment. Legend has not started yet.');
      expect(note).toHaveTextContent(
        'You do not need to pay again. Press the button, and we ask Stripe for your payment. If it takes long, contact us.',
      );
      expect(button(/Upgrade/)).toBeNull();
      expect(screen.queryByText(/\$|Legend adds|not active/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  describe('"Check my payment", when the message of Stripe never comes (#2393)', () => {
    const press = async (status: number, body: Record<string, unknown>): Promise<void> => {
      vi.useFakeTimers();
      open('/app/account?success=true');
      await act(() => vi.advanceTimersByTimeAsync(130_000));
      vi.useRealTimers();
      auth.refreshUserPlan.mockClear();
      api.checkout = { status, body };
      fireEvent.click(screen.getByRole('button', { name: 'Check my payment' }));
      await waitFor(() => expect(button(/Asking Stripe/)).toBeNull());
    };

    it('reads the plan again when the server found the payment', async () => {
      await press(409, { error: 'x', code: 'ALREADY_LEGEND' });
      expect(auth.refreshUserPlan).toHaveBeenCalledTimes(1);
    });

    it('says nothing of an ended plan, a refund or a price to one who came back and paid again', async () => {
      api.subscription = { ...free, status: 'canceled', endedAt: '2027-01-25T18:00:00.000Z' };
      await press(500, { error: 'Failed to create checkout session' });
      expect(screen.getByRole('status')).toHaveTextContent('Legend has not started yet.');
      expect(screen.queryByText(/ended|refund|You play for free|\$/)).toBeNull();
      expect(button(/Your bills|Upgrade/)).toBeNull();
    });

    it('says that the payment is on its way', async () => {
      await press(409, { error: 'x', code: 'PAYMENT_PROCESSING' });
      expect(screen.getByRole('status')).toHaveTextContent('Your payment is still on its way.');
      expect(button(/Upgrade/)).toBeNull();
    });

    it('says when Stripe could not be asked, and can be pressed again', async () => {
      await press(500, { error: 'Failed to create checkout session' });
      expect(screen.getByRole('status')).toHaveTextContent('We could not ask Stripe now.');
      expect(button(/Check my payment/)).toBeEnabled();
      expect(button(/Upgrade/)).toBeNull();
    });

    it('opens no page to pay when Stripe has no payment, and says so', async () => {
      const before = window.location.href;
      await press(200, { id: 'cs_1', url: '#stripe' });
      expect(window.location.href).toBe(before);
      expect(
        screen.getByText(/We asked Stripe, and it has no payment from you/),
      ).toBeInTheDocument();
      expect(button(/Upgrade to Legend/)).toBeInTheDocument();
    });
  });

  it('reads the plan and the subscription again when the server refuses a second Checkout', async () => {
    open();
    await waitFor(() => expect(api.calls).toContain('/v1/billing/subscription'));
    api.checkout = { status: 409, body: { error: 'x', code: 'PAYMENT_PAST_DUE' } };
    api.subscription = { ...free, subscriptionId: 'sub_1', status: 'past_due' };

    fireEvent.click(screen.getByRole('button', { name: /Upgrade to Legend/ }));

    expect(await screen.findByRole('button', { name: 'Update your card' })).toBeInTheDocument();
    expect(auth.refreshUserPlan).toHaveBeenCalled();
  });

  it('says until when Legend stays after a cancel', async () => {
    auth.userPlan = 'pro';
    api.subscription = {
      plan: 'pro',
      stripeCustomerId: 'cus_1',
      subscriptionId: 'sub_1',
      status: 'active',
      cancelAt: '2027-01-25T12:00:00.000Z',
    };
    open();

    expect(await screen.findByText(/Your subscription is canceled/)).toHaveTextContent(
      /You keep Legend until .*2027/,
    );
    expect(button(/Manage Subscription/)).toBeInTheDocument();
  });
});
