/**
 * #2402: the page of an adventure offers the player's own running story above the heroes. The real
 * page, card and helpers; only the requests are answered here.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import CampaignDetailPage from '../CampaignDetailPage';

import { userDataApi } from '@/services/user-data-api';

const auth = vi.hoisted(() => ({
  user: { id: 'player' } as { id: string } | null,
  userPlan: 'free',
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth, useOptionalAuth: () => auth }));
vi.mock('@/routes/early-code', () => ({ fetchWhenIdle: vi.fn(), loadGamePage: vi.fn() }));
vi.mock('@/hooks/use-starter-campaigns', () => ({
  useStarterCampaign: () => ({
    campaign: {
      id: 'sc-bells',
      slug: 'twelve-bells',
      title: 'Twelve Bells',
      genre: [],
      tone: [],
      premise: 'The clock has stopped.',
    },
    isLoading: false,
    error: null,
  }),
}));
vi.mock('@/hooks/use-starter-character-templates', () => ({
  useStarterCharacterTemplates: () => ({
    templates: [],
    isLoading: false,
    error: null,
    retry: vi.fn(),
  }),
}));

const story = (id: string, adventure: string, hoursAgo: number, more = {}): never =>
  ({
    id,
    campaign_id: `my-${adventure}`,
    starter_campaign_id: adventure,
    character_id: `${id}-hero`,
    status: 'active',
    updated_at: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
    character: { name: 'Tavo' },
    ...more,
  }) as never;
const api = {
  campaigns: vi.spyOn(userDataApi, 'listCampaigns'),
  sessions: vi.spyOn(userDataApi, 'listSessions'),
  fallen: vi.spyOn(userDataApi, 'fetchSessionFallenState'),
};
const Where = () => {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
};
const open = () =>
  render(
    <HelmetProvider>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter initialEntries={['/explore/twelve-bells']}>
          <Routes>
            <Route path="/explore/:slug" element={<CampaignDetailPage />} />
            <Route path="*" element={null} />
          </Routes>
          <Where />
        </MemoryRouter>
      </QueryClientProvider>
    </HelmetProvider>,
  );
const settled = () => waitFor(() => expect(api.fallen).toHaveBeenCalled());
const card = () => screen.queryByText('Continue your story');

beforeEach(() => {
  vi.clearAllMocks();
  auth.user = { id: 'player' };
  api.campaigns.mockResolvedValue([
    { id: 'my-sc-bells', name: 'Twelve Bells', campaign_length: 'one-shot' },
    { id: 'my-sc-heir', name: "The Gardener's Heir", campaign_length: 'one-shot' },
  ] as never);
  api.fallen.mockResolvedValue(null);
});

describe('the page of an adventure that the player is in (#2402)', () => {
  it('offers the running story above the heroes, and opens it', async () => {
    api.sessions.mockResolvedValue([story('s1', 'sc-bells', 2)]);
    open();
    const words = await screen.findByText('Continue your story');
    expect(screen.getByText(/^Tavo\. Last played/)).toBeVisible();
    const heroes = screen.getByRole('heading', { name: 'Choose your hero' });
    expect(words.compareDocumentPosition(heroes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The way back from the game is /explore/<slug>#heroes, so the card is in that part.
    expect(document.getElementById('heroes')).toContainElement(words);
    fireEvent.click(screen.getByRole('link', { name: 'Continue' }));
    expect(screen.getByTestId('where')).toHaveTextContent(
      '/app/game/my-sc-bells?character=s1-hero&session=s1',
    );
  });

  it('offers a game that started after the list of campaigns was read', async () => {
    api.campaigns.mockResolvedValue([]);
    api.sessions.mockResolvedValue([story('s1', 'sc-bells', 0)]);
    open();
    await screen.findByText('Continue your story');
    expect(screen.getByRole('region', { name: 'Twelve Bells' })).toBeVisible();
  });

  it('does not offer the story of another adventure, though it was played last', async () => {
    api.sessions.mockResolvedValue([story('s2', 'sc-heir', 1), story('s1', 'sc-bells', 9)]);
    open();
    await screen.findByText('Continue your story');
    expect(screen.getByRole('link', { name: 'Continue' })).toHaveAttribute(
      'href',
      '/app/game/my-sc-bells?character=s1-hero&session=s1',
    );
  });

  it.each([
    ['only another adventure has a story', () => [story('s2', 'sc-heir', 1)], false],
    ['his hero is dead', () => [story('s1', 'sc-bells', 1)], true],
  ])('shows the heroes as before when %s', async (_, sessions, dead) => {
    api.sessions.mockResolvedValue(sessions());
    if (dead) api.fallen.mockResolvedValue({} as never);
    open();
    if (dead) await settled();
    else await waitFor(() => expect(api.sessions).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(card()).toBeNull();
    expect(screen.getByRole('heading', { name: 'Choose your hero' })).toBeVisible();
  });

  it('asks for nothing when nobody is signed in', async () => {
    auth.user = null;
    open();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(api.sessions).not.toHaveBeenCalled();
    expect(card()).toBeNull();
  });
});
