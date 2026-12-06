import { render, screen } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import ExploreGalleryPage from '../ExploreGalleryPage';

import type { StarterCampaign } from '@/hooks/use-starter-campaigns';

/**
 * #1610 sign-in branch on /explore. Logged out renders the PublicExplore board card; signed in
 * renders the Campaigns board's boxed card (BoxedCampaign). Both use the real cards here, so the
 * assertions distinguish the cards using the boxed card’s difficulty note.
 */
const campaigns = vi.hoisted(() => [] as StarterCampaign[]);
const auth = vi.hoisted(() => ({ user: null as null | { id: string }, loading: false }));

vi.mock('@/hooks/use-starter-campaigns', () => ({
  useStarterCampaigns: () => ({ campaigns, isLoading: false, error: null }),
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => auth,
}));

const campaign = (id: string, title: string): StarterCampaign => ({
  id,
  slug: id,
  title,
  tagline: null,
  genre: ['fantasy'],
  tone: [],
  difficulty: 'Medium',
  levelRange: '1',
  estimatedSessions: '5',
  premise: `${title} premise.`,
  creativeBrief: null,
  overview: null,
  isComplete: true,
  isPublished: true,
  isFeatured: false,
  coverImageUrl: null,
  bannerImageUrl: null,
});

const renderPage = (): ReturnType<typeof render> =>
  render(
    <HelmetProvider>
      <MemoryRouter>
        <ExploreGalleryPage />
      </MemoryRouter>
    </HelmetProvider>,
  );

describe('ExploreGalleryPage sign-in branch (#1610)', () => {
  beforeEach(() => {
    campaigns.splice(0, campaigns.length, campaign('a', 'Alpha'), campaign('b', 'Beta'));
    auth.user = null;
    auth.loading = false;
  });

  it('logged out: renders the PublicExplore card and page chrome, not the boxed card', () => {
    renderPage();

    expect(screen.getByRole('heading', { level: 1, name: 'Explore adventures' })).toBeVisible();
    expect(
      screen.getByText(
        'Ready-made adventures for one player and an AI Game Master. Pick a hero and play tonight.',
      ),
    ).toBeVisible();
    expect(screen.getAllByText('Explore adventure')).toHaveLength(2);
    expect(screen.queryByText(/dice roll targets start/)).not.toBeInTheDocument();
    expect(screen.getByText('More adventures are on the way.')).toBeVisible();
  });

  it('signed in: renders the boxed card (BoxedCampaign), not the public card', () => {
    auth.user = { id: 'player-1' };
    renderPage();

    expect(screen.getAllByText('Explore adventure')).toHaveLength(2);

    expect(screen.getAllByText(/dice roll targets start/)).toHaveLength(2);
    expect(screen.getByRole('heading', { level: 1, name: 'Explore adventures' })).toBeVisible();
  });

  it('auth still loading: shows the public list and not the boxed card', () => {
    auth.loading = true;
    renderPage();

    expect(screen.queryByRole('status', { name: 'Loading adventures' })).not.toBeInTheDocument();
    expect(screen.getAllByText('Explore adventure')).toHaveLength(2);
    expect(screen.queryByText(/dice roll targets start/)).not.toBeInTheDocument();
  });

  it('auth resolves to logged out: the public list stays and no boxed card appears', () => {
    auth.loading = true;
    const { rerender } = renderPage();
    expect(screen.getAllByText('Explore adventure')).toHaveLength(2);

    auth.loading = false;
    rerender(
      <HelmetProvider>
        <MemoryRouter>
          <ExploreGalleryPage />
        </MemoryRouter>
      </HelmetProvider>,
    );
    expect(screen.getAllByText('Explore adventure')).toHaveLength(2);
    expect(screen.queryByText(/dice roll targets start/)).not.toBeInTheDocument();
  });
});
