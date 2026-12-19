import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type FallenHeroIds,
  fallenHeroListRow,
  type HeroSessionStatus,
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

  const serve = (status: HeroSessionStatus, vitalState: 'dead' | 'standing'): void => {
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
