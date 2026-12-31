/**
 * #2314: a Free player reads what Legend gives in the picker, before he chooses, and a campaign that
 * the server would refuse cannot be chosen. The pickers and the rule are real; only the API is fake.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { decidePairSessionStart } from '../session-start-decision';

import CharacterSelectionModal from '@/features/campaign/components/list/character-selection-modal';
import CampaignSelectionModal from '@/features/character/components/list/campaign-selection-modal';
import { userDataApi, UserDataApiRequestError } from '@/services/user-data-api';

const { auth } = vi.hoisted(() => ({
  auth: { user: { id: 'u1' }, userPlan: 'free' as string | null },
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth, useOptionalAuth: () => auth }));
// No campaign here is a copy of a shipped adventure.
vi.mock('@/hooks/use-starter-campaigns', () => ({ starterSlugOfCopy: async () => null }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const CAMPAIGNS = ['own', 'played', 'other'].map((id) => ({
  id,
  name: `The ${id} one`,
  status: 'active',
}));
const session = (campaignId: string, characterId = 'hero'): Record<string, unknown> => ({
  id: `s-${campaignId}`,
  campaign_id: campaignId,
  character_id: characterId,
  status: 'completed',
  session_number: 1,
});
const refusal = new UserDataApiRequestError('no', 403, { code: 'LEGEND_REQUIRED' });

const Where = (): React.ReactElement => <output>{useLocation().pathname}</output>;
const show = (picker: React.ReactElement): void => {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        {picker}
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
};
const notice = (): HTMLElement | null => screen.queryByTestId('keep-hero-legend-notice');

describe('the campaign picker of a hero (#2314)', () => {
  const create = vi.spyOn(userDataApi, 'createSession');
  const list = vi.spyOn(userDataApi, 'listSessions');

  beforeEach(() => {
    auth.userPlan = 'free';
    vi.spyOn(userDataApi, 'listCampaigns').mockResolvedValue(CAMPAIGNS as never);
    create.mockReset().mockResolvedValue({ id: 's-new' } as never);
    list
      .mockReset()
      .mockImplementation((async (filter?: { campaignId?: string }) =>
        [session('played')].filter(
          (row) => !filter?.campaignId || row.campaign_id === filter.campaignId,
        )) as never);
  });

  const open = (homeCampaignId = 'own'): void =>
    show(
      <CampaignSelectionModal
        isOpen
        onClose={() => undefined}
        characterId="hero"
        homeCampaignId={homeCampaignId}
      />,
    );

  it('Free: his own and his played campaign are open; the other shows what Legend gives', async () => {
    open();

    expect(await screen.findByRole('button', { name: 'Select campaign The own one' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Select campaign The played one' })).toBeTruthy();
    const locked = screen.getByRole('button', { name: 'The other one, needs Legend' });
    expect(locked).toHaveAttribute('aria-disabled', 'true');

    // Before any choice, with the way to the plan.
    expect(notice()).toHaveTextContent('Legend keeps your heroes across adventures');
    expect(screen.getByRole('link', { name: 'See the Legend plan' })).toHaveAttribute(
      'href',
      '/app/account',
    );

    fireEvent.click(locked);
    fireEvent.keyDown(locked, { key: 'Enter' });
    expect(create).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Select campaign The own one' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  });

  it.each([
    ['Legend', 'pro'],
    ['a plan that is not known yet', null],
  ])('%s: nothing is locked and no plan text shows', async (_name, plan) => {
    auth.userPlan = plan;
    open();

    expect(
      await screen.findByRole('button', { name: 'Select campaign The other one' }),
    ).toBeTruthy();
    expect(notice()).toBeNull();
  });

  it('the server refuses what the picker did not know: the same text, not an error', async () => {
    auth.userPlan = null;
    create.mockRejectedValue(refusal);
    open();

    fireEvent.click(await screen.findByRole('button', { name: 'Select campaign The other one' }));

    await waitFor(() => expect(notice()).not.toBeNull());
  });

  it('his campaign was deleted and he has no other: every campaign is open', async () => {
    list.mockResolvedValue([]);
    open('deleted');

    expect(
      await screen.findByRole('button', { name: 'Select campaign The other one' }),
    ).toBeTruthy();
    expect(notice()).toBeNull();
  });

  it('his campaign is archived, not deleted: it is still his adventure', async () => {
    list.mockResolvedValue([]);
    vi.spyOn(userDataApi, 'listCampaigns').mockResolvedValue([
      ...CAMPAIGNS,
      { id: 'archived', name: 'The archived one', status: 'archived' },
    ] as never);
    open('archived');

    expect(await screen.findByRole('button', { name: 'The other one, needs Legend' })).toBeTruthy();
    expect(screen.queryByText('The archived one')).toBeNull();
  });

  it('a session list that fails locks nothing', async () => {
    list.mockRejectedValue(new Error('down'));
    open();

    expect(
      await screen.findByRole('button', { name: 'Select campaign The other one' }),
    ).toBeTruthy();
    expect(notice()).toBeNull();
  });
});

describe('the hero picker of a campaign (#2314)', () => {
  const hero = (id: string, campaignId: string | null): Record<string, unknown> => ({
    id,
    name: id,
    race: 'Human',
    class: 'Fighter',
    level: 3,
    campaign_id: campaignId,
  });

  beforeEach(() => {
    auth.userPlan = 'free';
    vi.spyOn(userDataApi, 'listCampaigns').mockResolvedValue(CAMPAIGNS as never);
    // Nothing is bound to this campaign, so the picker offers the whole roster.
    vi.spyOn(userDataApi, 'listCharacters').mockImplementation((async (campaignId?: string) =>
      campaignId
        ? []
        : [
            hero('Ann', 'own'),
            hero('Bea', 'own'),
            hero('Cyd', null),
            hero('Dov', 'deleted'),
          ]) as never);
    vi.spyOn(userDataApi, 'listSessions').mockImplementation((async (filter?: {
      starterOnly?: boolean;
    }) => (filter?.starterOnly ? [] : [session('here', 'Bea')])) as never);
    // Bea ended her session here by hand, so the picker asks whether her story goes on (#2383).
    vi.spyOn(userDataApi, 'fetchSessionFallenState').mockResolvedValue(null);
  });

  it('Free: a hero of another campaign needs Legend; one who played here or has no campaign does not', async () => {
    show(
      <CharacterSelectionModal
        isOpen
        onClose={() => undefined}
        campaignId="here"
        campaignName="Here"
      />,
    );

    const ann = await screen.findByRole('button', { name: /^Ann, Level 3 .*needs Legend$/ });
    expect(ann).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: /^Select character: Bea/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Select character: Cyd/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Select character: Dov/ })).toBeTruthy();
    expect(screen.getByText(/Use one of your characters here/)).toBeTruthy();
    expect(notice()).not.toBeNull();

    fireEvent.click(ann);
    expect(screen.getByText('/')).toBeTruthy();
  });

  it('Free, and no hero can come: the text does not offer them', async () => {
    vi.spyOn(userDataApi, 'listCharacters').mockImplementation((async (campaignId?: string) =>
      campaignId ? [] : [hero('Ann', 'own')]) as never);
    show(
      <CharacterSelectionModal
        isOpen
        onClose={() => undefined}
        campaignId="here"
        campaignName="Here"
      />,
    );

    expect(await screen.findByText(/Your heroes stay in their own adventures/)).toBeTruthy();
    expect(screen.queryByText(/Use one of your characters here/)).toBeNull();
    expect(notice()).not.toBeNull();
  });

  it('Legend: every hero can come', async () => {
    auth.userPlan = 'pro';
    show(
      <CharacterSelectionModal
        isOpen
        onClose={() => undefined}
        campaignId="here"
        campaignName="Here"
      />,
    );

    expect(await screen.findByRole('button', { name: /^Select character: Ann/ })).toBeTruthy();
    expect(notice()).toBeNull();
  });
});

it('a pair with a session goes on without a new create, so the rule never stops it', () => {
  expect(decidePairSessionStart([session('played')]).kind).toBe('continue');
});
