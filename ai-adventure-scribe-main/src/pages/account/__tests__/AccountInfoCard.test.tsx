import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { AccountInfoCard } from '../AccountInfoCard';

import { APP_BUILD_SHORT, APP_BUILD_VERSION, APP_RELEASE_VERSION } from '@/services/app-version';

describe('AccountInfoCard build line (#2293)', () => {
  it('shows "build <short>" so a tester can compare it with /version', () => {
    render(<AccountInfoCard email="t@example.test" userPlan="free" subscription={null} />);
    expect(screen.getByTestId('app-build').textContent).toBe(
      `${APP_RELEASE_VERSION} · build ${APP_BUILD_SHORT}`,
    );
    expect(APP_BUILD_SHORT).toBe(APP_BUILD_VERSION.slice(0, 8));
  });

  it('keeps the build tag out of the plan slot (#2343 C6)', () => {
    render(<AccountInfoCard email="t@example.test" userPlan="free" subscription={null} />);
    const planValue = screen.getByText('Free');
    expect(planValue.tagName).toBe('DD');
    expect(planValue.textContent).not.toContain(APP_BUILD_SHORT);
    // The only "build …" text on the card is the footer line.
    const buildTexts = screen.getAllByText(new RegExp(`build ${APP_BUILD_SHORT}`));
    expect(buildTexts).toHaveLength(1);
    expect(buildTexts[0].getAttribute('data-testid')).toBe('app-build');
  });

  it('never downgrades an unknown plan to "Free" (#351)', () => {
    render(<AccountInfoCard email="t@example.test" userPlan={null} subscription={null} />);

    const planRow = screen.getByText('Plan').closest('div');
    expect(planRow?.textContent).not.toContain('Free');
    expect(screen.queryByText('Free Tier')).not.toBeInTheDocument();
  });

  it('says how to have the account deleted, with ways to Contact and Privacy (#2354)', () => {
    render(<AccountInfoCard email="t@example.test" userPlan="free" subscription={null} />);
    expect(
      screen.getByText(
        /To delete your account, email us \(there is no self-serve delete button yet\)/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Contact' })).toHaveAttribute('href', '/contact');
    expect(screen.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', '/privacy');
  });
});
