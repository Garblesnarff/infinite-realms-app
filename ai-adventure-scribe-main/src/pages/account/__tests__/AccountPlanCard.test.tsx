import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { AccountPlanCard } from '../AccountPlanCard';

const renderCard = (isPro: boolean, isTester = false): ReturnType<typeof render> =>
  render(
    <AccountPlanCard
      isPro={isPro}
      isTester={isTester}
      subscription={null}
      loading={false}
      upgradePriceLabel="$9.99/month"
      onUpgrade={vi.fn()}
      onManageSubscription={vi.fn()}
    />,
  );

describe('AccountPlanCard (#2415)', () => {
  it('labels the messages card on Free as the Legend upgrade, not a current promise', () => {
    renderCard(false);

    expect(screen.getByText('Free Tier')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Legend adds' })).toBeInTheDocument();
    expect(screen.getByText('Up to 40 story turns a day')).toBeInTheDocument();
    expect(screen.queryByText(/Unlimited/)).not.toBeInTheDocument();
  });

  it('shows no upgrade benefits to a Legend subscriber', () => {
    renderCard(true);

    expect(screen.getByText('Legend Tier')).toBeInTheDocument();
    expect(screen.queryByText(/Unlimited/)).not.toBeInTheDocument();
    expect(screen.queryByText('Legend adds')).not.toBeInTheDocument();
  });

  it('labels a tester account Tester and offers neither Upgrade nor Manage Subscription (#2474)', () => {
    // AccountPage passes isPro = planHasPaidFeatures('tester') = true, isTester = true.
    renderCard(true, true);

    expect(screen.getByText('Tester')).toBeInTheDocument();
    expect(screen.queryByText('Legend Tier')).not.toBeInTheDocument();
    expect(screen.queryByText('Free Tier')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Upgrade/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Manage Subscription/ })).not.toBeInTheDocument();
  });

  it('keeps Legend when past_due and shows one plain sentence with Update your card (#2312)', () => {
    const onManageSubscription = vi.fn();
    render(
      <AccountPlanCard
        isPro
        subscription={{
          plan: 'pro',
          status: 'past_due',
          subscriptionId: 'sub_past_due',
          stripeCustomerId: 'cus_123',
        }}
        loading={false}
        upgradePriceLabel="$15/month"
        onUpgrade={vi.fn()}
        onManageSubscription={onManageSubscription}
      />,
    );

    expect(screen.getByText('Legend Tier')).toBeInTheDocument();
    expect(screen.getByText('Payment past due')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Your last payment failed; update your card to keep Legend.',
    );
    expect(screen.getByRole('button', { name: 'Update your card' })).toBeEnabled();
  });

  it('shows the Free state with Update your card when past_due grace has expired (day 22, #2312)', () => {
    render(
      <AccountPlanCard
        isPro={false}
        subscription={{
          plan: 'free',
          status: 'past_due',
          subscriptionId: 'sub_past_due_old',
          stripeCustomerId: 'cus_123',
        }}
        loading={false}
        upgradePriceLabel="$15/month"
        onUpgrade={vi.fn()}
        onManageSubscription={vi.fn()}
      />,
    );

    expect(screen.getByText('Free Tier')).toBeInTheDocument();
    expect(screen.getByText('Legend is not active now.')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Your last payment did not go through. Update your card. Legend comes back when the payment goes through.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Update your card' })).toBeEnabled();
  });
});
