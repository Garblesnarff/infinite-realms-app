/**
 * #2320: a story link whose session was deleted, or is another account's. The game screen and the
 * session start are real; only the network is not.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, expect, test, vi } from 'vitest';

import GameContent from '../GameContent';

import { UserDataApiRequestError, userDataApi } from '@/services/user-data-api';

vi.mock('@/contexts/AuthContext', () => {
  const auth = { user: { id: 'user-1' } };
  return { useAuth: () => auth };
});
vi.mock('@/contexts/CampaignContext', () => {
  const campaign = { state: { campaign: null }, dispatch: vi.fn() };
  return { useCampaign: () => campaign, useOptionalCampaign: () => campaign };
});
vi.mock('@/contexts/CharacterContext', () => {
  const hero = { state: { character: null }, dispatch: vi.fn() };
  return { useCharacter: () => hero, useOptionalCharacter: () => hero };
});
vi.mock('@/services/character-loader', () => ({
  characterLoaderService: { loadCharacterWithSpells: async () => ({ id: 'hero-1', name: 'Mira' }) },
}));
vi.mock('@/services/user-data-api', async (original) => ({
  ...(await original<object>()),
  userDataApi: {
    getCampaign: async () => ({ id: 'camp-1', name: 'Lantern' }),
    getSession: vi.fn(),
    listSessions: vi.fn(),
    createSession: vi.fn(),
    reportClientFailure: vi.fn(),
  },
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/hooks/use-starter-campaigns', () => ({
  useStarterCampaigns: () => ({ campaigns: [], isLoading: false }),
}));
vi.mock('../game-content', () => ({
  GameLoadingOverlay: () => <p>Loading</p>,
  GameLayout: () => <p>The game</p>,
}));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const open = (session: string, hero = 'hero-1'): void => {
  render(
    <MemoryRouter initialEntries={[`/game/camp-1?character=${hero}&session=${session}`]}>
      <Routes>
        <Route path="/game/:id" element={<GameContent />} />
        <Route
          path="/app"
          element={<Link to="/game/camp-1?character=hero-2&session=other">Continue</Link>}
        />
      </Routes>
    </MemoryRouter>,
  );
};
const notFound = new UserDataApiRequestError('Not found (404)', 404, { error: 'Not found' });

beforeEach(() => vi.clearAllMocks());

test('a deleted session: the page says so and gives a way on, with no Retry', async () => {
  vi.mocked(userDataApi.getSession).mockRejectedValue(notFound);
  vi.mocked(userDataApi.listSessions).mockResolvedValue([]);
  open('deleted');
  expect(await screen.findByText('This story is not here any more')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Your adventures' })).toHaveAttribute('href', '/app');
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  // #1669: it never starts another story in its place.
  expect(userDataApi.createSession).not.toHaveBeenCalled();
});

test('a session of another hero: the same page, and the right link opens it after that', async () => {
  vi.mocked(userDataApi.getSession).mockResolvedValue({
    id: 'other',
    campaign_id: 'camp-1',
    character_id: 'hero-2',
  });
  open('other');
  expect(await screen.findByText('This story is not here any more')).toBeVisible();

  fireEvent.click(screen.getByRole('link', { name: 'Your adventures' }));
  fireEvent.click(await screen.findByRole('link', { name: 'Continue' }));
  await waitFor(() => expect(userDataApi.getSession).toHaveBeenCalledTimes(2));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  expect(screen.queryByText('This story is not here any more')).toBeNull();
  expect(screen.queryByText('Loading')).toBeNull();
});

test('a server that fails: Retry, and a way back', async () => {
  vi.mocked(userDataApi.getSession).mockRejectedValue(notFound);
  vi.mocked(userDataApi.listSessions).mockRejectedValue(
    new UserDataApiRequestError('Internal Server Error (500)', 500, {}),
  );
  open('unknown');
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeVisible();
  expect(screen.getByText('We could not load your game session. Please try again.')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Back to your adventures' })).toHaveAttribute(
    'href',
    '/app',
  );
});
