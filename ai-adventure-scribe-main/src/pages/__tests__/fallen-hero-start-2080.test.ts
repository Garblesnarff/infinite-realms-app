import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type FallenHeroIds,
  fallenHeroListRow,
  type HeroSessionStatus,
  type HeroVitalState,
  heroSessionContext,
} from '../../../shared/test-fixtures/fallen-hero-playthrough';

vi.mock('@/lib/auth-gate', () => ({ waitForAuth: vi.fn() }));
vi.mock('@/services/auth/TokenService', () => ({
  getAuthHeaders: vi.fn(() => ({ Authorization: 'Bearer access-token' })),
  loadCachedSession: vi.fn(),
}));

import { waitForAuth } from '@/lib/auth-gate';
import {
  buildSavedPlaythroughs,
  loadPlaythroughSessions,
  type SavedPlaythrough,
  startablePlaythroughs,
} from '@/pages/saved-playthroughs';
import { loadCachedSession } from '@/services/auth/TokenService';

/**
 * #2080 (AGENTS §4, #2286 pattern): the premade start's decision over the real route bodies.
 * The real loadPlaythroughSessions, buildSavedPlaythroughs, startablePlaythroughs and userDataApi
 * run; only fetch is stubbed, with the shared fixture the real-DB suite pins to the real routes.
 * A hero who died has no game to continue, whether its session is still active or was ended later.
 */
describe('premade start after the hero died (#2080)', () => {
  const ids: FallenHeroIds = {
    sessionId: 'sess-fallen',
    characterId: 'char-fallen',
    campaignId: 'camp-1',
    starterCampaignId: 'starter-1',
    templateId: 'tpl-1',
  };
  const fetchMock = vi.fn();

  const serve = (status: HeroSessionStatus, vitalState: HeroVitalState): void => {
    fetchMock.mockImplementation(async (url: string) => {
      const path = String(url);
      const body = path.includes(`/v1/sessions/${ids.sessionId}/context`)
        ? heroSessionContext(ids, status, vitalState)
        : [fallenHeroListRow(ids, status)];
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
  };

  const savedRows = async (): Promise<SavedPlaythrough[]> =>
    buildSavedPlaythroughs({
      sessions: await loadPlaythroughSessions(ids.campaignId),
      characters: [],
      starterCampaignId: ids.starterCampaignId,
      starterTemplateId: ids.templateId,
      heroName: 'Dulce',
      campaignId: ids.campaignId,
    });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(waitForAuth).mockResolvedValue(undefined);
    vi.mocked(loadCachedSession).mockReturnValue({ access_token: 'access-token' } as never);
  });

  it.each(['active', 'completed'] as const)(
    'drops a fallen hero whose latest session is %s, so the start seeds a new copy',
    async (status) => {
      serve(status, 'dead');
      const saved = await savedRows();
      expect(saved).toHaveLength(1);
      expect(saved[0]).toMatchObject({
        characterId: ids.characterId,
        latestSessionId: ids.sessionId,
      });

      expect(await startablePlaythroughs(saved)).toEqual([]);
      expect(
        fetchMock.mock.calls.some(([url]) =>
          String(url).endsWith(`/v1/sessions/${ids.sessionId}/context`),
        ),
      ).toBe(true);
    },
  );

  it('keeps a hero who is alive, so an ordinary replay still continues', async () => {
    serve('active', 'standing');
    const saved = await savedRows();
    expect(await startablePlaythroughs(saved)).toEqual(saved);
  });

  it('keeps a hero who is dying (death saves running, not dead): the game is still theirs to continue', async () => {
    serve('active', 'dying');
    const saved = await savedRows();
    expect(saved).toHaveLength(1);
    expect(await startablePlaythroughs(saved)).toEqual(saved);
    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).endsWith(`/v1/sessions/${ids.sessionId}/context`),
      ),
    ).toBe(true);
  });

  it("asks for every hero's context at once, keeps the living in their order, and still fails closed", async () => {
    const heroes = ['a', 'b', 'c'].map((tag) => ({
      ...ids,
      sessionId: `sess-${tag}`,
      characterId: `char-${tag}`,
    }));
    const vitals: Record<string, HeroVitalState> = {
      'sess-a': 'standing',
      'sess-b': 'dead',
      'sess-c': 'dying',
    };
    const releases: Array<() => void> = [];
    const requested: string[] = [];
    fetchMock.mockImplementation(async (url: string) => {
      const sessionId = String(url).match(/\/v1\/sessions\/([^/]+)\/context$/)?.[1];
      if (!sessionId) return new Response('[]', { status: 200 });
      requested.push(sessionId);
      await new Promise<void>((resolve) => releases.push(resolve));
      return new Response(JSON.stringify(heroSessionContext(ids, 'active', vitals[sessionId])), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const rows = buildSavedPlaythroughs({
      sessions: heroes.map((hero, index) => ({
        ...fallenHeroListRow(hero, 'active'),
        session_number: index + 1,
      })),
      characters: [],
      starterCampaignId: ids.starterCampaignId,
      starterTemplateId: ids.templateId,
      heroName: 'Dulce',
      campaignId: ids.campaignId,
    } as Parameters<typeof buildSavedPlaythroughs>[0]);
    expect(rows.map((row) => row.latestSessionId).sort()).toEqual(['sess-a', 'sess-b', 'sess-c']);

    const pending = startablePlaythroughs(rows);
    // No read has been answered yet; a sequential loop would have asked for one.
    await vi.waitFor(() => expect(requested.sort()).toEqual(['sess-a', 'sess-b', 'sess-c']));
    releases.forEach((release) => release());
    const startable = await pending;
    expect(startable.map((row) => row.latestSessionId)).toEqual(
      rows.map((row) => row.latestSessionId).filter((id) => id !== 'sess-b'),
    );

    // One failed read among the concurrent ones still rejects the whole start.
    fetchMock.mockImplementation(async (url: string) =>
      String(url).endsWith('/sess-b/context')
        ? new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } })
        : new Response(JSON.stringify(heroSessionContext(ids, 'active', 'standing')), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
    );
    await expect(startablePlaythroughs(rows)).rejects.toThrow();
  });

  it('fails closed when the session context cannot be read', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      String(url).includes('/context')
        ? new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } })
        : new Response(JSON.stringify([fallenHeroListRow(ids, 'active')]), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
    );
    await expect(startablePlaythroughs(await savedRows())).rejects.toThrow();
  });
});
