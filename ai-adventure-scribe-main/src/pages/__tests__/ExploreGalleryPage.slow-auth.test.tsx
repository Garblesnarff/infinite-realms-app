/**
 * #1790: /explore shows the public campaign list while auth is still checking.
 * The boxed card fills in when that check resolves. The stub stays loading until
 * the test releases it, including across a multi-second wait.
 */
import { act, render, screen } from '@testing-library/react';
import React from 'react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import ExploreGalleryPage from '../ExploreGalleryPage';

import type { StarterCampaign } from '@/hooks/use-starter-campaigns';

const gate = vi.hoisted(() => ({
  user: null as { id: string } | null,
  delayMs: 4_000,
}));

vi.mock('@/hooks/use-starter-campaigns', () => ({
  useStarterCampaigns: () => ({
    campaigns: [
      {
        id: 'a',
        slug: 'a',
        title: 'Alpha',
        tagline: null,
        genre: ['fantasy'],
        tone: [],
        difficulty: 'Medium',
        levelRange: '1',
        estimatedSessions: '5',
        premise: 'Alpha premise.',
        creativeBrief: null,
        overview: null,
        isComplete: true,
        isPublished: true,
        isFeatured: false,
        coverImageUrl: null,
        bannerImageUrl: null,
      } satisfies StarterCampaign,
    ],
    isLoading: false,
    error: null,
  }),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => {
    const [state, setState] = React.useState<{
      user: { id: string } | null;
      loading: boolean;
    }>({ user: null, loading: true });
    React.useEffect(() => {
      const timer = window.setTimeout(() => {
        setState({ user: gate.user, loading: false });
      }, gate.delayMs);
      return () => window.clearTimeout(timer);
    }, []);
    return state;
  },
}));

const renderPage = (): ReturnType<typeof render> =>
  render(
    <HelmetProvider>
      <MemoryRouter>
        <ExploreGalleryPage />
      </MemoryRouter>
    </HelmetProvider>,
  );

afterEach(() => {
  gate.user = null;
  vi.useRealTimers();
});

describe('ExploreGalleryPage slow auth (#1790)', () => {
  it('shows the public list at once, then the signed-in card when the slow check resolves', async () => {
    vi.useFakeTimers();
    gate.user = { id: 'player-1' };
    renderPage();

    expect(screen.getByText('Explore adventure')).toBeInTheDocument();
    expect(screen.queryByText(/dice roll targets start/)).not.toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Loading adventures' })).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(gate.delayMs - 1);
    });
    expect(screen.getByText('Explore adventure')).toBeInTheDocument();
    expect(screen.queryByText(/dice roll targets start/)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.getByText('Explore adventure')).toBeInTheDocument();

    expect(screen.getByText(/dice roll targets start/)).toBeInTheDocument();
  });

  it('stays on the public list when the slow check resolves logged out', async () => {
    vi.useFakeTimers();
    gate.user = null;
    renderPage();

    expect(screen.getByText('Explore adventure')).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(gate.delayMs);
    });
    expect(screen.getByText('Explore adventure')).toBeInTheDocument();
    expect(screen.queryByText(/dice roll targets start/)).not.toBeInTheDocument();
  });
});
