import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type FinishedOneShotIds,
  finishedOneShotContext,
  finishedOneShotListRow,
} from '../../../shared/test-fixtures/finished-one-shot-playthrough';

vi.mock('@/lib/auth-gate', () => ({ waitForAuth: vi.fn() }));
vi.mock('@/services/auth/TokenService', () => ({
  getAuthHeaders: vi.fn(() => ({ Authorization: 'Bearer access-token' })),
  loadCachedSession: vi.fn(),
}));

import { waitForAuth } from '@/lib/auth-gate';
import {
  buildSavedPlaythroughs,
  loadPlaythroughSessions,
  withoutFinishedOneShots,
} from '@/pages/saved-playthroughs';
import { loadCachedSession } from '@/services/auth/TokenService';

/**
 * #2015 (AGENTS §4, #2286 pattern): the premade start's decision over the real route bodies.
 * The real loadPlaythroughSessions, buildSavedPlaythroughs, withoutFinishedOneShots and
 * userDataApi run; only fetch is stubbed, with the shared fixture the real-DB suite pins to the
 * real routes. A hero whose latest session finished the one-shot leaves no playthrough to continue.
 */
describe('premade start after a finished one-shot (#2015)', () => {
  const ids: FinishedOneShotIds = {
    sessionId: 'sess-finished',
    characterId: 'char-first',
    campaignId: 'camp-1',
    starterCampaignId: 'starter-1',
    templateId: 'tpl-1',
  };
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(waitForAuth).mockResolvedValue(undefined);
    vi.mocked(loadCachedSession).mockReturnValue({ access_token: 'access-token' } as never);
    fetchMock.mockImplementation(async (url: string) => {
      const path = String(url);
      const body = path.includes(`/v1/sessions/${ids.sessionId}/context`)
        ? finishedOneShotContext(ids)
        : [finishedOneShotListRow(ids)];
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
  });

  it('drops the finished playthrough, so the start seeds a new copy', async () => {
    const sessions = await loadPlaythroughSessions(ids.campaignId);
    const saved = buildSavedPlaythroughs({
      sessions,
      characters: [],
      starterCampaignId: ids.starterCampaignId,
      starterTemplateId: ids.templateId,
      heroName: 'Dulce',
      campaignId: ids.campaignId,
    });
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ characterId: ids.characterId, finished: true });

    expect(await withoutFinishedOneShots(saved)).toEqual([]);
    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).endsWith(`/v1/sessions/${ids.sessionId}/context`),
      ),
    ).toBe(true);
  });
});
