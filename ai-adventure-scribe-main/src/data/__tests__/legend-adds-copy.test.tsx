/**
 * #1239, #2393: what Legend adds has one source for the price page and the account page. The numbers
 * are written out here, so a change of a number in the code stops at this test.
 */
import { cleanup, render, screen, within } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { quotaStatusBody } from '../../../shared/test-fixtures/story-turns-left-2321';
import { voiceCharsToMinutes } from '../../../shared/voice-request';

import { PricingSection } from '@/components/launch/PricingSection';
import { REFUND_WORDS } from '@/config/legal';
import { launchPageContent } from '@/data/launchPageContent';
import { ACCOUNT_UPGRADE_PRICE } from '@/hooks/use-account-billing';
import { AccountPlanCard } from '@/pages/account/AccountPlanCard';
import TermsPage from '@/pages/legal/TermsPage';

// The Terms page has the menu of the site, for a visitor here.
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: null, userPlan: null }),
  useOptionalAuth: () => undefined,
}));

const ADDS = [
  'Make your own heroes',
  'Take a hero into every adventure',
  'The full chronicle of each session, with a picture and a link to share',
  'Up to 40 story turns a day',
  'Up to 2 AI pictures a day',
  'Premium voice narration · 60 minutes a month',
];
const lines = (list: HTMLElement): (string | null)[] =>
  within(list)
    .getAllByRole('listitem')
    .map((item) => item.textContent);
const prices = (viewer?: 'visitor' | 'free' | 'legend'): HTMLElement[] => {
  render(<PricingSection viewer={viewer} />, { wrapper: MemoryRouter });
  return screen.getAllByRole('list');
};

describe('what Legend adds', () => {
  it('is the same list on the price page and on the account page, heroes first', () => {
    const [free, legend] = prices();
    expect(lines(legend)).toEqual([...ADDS, 'Everything in Free', 'Cancel any time']);
    expect(lines(free).slice(0, 2)).toEqual(['Up to 15 story turns a day', '1 AI picture a day']);
    cleanup();

    render(
      <AccountPlanCard
        isPro={false}
        subscription={null}
        loading={false}
        upgradePriceLabel="$9.99/month"
        onUpgrade={vi.fn()}
        onManageSubscription={vi.fn()}
      />,
    );
    expect(lines(screen.getByRole('list'))).toEqual(ADDS);
  });

  it('has the numbers that the server answers', () => {
    // story-turns-left-2321.real-db.test.ts holds this body against the real quota route.
    const { quotas } = quotaStatusBody('pro', 40, { daily: '', monthly: '' }) as {
      quotas: Record<'llm' | 'image' | 'voice', { limit: number }>;
    };
    expect(ADDS[3]).toContain(` ${quotas.llm.limit} `);
    expect(ADDS[4]).toContain(` ${quotas.image.limit} `);
    expect(ADDS[5]).toContain(` ${voiceCharsToMinutes(quotas.voice.limit)} minutes`);
  });

  it('still says it in one sentence on the landing page', () => {
    const help = launchPageContent.helpShape.perks.map((perk) => perk.description).join('\n');
    expect(help).toContain(
      'Legend adds custom hero creation, heroes you can keep across adventures, higher daily limits, and premium voices.',
    );
  });
});

describe('the price page for each reader (#2393)', () => {
  const links = (): string[] =>
    screen.getAllByRole('link').map((link) => `${link.textContent} ${link.getAttribute('href')}`);

  it('a visitor reads the refund beside the button', () => {
    prices();
    expect(links()).toEqual(['Play free /explore', 'Start free, upgrade later /explore']);
    expect(screen.getByText(REFUND_WORDS)).toBeInTheDocument();
  });

  it('a Free player goes to the plan page', () => {
    prices('free');
    expect(links()).toEqual(['Play free /explore', 'Upgrade to Legend /app/account']);
    // The page does not know if he had Legend before. The plan page does.
    expect(screen.queryByText(REFUND_WORDS)).toBeNull();
  });

  it('a Legend reads that it is his plan, and is offered nothing', () => {
    prices('legend');
    expect(links()).toEqual(['Choose an adventure /explore', 'See your plan /app/account']);
    expect(screen.getByText('This is your plan.')).toBeInTheDocument();
    expect(screen.queryByText(/Start free|Upgrade to Legend|refund/)).toBeNull();
  });
});

describe('the Terms (#2393)', () => {
  it('have the price and the days of the short sentence', () => {
    const { container } = render(
      <HelmetProvider>
        <TermsPage />
      </HelmetProvider>,
      { wrapper: MemoryRouter },
    );
    const text = container.textContent?.replace(/\s+/g, ' ');
    expect(ACCOUNT_UPGRADE_PRICE.words).toBe('$15 a month');
    expect(text).toContain('The Legend plan costs $15 per month, billed monthly in advance');
    expect(text).toContain(
      'If you cancel within 7 days of your first charge, email us and we refund that charge in full.',
    );
    expect(REFUND_WORDS).toBe(
      'If you cancel in the first 7 days and email us, we refund your first charge in full.',
    );
  });
});
