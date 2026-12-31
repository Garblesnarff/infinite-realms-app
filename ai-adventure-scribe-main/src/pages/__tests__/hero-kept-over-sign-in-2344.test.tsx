import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import CampaignDetailPage from '../CampaignDetailPage';

import type { RenderResult } from '@testing-library/react';
import type { ReactElement } from 'react';

/**
 * #2344: the hero and the name chosen before sign-in were gone after it. The page, both read hooks,
 * the Supabase client, userDataApi and the seeding are the real ones; only `fetch` is replaced. The
 * tests of #1122 mock both hooks and could not see the render between the two reads.
 */
const auth = vi.hoisted(() => ({ user: null as { id: string } | null }));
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
  useAuth: () => ({ user: auth.user }),
  useOptionalAuth: () => ({ user: auth.user }),
}));

const KEY = 'ir-pending-starter-hero';
const scores = {
  strength: 16,
  dexterity: 12,
  constitution: 14,
  intelligence: 10,
  wisdom: 10,
  charisma: 10,
};
const heroRow = (starter: string, id: string, name: string): Record<string, unknown> => ({
  id,
  starter_campaign_id: starter,
  template_key: id,
  name,
  race: 'Human',
  class: 'Fighter',
  level: 1,
  ability_scores: scores,
  equipment: [],
  skills: [],
  languages: [],
  personality: {},
});
const starterRow = (id: string, slug: string, title: string): Record<string, unknown> => ({
  id,
  slug,
  title,
  genre: [],
  tone: [],
  difficulty: 'medium',
  premise: `The story of ${title}.`,
  is_complete: true,
  is_published: true,
});
const STARTERS = [
  starterRow('s-heir', 'heir', 'The Heir'),
  starterRow('s-feast', 'feast', 'The Feast'),
];

const net = {
  campaignMs: 0,
  heroesMs: 0,
  /** Answers of one adventure that come later than all others. */
  slowSlug: null as string | null,
  campaignStatus: 200,
  heroesStatus: 200,
  createStatus: 200,
  heroes: {} as Record<string, Array<Record<string, unknown>>>,
};
const fetchMock = vi.fn();
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const madeHeroes = (): Array<{ name: string }> =>
  fetchMock.mock.calls
    .filter(([url, init]) => String(url).endsWith('/v1/characters') && init?.method === 'POST')
    .map(([, init]) => JSON.parse(String(init.body)));

function GamePage(): ReactElement {
  return <div>game page {useLocation().search}</div>;
}

const open = (entry: string | { pathname: string; hash: string; state: unknown }): RenderResult =>
  render(
    <HelmetProvider>
      <MemoryRouter initialEntries={[entry]}>
        <Link to="/explore/feast">to the feast</Link>
        <Routes>
          <Route path="/explore/:slug" element={<CampaignDetailPage />} />
          <Route path="/app/game/:campaignId" element={<GamePage />} />
        </Routes>
      </MemoryRouter>
    </HelmetProvider>,
  );
/** What CallbackPage does at the end of a sign-in. */
const comeBack = (slug = 'heir'): RenderResult => {
  auth.user = { id: 'u1' };
  return open({ pathname: `/explore/${slug}`, hash: '#heroes', state: { authReturn: true } });
};

/** Signed out: choose the second hero, type a name, press the button. */
const chooseSignedOut = async (): Promise<void> => {
  auth.user = null;
  const page = open('/explore/heir');
  fireEvent.click(await screen.findByRole('button', { name: 'Choose The Scholar' }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Ilse' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in to play as Ilse' }));
  expect(assigned.at(-1)).toContain('/v1/auth/login?returnTo=%2Fexplore%2Fheir%23heroes');
  page.unmount();
};
const settle = (ms = 80): Promise<void> => act(async () => wait(ms));

const assigned: string[] = [];
const originalLocation = window.location;

describe('#2344 the hero chosen before sign-in', () => {
  beforeEach(() => {
    Object.assign(net, {
      campaignMs: 0,
      heroesMs: 0,
      slowSlug: null,
      campaignStatus: 200,
      heroesStatus: 200,
      createStatus: 200,
      heroes: {
        's-heir': [
          heroRow('s-heir', 'vet', 'The Veteran'),
          heroRow('s-heir', 'sch', 'The Scholar'),
        ],
        's-feast': [heroRow('s-feast', 'guest', 'The Guest')],
      },
    });
    auth.user = null;
    assigned.length = 0;
    window.sessionStorage.clear();
    document.body.classList.add('ir-table-look');
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        ...originalLocation,
        hash: '',
        set href(value: string) {
          assigned.push(value);
        },
      },
    });
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/rest/v1/starter_campaigns')) {
        const slug = /slug=eq\.([^&]+)/.exec(url)?.[1];
        await wait(net.campaignMs + (slug === net.slowSlug ? 60 : 0));
        if (net.campaignStatus !== 200) return json({ message: 'down' }, net.campaignStatus);
        return json(STARTERS.find((row) => row.slug === slug));
      }
      if (url.includes('/v1/starter-character-templates')) {
        const id = /campaign_id=([^&]+)/.exec(url)?.[1] ?? '';
        const slug = STARTERS.find((row) => row.id === id)?.slug;
        await wait(net.heroesMs + (slug === net.slowSlug ? 60 : 0));
        if (net.heroesStatus !== 200) return json({ error: 'down' }, net.heroesStatus);
        return json(net.heroes[id]);
      }
      if (init?.method === 'POST' && url.endsWith('/v1/characters')) {
        if (net.createStatus !== 200) return json({ error: 'down' }, net.createStatus);
        return json({ id: 'char-new' });
      }
      if (init?.method === 'POST') return json({ id: 'camp-new' });
      return json([]);
    });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    document.body.classList.remove('ir-table-look');
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
    vi.unstubAllGlobals();
  });

  it.each([
    [0, 0],
    [0, 40],
    [40, 0],
    [40, 40],
  ])(
    'starts the game with this hero and this name (campaign after %i ms, heroes after %i ms)',
    async (campaignMs, heroesMs) => {
      await chooseSignedOut();
      Object.assign(net, { campaignMs, heroesMs });
      comeBack();

      expect(await screen.findByText(/^game page/)).toHaveTextContent('character=char-new');
      expect(madeHeroes()).toEqual([
        expect.objectContaining({ name: 'Ilse', starter_template_id: 'sch' }),
      ]);
      expect(window.sessionStorage.getItem(KEY)).toBeNull();
    },
  );

  it('makes no second game on a reload after the start', async () => {
    await chooseSignedOut();
    const first = comeBack();
    await screen.findByText(/^game page/);
    first.unmount();

    const again = open('/explore/heir');
    expect(await screen.findByRole('button', { name: /^Play as/ })).toBeEnabled();
    await settle();
    again.unmount();
    // Also a second return finds nothing to start.
    comeBack();
    expect(await screen.findByRole('button', { name: /^Play as/ })).toBeEnabled();
    await settle();
    expect(madeHeroes()).toHaveLength(1);
  });

  it('says so when the chosen hero is not there any more, and starts nothing', async () => {
    await chooseSignedOut();
    net.heroes['s-heir'] = [heroRow('s-heir', 'vet', 'The Veteran')];
    comeBack();

    expect(await screen.findByText(/The hero you chose is not in this adventure/)).toBeVisible();
    await settle();
    expect(madeHeroes()).toHaveLength(0);
    expect(window.sessionStorage.getItem(KEY)).toBeNull();
  });

  it('keeps the choice over a failed read of the heroes, says so, and Try again starts it', async () => {
    await chooseSignedOut();
    net.heroesStatus = 503;
    comeBack();

    expect(await screen.findByText(/^The hero you chose is kept\./)).toBeVisible();
    expect(madeHeroes()).toHaveLength(0);

    net.heroesStatus = 200;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText(/^game page/);
    expect(madeHeroes()).toEqual([expect.objectContaining({ name: 'Ilse' })]);
  });

  it('keeps the choice over a failed read of the adventure', async () => {
    await chooseSignedOut();
    net.campaignStatus = 500;
    comeBack();
    await screen.findByText('Could not load this campaign');

    net.campaignStatus = 200;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText(/^game page/);
    expect(madeHeroes()).toEqual([expect.objectContaining({ name: 'Ilse' })]);
  });

  it('shows the hero and the name again when the start fails', async () => {
    await chooseSignedOut();
    net.createStatus = 500;
    comeBack();

    await screen.findByText('We could not start the adventure.');
    expect(screen.getByRole('button', { name: 'Choose The Scholar' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('textbox')).toHaveValue('Ilse');
    expect(screen.getByRole('button', { name: 'Play as Ilse' })).toBeEnabled();
  });

  it('does not start the choice of days ago', async () => {
    await chooseSignedOut();
    const stored = JSON.parse(window.sessionStorage.getItem(KEY) ?? '{}');
    window.sessionStorage.setItem(
      KEY,
      JSON.stringify({ ...stored, at: Date.now() - 3 * 24 * 60 * 60 * 1000 }),
    );
    comeBack();

    expect(await screen.findByRole('button', { name: 'Play as The Veteran' })).toBeEnabled();
    await settle();
    expect(madeHeroes()).toHaveLength(0);
    expect(window.sessionStorage.getItem(KEY)).toBeNull();
  });

  it('starts nothing in a second adventure that is opened before the first one is read', async () => {
    await chooseSignedOut();
    net.slowSlug = 'heir';
    comeBack();
    fireEvent.click(screen.getByText('to the feast'));

    expect(await screen.findByRole('button', { name: 'Play as The Guest' })).toBeEnabled();
    // The late answers of the first adventure do not replace this one.
    await settle(200);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('The Feast');
    expect(screen.getByRole('button', { name: 'Play as The Guest' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Choose The Scholar' })).not.toBeInTheDocument();
    expect(madeHeroes()).toHaveLength(0);
  });

  it('"Sign in" after an ended sign-in keeps the own hero and the campaign in the address', async () => {
    auth.user = { id: 'u1' };
    net.heroesStatus = 401;
    open('/explore/heir?hero=h1&campaignId=c9');

    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(assigned).toHaveLength(1));
    expect(decodeURIComponent(assigned[0])).toContain(
      'returnTo=/explore/heir?hero=h1&campaignId=c9#heroes',
    );
  });
});
