import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import type { QuotaStatus } from '@/hooks/use-account-billing';

import AccountPage from '@/pages/AccountPage';

// The page renders the real AccountUsageCard. The hook is the only stand-in,
// so each case can pin quotaLoad without a network call. The quota object
// matches the mapped GET /v1/llm/quota shape in use-account-billing.test.tsx.
const billing = vi.hoisted(() => ({
  quotaLoad: 'loading' as 'loading' | 'ready' | 'unavailable',
  quota: null as QuotaStatus | null,
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { email: 'tester@example.test' },
    userPlan: 'free',
    userPlanError: false,
    refreshUserPlan: vi.fn(),
  }),
}));

vi.mock('@/hooks/use-account-billing', () => ({
  ACCOUNT_UPGRADE_PRICE: { label: '$15/month' },
  useAccountBilling: () => ({
    subscription: null,
    quota: billing.quota,
    quotaLoad: billing.quotaLoad,
    loading: false,
    handleUpgrade: vi.fn(),
    handleManageSubscription: vi.fn(),
    legendReturnUnresolved: false,
  }),
}));

vi.mock('@/components/feedback/SendFeedbackButton', () => ({
  SendFeedbackButton: () => null,
}));

const readyQuota = (): QuotaStatus => ({
  plan: 'free',
  type: 'llm',
  used: 3,
  limit: 15,
  remaining: 12,
  resetAt: '2026-09-28T00:00:00.000Z',
  quotas: {
    llm: { used: 3, limit: 15, remaining: 12 },
    image: { used: 0, limit: 1, remaining: 1 },
    voice: { used: 0, limit: 0, remaining: 0 },
  },
});

describe('AccountPage usage (#1974)', () => {
  it('shows a loading line while the quota request is in flight', () => {
    billing.quotaLoad = 'loading';
    billing.quota = null;

    render(<AccountPage />, { wrapper: MemoryRouter });

    expect(screen.getByTestId('account-usage')).toHaveTextContent('Loading usage…');
    expect(screen.queryByText("Today's Usage")).not.toBeInTheDocument();
  });

  it('shows the real usage numbers when the quota loaded', () => {
    billing.quotaLoad = 'ready';
    billing.quota = readyQuota();

    render(<AccountPage />, { wrapper: MemoryRouter });

    expect(screen.getByText("Today's Usage")).toBeInTheDocument();
    expect(screen.getByText('3 / 15 — 12 remaining')).toBeInTheDocument();
    expect(screen.getByText('0 / 1 — 1 remaining')).toBeInTheDocument();
    expect(screen.queryByTestId('account-usage')).not.toBeInTheDocument();
  });

  it('says usage is unavailable when the quota did not load', () => {
    billing.quotaLoad = 'unavailable';
    billing.quota = null;

    render(<AccountPage />, { wrapper: MemoryRouter });

    expect(screen.getByTestId('account-usage')).toHaveTextContent(
      'Usage is unavailable right now.',
    );
    expect(screen.getByText(/usage, and account details/i)).toBeInTheDocument();
    expect(screen.queryByText("Today's Usage")).not.toBeInTheDocument();
  });
});
