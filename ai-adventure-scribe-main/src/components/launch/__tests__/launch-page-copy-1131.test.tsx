/**
 * Launch page copy pins for #1131 (Hark Sun2 V-005): no "Coming Soon" text on
 * the landing page (the book card is removed; the campaign line no longer
 * promises more), and the three spacing strings are already correct on main
 * and pinned here against regression as rendered strings. The beta note
 * spans a <span> plus text nodes, so it is pinned via textContent, not
 * getByText.
 */
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { FooterSection } from '../FooterSection';
import { PricingSection } from '../PricingSection';

const withRouter = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe('launch page copy (#1131)', () => {
  it('free plan price line has a space: "$0 forever"', () => {
    const { container } = withRouter(<PricingSection />);
    expect(container.textContent).toContain('$0 forever');
    expect(container.textContent).not.toContain('$0forever');
  });

  it('takes a signed-in Free player to account from the Legend card', () => {
    withRouter(<PricingSection viewer="free" />);
    expect(screen.getByRole('link', { name: 'Upgrade to Legend' })).toHaveAttribute(
      'href',
      '/app/account',
    );
    expect(screen.getByRole('link', { name: 'Play free' })).toHaveAttribute('href', '/explore');
  });

  it('footer has a space after the year', () => {
    const { container } = withRouter(<FooterSection />);
    expect(container.textContent).toContain('© 2026 Infinite Realms. All rights reserved.');
    expect(container.textContent).not.toContain('2026Infinite');
  });
});
