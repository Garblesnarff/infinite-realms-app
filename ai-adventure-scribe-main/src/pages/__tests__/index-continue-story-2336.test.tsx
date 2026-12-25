/**
 * #2336: the first page puts the story that was played last first, and one card opens its running
 * session. The real page, list and helpers; only the requests are answered here.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import Index from '@/pages/Index';
import { userDataApi } from '@/services/user-data-api';

const auth = vi.hoisted(() => ({ user: { id: 'player' } }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth, useOptionalAuth: () => auth }));

const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number): string => new Date(Date.now() - days * DAY).toISOString();

const campaign = (
  id: string,
  name: string,
  madeDaysAgo: number,
  playedDaysAgo: number | null,
): Record<string, unknown> => ({
  id,
  name,
  created_at: ago(madeDaysAgo),
  last_played_at: playedDaysAgo === null ? null : ago(playedDaysAgo),
});

const running = (id: string, campaignId: string, playedDaysAgo: number, extra = {}): never =>
  ({
    id,
    campaign_id: campaignId,
    character_id: `${id}-hero`,
    status: 'active',
    start_time: ago(40),
    updated_at: ago(playedDaysAgo),
    current_scene_description: 'Rain runs down the greenhouse glass.',
    character: { id: `${id}-hero`, name: 'Brannoc' },
    ...extra,
  }) as never;

const GARDEN = campaign('garden', "The Gardener's Heir", 30, 1);
const BELLS = campaign('bells', 'Twelve Bells', 20, 9);
const UNPLAYED = campaign('new', 'Made Later', 2, null);

const api = {
  campaigns: vi.spyOn(userDataApi, 'listCampaigns'),
  sessions: vi.spyOn(userDataApi, 'listSessions'),
  fallen: vi.spyOn(userDataApi, 'fetchSessionFallenState'),
  create: vi.spyOn(userDataApi, 'createSession'),
};

const Where = (): React.JSX.Element => {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
};

function open(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/app']}>
        <Index />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const listed = async (): Promise<(string | null)[]> =>
  (await screen.findAllByRole('link', { name: /^Open campaign/ })).map((card) =>
    (card.getAttribute('aria-label') ?? '').replace('Open campaign ', ''),
  );

beforeEach(() => {
  vi.clearAllMocks();
  api.campaigns.mockResolvedValue([UNPLAYED, BELLS, GARDEN]);
  api.sessions.mockResolvedValue([]);
  api.fallen.mockResolvedValue(null);
});

describe('the last story comes first (#2336)', () => {
  it('sorts by the last play; a campaign that was never played comes after', async () => {
    open();
    expect(await listed()).toEqual(["The Gardener's Heir", 'Twelve Bells', 'Made Later']);
  });

  it('opens the running session that was played last, and makes no session', async () => {
    api.sessions.mockResolvedValue([
      running('s-bells', 'bells', 9),
      running('s-garden', 'garden', 1),
    ]);
    open();
    expect(await screen.findByRole('region', { name: "The Gardener's Heir" })).toBeVisible();
    expect(screen.getByText('Brannoc. Last played 1 day ago.')).toBeVisible();
    expect(screen.getByText('Rain runs down the greenhouse glass.')).toBeVisible();
    expect(api.sessions).toHaveBeenCalledWith({ status: 'active', limit: 100 });
    fireEvent.click(screen.getByRole('link', { name: 'Continue' }));
    expect(screen.getByTestId('where')).toHaveTextContent(
      '/app/game/garden?character=s-garden-hero&session=s-garden',
    );
    expect(api.create).not.toHaveBeenCalled();
  });

  it('passes over a dead hero and takes the next story', async () => {
    api.sessions.mockResolvedValue([
      running('s-garden', 'garden', 1),
      running('s-bells', 'bells', 9),
    ]);
    api.fallen.mockImplementation(async (id) => (id === 's-garden' ? ({} as never) : null));
    open();
    expect(await screen.findByRole('region', { name: 'Twelve Bells' })).toBeVisible();
  });

  it.each([
    ['no running story', () => api.sessions.mockResolvedValue([])],
    ['a failed read', () => api.sessions.mockRejectedValue(new Error('502'))],
    [
      'a failed read of the hero',
      () => {
        api.sessions.mockResolvedValue([running('s-garden', 'garden', 1)]);
        api.fallen.mockRejectedValue(new Error('502'));
      },
    ],
    [
      'only a dead hero',
      () => {
        api.sessions.mockResolvedValue([running('s-garden', 'garden', 1)]);
        api.fallen.mockResolvedValue({} as never);
      },
    ],
    [
      'a session without a hero',
      () => api.sessions.mockResolvedValue([running('s', 'garden', 1, { character_id: null })]),
    ],
    [
      'a session of a campaign that is not in the list',
      () => api.sessions.mockResolvedValue([running('s', 'gone', 1)]),
    ],
  ])('shows the page as before with %s', async (_name, answer) => {
    answer();
    open();
    expect(await listed()).toHaveLength(3);
    await waitFor(() => expect(api.sessions).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText('Continue your story')).toBeNull();
  });

  it('a player with no campaign sees no card', async () => {
    api.campaigns.mockResolvedValue([]);
    open();
    await waitFor(() => expect(api.sessions).toHaveBeenCalled());
    expect(screen.queryByText('Continue your story')).toBeNull();
  });
});
