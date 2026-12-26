import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { CampaignCompleteEndState } from '../CompletionScreen';
import { FallenEndState } from '../DeathScreen';

const auth = vi.hoisted(() => ({
  userPlan: 'free' as string | null,
  userPlanLoading: false,
  userPlanError: false,
}));

vi.mock('@/contexts/AuthContext', () => ({
  useOptionalAuth: () => auth,
}));

/** Where the player is; the list of adventures is '/explore'. */
const Where = (): React.ReactElement => {
  const { pathname, search } = useLocation();
  return <p data-testid="where">{pathname + search}</p>;
};
const where = (): string | null => screen.getByTestId('where').textContent;

const GATE =
  'Your hero and their story are saved. Upgrade to the Legend plan to take them into a new adventure.';

function renderComplete(props: {
  premade?: boolean;
  premadeKept?: boolean;
  characterId?: string | null;
}): void {
  render(
    <MemoryRouter>
      <CampaignCompleteEndState
        characterName="Mira"
        campaignName="Ash Keep"
        chooseHeroHref="/app/characters/create?campaign=camp-1"
        characterId={props.characterId ?? 'char-mira'}
        premade={props.premade}
        premadeKept={props.premadeKept}
      />
      <Where />
    </MemoryRouter>,
  );
}

describe('Take into a new adventure (#1239)', () => {
  it('opens the list of adventures, with this hero, for a Legend (#2326)', () => {
    auth.userPlan = 'pro';
    auth.userPlanLoading = false;
    auth.userPlanError = false;
    renderComplete({});

    fireEvent.click(screen.getByRole('button', { name: 'Take Mira into a new adventure' }));

    expect(where()).toBe('/explore?hero=char-mira');
    expect(screen.queryByText(GATE)).not.toBeInTheDocument();
  });

  it('is the gold button for a Legend, before the new hero; not for a Free player (#2373)', () => {
    auth.userPlan = 'pro';
    renderComplete({});
    const names = (): string[] =>
      screen.getAllByRole('button').map((button) => button.textContent ?? '');
    expect(names().slice(0, 2)).toEqual([
      'Take Mira into a new adventure',
      'Begin again with a new hero',
    ]);
    expect(screen.getByRole('button', { name: /Take Mira/ })).toHaveClass('ir-end-brass');
    expect(screen.getByRole('button', { name: /Begin again/ })).not.toHaveClass('ir-end-brass');
    expect(screen.getByText('Mira keeps level, XP, gold, items and spells.')).toBeInTheDocument();
    cleanup();

    auth.userPlan = 'free';
    renderComplete({});
    expect(names()[0]).toBe('Begin again with a new hero');
    expect(screen.getByRole('button', { name: /Begin again/ })).toHaveClass('ir-end-brass');
    expect(screen.queryByText(/keeps level/)).not.toBeInTheDocument();
  });

  it('shows the Legend gate for a Free hero and does not open the list', () => {
    auth.userPlan = 'free';
    renderComplete({});

    expect(screen.queryByText(GATE)).not.toBeInTheDocument();
    expect(where()).toBe('/');

    fireEvent.click(screen.getByRole('button', { name: 'Take Mira into a new adventure' }));

    expect(screen.getByRole('status')).toHaveTextContent(GATE);
    expect(where()).toBe('/');
  });

  it('hides the offer for a premade the player did not keep', () => {
    auth.userPlan = 'pro';
    renderComplete({ premade: true, premadeKept: false });

    expect(
      screen.queryByRole('button', { name: 'Take Mira into a new adventure' }),
    ).not.toBeInTheDocument();
    expect(where()).toBe('/');
  });

  it('offers the same button for a premade the player chose to keep', () => {
    auth.userPlan = 'free';
    renderComplete({ premade: true, premadeKept: true });

    expect(
      screen.getByRole('button', { name: 'Take Mira into a new adventure' }),
    ).toBeInTheDocument();
  });

  // #2326: the server starts no new adventure for a dead hero, so the screen does not offer it.
  it('does not offer it on the death screen', () => {
    auth.userPlan = 'pro';
    render(
      <MemoryRouter>
        <FallenEndState characterName="Mira" chooseHeroHref="/explore" characterId="char-mira" />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('death-screen')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /into a new adventure/ })).not.toBeInTheDocument();
  });
});
