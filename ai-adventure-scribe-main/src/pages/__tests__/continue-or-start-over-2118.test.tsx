import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type FallenHeroIds,
  fallenHeroListRow,
  type HeroVitalState,
  heroSessionContext,
} from '../../../shared/test-fixtures/fallen-hero-playthrough';
import CampaignDetailPage from '../CampaignDetailPage';

import type { ReactElement } from 'react';

/**
 * #2118: "Play as" asks before it opens a living game. Both entry points run the real userDataApi,
 * saved-playthrough rules, seeding and dialog; only fetch is stubbed, with the #2080 fixture's
 * list row and session context (plus the list row's `updated_at` and `character.name`).
 */
// The card has its own reads and its own test: campaign-page-continue-2402.test.tsx.
vi.mock('@/features/campaign/components/list/ContinueStoryCard', () => ({
  ContinueStoryCard: () => null,
}));
vi.mock('@/lib/auth-gate', () => ({ waitForAuth: vi.fn() }));
vi.mock('@/services/auth/TokenService', () => ({
  getAuthHeaders: vi.fn(() => ({ Authorization: 'Bearer access-token' })),
  loadCachedSession: vi.fn(() => ({ access_token: 'access-token' })),
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1' } }),
  useOptionalAuth: () => ({ user: { id: 'u1' } }),
}));

const template = vi.hoisted(() => ({
  id: 'tpl-1',
  name: 'Bram',
  race: 'Human',
  class: 'Fighter',
  level: 1,
  equipment: [],
  skills: [],
  languages: [],
  personality: {},
}));
const scores = {
  strength: 16,
  dexterity: 12,
  constitution: 14,
  intelligence: 10,
  wisdom: 10,
  charisma: 10,
};

vi.mock('@/hooks/use-starter-campaigns', () => ({
  useStarterCampaign: () => ({
    campaign: {
      id: 'starter-1',
      slug: 'feast',
      title: 'The Eternal Feast',
      genre: [],
      tone: [],
      premise: 'A banquet.',
    },
    isLoading: false,
    error: null,
  }),
}));
vi.mock('@/hooks/use-starter-character-templates', () => ({
  useStarterCharacterTemplates: () => ({
    templates: [{ ...template, starterCampaignId: 'starter-1', abilityScores: scores }],
    isLoading: false,
    error: null,
    retry: vi.fn(),
  }),
}));
vi.mock('@/features/campaign/start-heroes', () => ({
  listStartableHeroRows: async () => [
    { ...template, starter_campaign_id: 'starter-1', ability_scores: scores },
  ],
}));

import CharacterSelectionModal from '@/features/campaign/components/list/character-selection-modal';

const ids: FallenHeroIds = {
  sessionId: 'sess-1',
  characterId: 'char-1',
  campaignId: 'camp-1',
  starterCampaignId: 'starter-1',
  templateId: 'tpl-1',
};

const fetchMock = vi.fn();
const heroPosts = (): unknown[] =>
  fetchMock.mock.calls.filter(
    ([url, init]) => String(url).endsWith('/v1/characters') && init?.method === 'POST',
  );

const listRow = (hero: FallenHeroIds, name: string): Record<string, unknown> => ({
  ...fallenHeroListRow(hero, 'active'),
  updated_at: '2026-12-18T20:00:00.000Z',
  character: { id: hero.characterId, starter_template_id: hero.templateId, name },
});
const otherHero = {
  ...ids,
  sessionId: 'sess-other',
  characterId: 'char-other',
  templateId: 'tpl-2',
};

/** `games` is one vital state per saved copy of the hero. */
const serve = (...games: HeroVitalState[]): void => {
  const copies = games.map((vital, index) => ({
    vital,
    ids: { ...ids, sessionId: `sess-${index + 1}`, characterId: `char-${index + 1}` },
  }));
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const path = String(url);
    const copy = copies.find((entry) => path.includes(`/v1/sessions/${entry.ids.sessionId}/`));
    let body: unknown = [];
    if (init?.method === 'POST') body = { id: 'char-new' };
    else if (copy) body = heroSessionContext(copy.ids, 'active', copy.vital);
    else if (path.includes('/v1/sessions?')) {
      const rows = copies.map((entry) => listRow(entry.ids, 'Bram'));
      // Another hero's game. The picker learns the campaign is a pre-built one from this list.
      body = [...rows, listRow(otherHero, 'Esme')];
    }
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
};

function GameRoute(): ReactElement {
  return <div>game page {useLocation().search}</div>;
}

const entryPoints = [
  {
    entry: 'campaign page',
    open: async (): Promise<HTMLElement> => {
      render(
        <HelmetProvider>
          <MemoryRouter initialEntries={['/explore/feast?campaignId=camp-1']}>
            <Routes>
              <Route path="/explore/:slug" element={<CampaignDetailPage />} />
              <Route path="/app/game/:campaignId" element={<GameRoute />} />
            </Routes>
          </MemoryRouter>
        </HelmetProvider>,
      );
      return screen.getByRole('button', { name: 'Play as Bram' });
    },
  },
  {
    entry: 'campaign picker',
    open: async (): Promise<HTMLElement> => {
      render(
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <MemoryRouter>
            <Routes>
              <Route
                path="/"
                element={
                  <CharacterSelectionModal
                    isOpen
                    onClose={vi.fn()}
                    campaignId="camp-1"
                    campaignName="The Eternal Feast"
                  />
                }
              />
              <Route path="/app/game/:campaignId" element={<GameRoute />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
      return screen.findByRole('button', { name: /^Select character: Bram/ });
    },
  },
];

// A click alone, as in Safari: nothing focuses the control for the app.
const press = (control: HTMLElement): void => {
  fireEvent.click(control);
};
const ask = (): Promise<HTMLElement> =>
  screen.findByRole('dialog', { name: 'Bram has a game in progress' });
const gamePage = (): Promise<HTMLElement> => screen.findByText(/^game page/);

describe.each(entryPoints)('#2118 continue or start over: $entry', ({ open }) => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  it('asks about a living game, and Continue opens it', async () => {
    serve('standing');
    press(await open());
    expect(await ask()).toHaveAccessibleDescription(/You last played on December 18, 2026\./);
    expect(screen.queryByText(/^game page/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Continue your game' }));
    const page = await gamePage();
    expect(page).toHaveTextContent('character=char-1&starterCampaign=starter-1');
    expect(page).not.toHaveTextContent('new=true');
    expect(heroPosts()).toHaveLength(0);
  });

  it('Start new session makes exactly one new game on a double click', async () => {
    serve('standing');
    press(await open());
    await ask();
    const startOver = screen.getByRole('button', { name: 'Start new session' });
    act(() => {
      startOver.click();
      startOver.click();
    });
    expect(await gamePage()).toHaveTextContent(
      'character=char-new&starterCampaign=starter-1&new=true',
    );
    expect(heroPosts()).toHaveLength(1);
    // Nothing is written but the new hero: the old game is left as it was.
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET'),
    ).toHaveLength(1);
  });

  it('moves focus into the dialog; Escape does nothing and gives focus back', async () => {
    serve('standing');
    const opener = await open();
    press(opener);
    await ask();
    const main = screen.getByRole('button', { name: 'Continue your game' });
    await waitFor(() => expect(main).toHaveFocus());

    fireEvent.keyDown(main, { key: 'Escape' });
    await waitFor(() => expect(opener).toHaveFocus());
    expect(
      screen.queryByRole('dialog', { name: 'Bram has a game in progress' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/^game page/)).not.toBeInTheDocument();
    expect(heroPosts()).toHaveLength(0);
  });

  it.each([
    ['no saved game', []],
    ['only a fallen game', ['dead']],
  ] as Array<[string, HeroVitalState[]]>)(
    'starts a new game with no question: %s',
    async (_, games) => {
      serve(...games);
      press(await open());
      expect(await gamePage()).toHaveTextContent('character=char-new');
      expect(
        screen.queryByRole('dialog', { name: 'Bram has a game in progress' }),
      ).not.toBeInTheDocument();
      expect(heroPosts()).toHaveLength(1);
    },
  );

  it.each([
    ['one living game', ['standing'], 'Bram has a game in progress'],
    ['two living games', ['standing', 'standing'], 'Choose a saved playthrough'],
  ] as Array<[string, HeroVitalState[], string]>)(
    'covers the hero cards and scrolls a long list: %s (#2136)',
    async (_, games, name) => {
      serve(...games);
      press(await open());
      const dialog = await screen.findByRole('dialog', { name });
      // Radix puts the backdrop just before the content.
      const backdrop = dialog.previousElementSibling;
      expect(backdrop).toHaveClass('fixed', 'inset-0', 'bg-[rgb(4,7,13)]');
      expect(backdrop).not.toHaveClass('bg-black/80');
      // The character selection window stays open under the question. The backdrop must stand above
      // it, or its hero cards show.
      const layer = (element: Element | null): number =>
        Number(getComputedStyle(element as Element).zIndex);
      for (const other of document.querySelectorAll('[role="dialog"]'))
        if (other !== dialog) expect(layer(backdrop)).toBeGreaterThan(layer(other));
      expect(layer(dialog)).toBeGreaterThan(layer(backdrop));
      expect(dialog).toHaveClass('max-h-dvh', '[overflow-wrap:anywhere]');
      // The choices scroll, not the dialog, so the close button stays in view.
      const scroller = dialog.querySelector('.overflow-y-auto');
      expect(scroller).toHaveClass('min-h-0');
      expect(scroller).not.toContainElement(within(dialog).getByTitle('Close (Esc)'));
      // A saved game's row wraps; on one line it was wider than the dialog, which cut it.
      for (const row of screen.queryAllByRole('button', { name: /^Bram · / }))
        expect(row).toHaveClass('h-auto', 'whitespace-normal');
      expect(screen.queryAllByRole('button', { name: /^Bram · / })).toHaveLength(
        games.length > 1 ? games.length : 0,
      );
    },
  );

  it('offers Start new session beside the picker when two games are living', async () => {
    serve('standing', 'standing');
    press(await open());
    await screen.findByRole('dialog', { name: 'Choose a saved playthrough' });
    fireEvent.click(screen.getByRole('button', { name: 'Start new session' }));
    expect(await gamePage()).toHaveTextContent('character=char-new');
    expect(heroPosts()).toHaveLength(1);
  });
});
