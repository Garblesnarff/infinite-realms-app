/**
 * #1906: map progress is kept per campaign and hero. One campaign can hold several heroes
 * (CampaignDetailPage lists the saved playthroughs), so the map asks for one hero's places and
 * never hands one hero's map to another.
 */
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FIXTURE_STORY_MAP } from './fixture-graph';
import { jsonResponse, payloadFromGraph } from './story-map-response';
import { resetStoryMapCache, useStoryMap } from '../useStoryMap';

import { fetchWithAuth } from '@/infrastructure/api/rest-client';

vi.mock('@/infrastructure/api/rest-client', () => ({ fetchWithAuth: vi.fn() }));

const CAMPAIGN = 'campaign-1906';
const OLD_HERO = '0b5e1c7a-2f4d-4e8a-9c3b-1a2b3c4d5e6f';
const NEW_HERO = '7d9f0e1a-3b5c-4d6e-8f7a-9b0c1d2e3f4a';

/** The server: each hero stands somewhere else; with no hero, the newest hero's map. */
function answer(path: string): Response {
  const url = new URL(path, 'http://test');
  const hero = url.searchParams.get('character') ?? NEW_HERO;
  const payload = payloadFromGraph(FIXTURE_STORY_MAP, CAMPAIGN);
  const current = hero === OLD_HERO ? payload.places[0] : payload.places[1];
  return jsonResponse({
    ...payload,
    currentPlaceKey: current.key,
    places: payload.places.map((place) => ({ ...place, current: place.key === current.key })),
  });
}

beforeEach(() => {
  vi.mocked(fetchWithAuth).mockImplementation(async (path) => answer(String(path)));
});

afterEach(() => {
  resetStoryMapCache();
  vi.mocked(fetchWithAuth).mockReset();
});

describe("#1906: the story map is one hero's map", () => {
  it('sends the hero as ?character= on the exact path', async () => {
    const map = renderHook(() => useStoryMap(CAMPAIGN, OLD_HERO));
    await waitFor(() => expect(map.result.current.status).toBe('ready'));
    expect(fetchWithAuth).toHaveBeenCalledTimes(1);
    expect(fetchWithAuth).toHaveBeenCalledWith(`/v1/story-map/${CAMPAIGN}?character=${OLD_HERO}`);
  });

  it('two heroes of one campaign get their own request and their own current place', async () => {
    const payload = payloadFromGraph(FIXTURE_STORY_MAP, CAMPAIGN);
    const oldHero = renderHook(() => useStoryMap(CAMPAIGN, OLD_HERO));
    const newHero = renderHook(() => useStoryMap(CAMPAIGN, NEW_HERO));
    await waitFor(() =>
      expect(oldHero.result.current.view?.current?.key).toBe(payload.places[0].key),
    );
    await waitFor(() =>
      expect(newHero.result.current.view?.current?.key).toBe(payload.places[1].key),
    );
    expect(
      vi
        .mocked(fetchWithAuth)
        .mock.calls.map(([url]) => url)
        .sort(),
    ).toEqual(
      [
        `/v1/story-map/${CAMPAIGN}?character=${NEW_HERO}`,
        `/v1/story-map/${CAMPAIGN}?character=${OLD_HERO}`,
      ].sort(),
    );
  });

  it('with no hero, the path has no query, as before', async () => {
    const map = renderHook(() => useStoryMap(CAMPAIGN));
    await waitFor(() => expect(map.result.current.status).toBe('ready'));
    expect(fetchWithAuth).toHaveBeenCalledWith(`/v1/story-map/${CAMPAIGN}`);
  });
});
