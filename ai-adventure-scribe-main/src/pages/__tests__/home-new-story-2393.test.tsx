/**
 * #2393: Home shows a story that has just begun. The list of campaigns is shared and up to a minute
 * old, and a game adds a campaign to it. The real card and readers; only the requests are answered.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

import { ContinueStoryCard } from '@/features/campaign/components/list/ContinueStoryCard';
import { campaignsListQueryKey } from '@/features/campaign/hooks/use-campaigns-list';
import { userDataApi } from '@/services/user-data-api';

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'player' } }) }));

const BELLS = { id: 'my-bells', name: 'Twelve Bells', campaign_length: 'one-shot' };
const HEIR = { id: 'my-heir', name: "The Gardener's Heir", campaign_length: 'one-shot' };
const story = (id: string, campaign: string, hoursAgo: number): never =>
  ({
    id,
    campaign_id: campaign,
    character_id: `${id}-hero`,
    status: 'active',
    updated_at: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
    character: { name: 'Tavo' },
  }) as never;

const campaigns = vi.spyOn(userDataApi, 'listCampaigns');
const sessions = vi.spyOn(userDataApi, 'listSessions');

/** Home, with the list of campaigns that was read a moment ago. */
const home = (list: unknown[]): void => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(campaignsListQueryKey('player'), list);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ContinueStoryCard />
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(userDataApi, 'fetchSessionFallenState').mockResolvedValue(null);
});

it('shows the story of a campaign that is not in the list yet', async () => {
  campaigns.mockResolvedValue([BELLS, HEIR] as never);
  sessions.mockResolvedValue([story('new', 'my-heir', 0), story('old', 'my-bells', 5)]);
  home([BELLS]);
  expect(await screen.findByRole('heading', { name: "The Gardener's Heir" })).toBeVisible();
  expect(campaigns).toHaveBeenCalledTimes(1);
});

it('reads the list no second time when it has each campaign', async () => {
  sessions.mockResolvedValue([story('old', 'my-bells', 5)]);
  home([BELLS]);
  expect(await screen.findByRole('heading', { name: 'Twelve Bells' })).toBeVisible();
  expect(campaigns).not.toHaveBeenCalled();
});

it('asks once, and shows no card without a name, when the campaign is gone', async () => {
  campaigns.mockResolvedValue([BELLS] as never);
  sessions.mockResolvedValue([story('orphan', 'deleted', 0)]);
  home([BELLS]);
  await waitFor(() => expect(userDataApi.fetchSessionFallenState).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(campaigns).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Continue your story')).toBeNull();
});

it('keeps the older list when the second read fails', async () => {
  campaigns.mockRejectedValue(new Error('503'));
  const ended = {
    ...(story('old', 'my-long', 5) as object),
    status: 'completed',
    summary: 'The gate is shut.',
  } as never;
  const dead = story('new', 'my-heir', 0);
  sessions.mockImplementation(async (query) => (query?.status === 'active' ? [dead] : [ended]));
  vi.mocked(userDataApi.fetchSessionFallenState).mockImplementation(async (id) =>
    id === 'new' ? ({} as never) : null,
  );
  home([{ id: 'my-long', name: 'The Eternal Feast', campaign_length: 'full' }]);
  // In a long campaign an ending is not the last one, so this story goes on.
  expect(await screen.findByRole('heading', { name: 'The Eternal Feast' })).toBeVisible();
});
