import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CampaignCompleteEndState } from '../CompletionScreen';
import { FallenEndState } from '../DeathScreen';

import { readLegendGoal, readWayBack } from '@/features/own-hero/legend-goal';
import { ACCOUNT_UPGRADE_PRICE } from '@/hooks/use-account-billing';

const auth = vi.hoisted(() => ({
  user: { id: 'u1' },
  userPlan: 'free' as string | null,
  userPlanLoading: false,
  userPlanError: false,
}));
/** The body of `GET /v1/billing/subscription`. */
const NO_SUBSCRIPTION = { subscriptionId: null, status: 'none' };
const billing = vi.hoisted(() => ({ subscription: {} as object, token: 0, reads: 0 }));

vi.mock('@/contexts/AuthContext', () => ({
  useOptionalAuth: () => auth,
}));
vi.mock('@/services/auth/TokenService', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getAccessToken: () => `token-${billing.token}`,
}));
vi.mock('@/infrastructure/api/rest-client', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  fetchWithAuth: async (path: string) => {
    if (path !== '/v1/billing/subscription') throw new Error(`not expected: ${path}`);
    billing.reads += 1;
    return Response.json(billing.subscription);
  },
}));

/** Where the player is; the list of adventures is '/explore'. */
const Where = (): React.ReactElement => {
  const { pathname, search } = useLocation();
  return <p data-testid="where">{pathname + search}</p>;
};
const where = (): string | null => screen.getByTestId('where').textContent;

function renderComplete(props: {
  premade?: boolean;
  premadeKept?: boolean;
  characterId?: string | null;
  name?: string;
  level?: number | null;
  experience?: number | null;
}): void {
  render(
    <MemoryRouter>
      <CampaignCompleteEndState
        characterName={props.name ?? 'Mira'}
        level={props.level === undefined ? 3 : props.level}
        experience={props.experience === undefined ? 900 : props.experience}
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

beforeEach(() => {
  sessionStorage.clear();
  Object.assign(auth, { userPlan: 'free', userPlanLoading: false, userPlanError: false });
  Object.assign(billing, { subscription: NO_SUBSCRIPTION, token: billing.token + 1, reads: 0 });
});

/** The offer of the end screen, when its words are there. */
const offer = async (name = 'Mira'): Promise<HTMLElement> => {
  const card = await screen.findByRole('region', { name: `Take ${name} into a new adventure` });
  await waitFor(() => expect(card).toBeVisible());
  return card;
};

describe('Take into a new adventure (#1239)', () => {
  it('on Free the bar at the bottom of a phone leads to the offer, and starts nothing (#2402)', async () => {
    renderComplete({});
    const card = await offer();
    const bar = screen.getByTestId('completion-screen-new-character').parentElement!;
    const way = within(bar).getByRole('button', { name: 'Take Mira into a new adventure' });
    const seen = vi.fn();
    card.parentElement!.scrollIntoView = seen;
    fireEvent.click(way);
    expect(seen).toHaveBeenCalled();
    expect(card.parentElement).toHaveFocus();
    expect(where()).toBe('/');
    cleanup();

    // Half the bar is no place for a long name (#2393).
    renderComplete({ name: 'Bartholomew the Unbroken' });
    expect(screen.getByTestId('completion-screen-see-offer')).toHaveTextContent(
      'Take your hero into a new adventure',
    );
    cleanup();

    // A plan that is not known is never shown as Free, and a hero who is not his has no offer.
    auth.userPlan = null;
    renderComplete({});
    expect(screen.queryByTestId('completion-screen-see-offer')).toBeNull();
    cleanup();
    auth.userPlan = 'free';
    renderComplete({ premade: true });
    expect(screen.queryByTestId('completion-screen-see-offer')).toBeNull();
  });

  it('opens the list of adventures, with this hero, for a Legend (#2326)', () => {
    auth.userPlan = 'pro';
    auth.userPlanLoading = false;
    auth.userPlanError = false;
    renderComplete({});

    fireEvent.click(screen.getByRole('button', { name: 'Take Mira into a new adventure' }));

    expect(where()).toBe('/explore?hero=char-mira');
    expect(screen.queryByText(/With Legend/)).not.toBeInTheDocument();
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

  it('says what the hero is and what Legend costs, and leads to the plan with him (#2393)', async () => {
    renderComplete({});
    const card = await offer();
    // The price is the one of the button to pay.
    expect(ACCOUNT_UPGRADE_PRICE.label).toBe(ACCOUNT_UPGRADE_PRICE.words.replace(' a ', '/'));
    expect(card).toHaveTextContent(
      `Mira is level 3 with 900 XP. With Legend (${ACCOUNT_UPGRADE_PRICE.words}) Mira goes on, and keeps all of it. Cancel any time.`,
    );
    // Below the chronicle, before the gold button, which stays with the free way.
    const free = screen.getByRole('button', { name: 'Begin again with a new hero' });
    expect(card.compareDocumentPosition(free)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(free).toHaveClass('ir-end-brass');
    expect(screen.getAllByText(/Legend/)).toHaveLength(2);

    fireEvent.click(within(card).getByRole('link', { name: 'See the Legend plan' }));
    expect(where()).toBe('/app/account');
    expect(readLegendGoal('u1')).toEqual({
      path: '/explore?hero=char-mira',
      label: 'Take Mira into a new adventure',
    });
    expect(readWayBack('u1')).toEqual({ path: '/', label: 'Back to where you were' });
  });

  it.each([
    ['no XP yet', { level: 1, experience: 0 }, 'Mira is level 1. With Legend'],
    ['many XP', { level: 12, experience: 104321 }, 'Mira is level 12 with 104,321 XP. With Legend'],
    ['a sheet that is not read', { level: null, experience: null }, 'adventureWith Legend'],
  ])('says only what the sheet says: %s', async (_name, sheet, words) => {
    renderComplete(sheet);
    expect(await offer()).toHaveTextContent(words);
  });

  it('takes a very long name', async () => {
    const name = 'Aurelianthe Morningstar-Blackwood of the Seven Silver Rivers, called the Quiet';
    renderComplete({ name });
    expect(await offer(name)).toHaveTextContent(`${name} is level 3 with 900 XP.`);
  });

  it.each(['past_due', 'unpaid'])(
    'does not sell Legend again when the renewal is %s',
    async (status) => {
      billing.subscription = { subscriptionId: 'sub_1', status };
      renderComplete({});
      const card = await offer();
      expect(card).toHaveTextContent('Your last payment for Legend did not go through.');
      expect(card).not.toHaveTextContent('$');
      expect(within(card).getByRole('link', { name: 'Update your card' })).toHaveAttribute(
        'href',
        '/app/account',
      );
    },
  );

  it('sells nothing while the bank looks at his plan, and offers it when his plan has ended', async () => {
    billing.subscription = { subscriptionId: 'sub_1', status: 'disputed' };
    renderComplete({});
    expect(await offer()).not.toHaveTextContent('$');
    cleanup();
    Object.assign(billing, {
      subscription: { subscriptionId: 'sub_1', status: 'canceled' },
      token: billing.token + 1,
    });
    renderComplete({});
    expect(await offer()).toHaveTextContent(ACCOUNT_UPGRADE_PRICE.words);
  });

  it('is not there while the plan is not known, and reads nothing for a Legend', () => {
    auth.userPlan = null;
    renderComplete({});
    expect(screen.queryByText(/into a new adventure/)).toBeNull();
    cleanup();
    auth.userPlan = 'pro';
    renderComplete({});
    expect(billing.reads).toBe(0);
  });

  it('hides the offer for a premade the player did not keep', () => {
    auth.userPlan = 'pro';
    renderComplete({ premade: true, premadeKept: false });

    expect(
      screen.queryByRole('button', { name: 'Take Mira into a new adventure' }),
    ).not.toBeInTheDocument();
    expect(where()).toBe('/');
  });

  it('offers the same for a premade the player chose to keep', async () => {
    renderComplete({ premade: true, premadeKept: true });
    expect(await offer()).toBeInTheDocument();
  });

  // #2326: the server starts no new adventure for a dead hero, so the screen does not offer it.
  it.each(['pro', 'free'])('does not offer it on the death screen (%s)', (plan) => {
    auth.userPlan = plan;
    render(
      <MemoryRouter>
        <FallenEndState characterName="Mira" chooseHeroHref="/explore" characterId="char-mira" />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('death-screen')).toBeInTheDocument();
    expect(screen.queryByText(/into a new adventure/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Legend/)).not.toBeInTheDocument();
  });
});
