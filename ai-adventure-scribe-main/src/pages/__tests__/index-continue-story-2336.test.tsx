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
  campaign_length: 'full',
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

  describe('a story that was ended with "End session" (#2383)', () => {
    const ended = (id: string, campaignId: string, days: number, extra = {}): never =>
      running(id, campaignId, days, { status: 'completed', starter_campaign_id: 'sc', ...extra });

    it('comes back, and leads to the choice how to continue', async () => {
      api.sessions.mockResolvedValue([ended('s-garden', 'garden', 1), running('s-b', 'bells', 9)]);
      open();
      expect(await screen.findByRole('region', { name: "The Gardener's Heir" })).toBeVisible();
      expect(screen.getAllByText('Continue your story')).toHaveLength(1);
      fireEvent.click(screen.getByRole('link', { name: 'Continue' }));
      expect(screen.getByTestId('where')).toHaveTextContent(
        '/app/game/garden?character=s-garden-hero&starterCampaign=sc',
      );
      expect(api.create).not.toHaveBeenCalled();
    });

    it('stays behind a story that was played later', async () => {
      api.sessions.mockResolvedValue([ended('s-garden', 'garden', 5), running('s-b', 'bells', 2)]);
      open();
      expect(await screen.findByRole('region', { name: 'Twelve Bells' })).toBeVisible();
    });

    const oneShot = (): void => {
      api.campaigns.mockResolvedValue([
        UNPLAYED,
        BELLS,
        { ...GARDEN, campaign_length: 'one-shot' },
      ]);
    };

    it('passes over a finished one-shot and a dead hero', async () => {
      oneShot();
      api.sessions.mockResolvedValue([
        ended('s-done', 'garden', 1, { summary: 'The garden sleeps.' }),
        ended('s-dead', 'garden', 2),
        ended('s-long', 'bells', 3, { summary: 'A recap of a long campaign.' }),
      ]);
      api.fallen.mockImplementation(async (id) => (id === 's-dead' ? ({} as never) : null));
      open();
      expect(await screen.findByRole('region', { name: 'Twelve Bells' })).toBeVisible();
    });

    it('asks the server nothing about 30 finished one-shots', async () => {
      oneShot();
      api.sessions.mockResolvedValue([
        ...Array.from({ length: 30 }, (_, i) =>
          ended(`s-${i}`, 'garden', 1, { summary: 'The garden sleeps.' }),
        ),
        running('s-bells', 'bells', 9),
      ]);
      open();
      expect(await screen.findByRole('region', { name: 'Twelve Bells' })).toBeVisible();
      expect(api.fallen.mock.calls).toEqual([['s-bells']]);
      expect(api.campaigns).toHaveBeenCalledTimes(1);
    });

    it('asks for a few heroes at the same time when the first ones are dead', async () => {
      let open_ = 0;
      let most = 0;
      api.fallen.mockImplementation(async (id) => {
        most = Math.max(most, (open_ += 1));
        await new Promise((resolve) => setTimeout(resolve, 5));
        open_ -= 1;
        return id === 's-bells' ? null : ({} as never);
      });
      api.sessions.mockResolvedValue([
        ...Array.from({ length: 12 }, (_, i) => ended(`s-${i}`, 'garden', 1)),
        running('s-bells', 'bells', 9),
      ]);
      open();
      expect(await screen.findByRole('region', { name: 'Twelve Bells' })).toBeVisible();
      expect(most).toBe(5);
    });

    it.each([
      [
        'the read of an ended story',
        () =>
          api.fallen.mockImplementation(async (id) => {
            if (id === 's-garden') throw new Error('502');
            return null;
          }),
      ],
      [
        'the list of ended stories',
        () =>
          api.sessions.mockImplementation(async (filter) => {
            if (filter?.status === 'completed') throw new Error('502');
            return [running('s-bells', 'bells', 9)];
          }),
      ],
    ])('a running story shows when %s fails', async (_name, fail) => {
      api.sessions.mockResolvedValue([
        ended('s-garden', 'garden', 1),
        running('s-bells', 'bells', 9),
      ]);
      fail();
      open();
      expect(await screen.findByRole('region', { name: 'Twelve Bells' })).toBeVisible();
    });

    it.each([
      ['the last session has the ending', 2],
      ['a later session was ended without one', 1],
    ])('a finished one-shot does not come back: %s', async (_name, finished) => {
      oneShot();
      const part = (n: number): never =>
        ended(`s-${n}`, 'garden', 9 - n, {
          character_id: 'h',
          session_number: n,
          summary: n === finished ? 'Over.' : null,
        });
      api.sessions.mockResolvedValue([part(1), part(2), running('s-bells', 'bells', 20)]);
      open();
      expect(await screen.findByRole('region', { name: 'Twelve Bells' })).toBeVisible();
    });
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
