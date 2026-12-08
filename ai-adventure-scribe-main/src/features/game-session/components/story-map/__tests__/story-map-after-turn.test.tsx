/**
 * #1877 (reopened 12-06): the server writes the DM's place after the whole reply is generated
 * (llm.ts: applyStoryMapPlace, then the `done` event), but a streamed reply shows its first
 * words, and GameMainContent's DM-reply refresh fires, before that. The map must end on the
 * place the server wrote, whichever of the two events comes first, on a turn with no roll and
 * on a turn with a roll (two DM calls: the declaration, then the result).
 */
import { act, renderHook, waitFor, type RenderHookResult } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { jsonResponse } from './story-map-response';
import {
  refreshStoryMap,
  resetStoryMapCache,
  useStoryMap,
  type StoryMapPayload,
} from '../useStoryMap';

import { fetchWithAuth } from '@/infrastructure/api/rest-client';
import { trackDmWait } from '@/services/ai/dm-wait';

vi.mock('@/infrastructure/api/rest-client', () => ({ fetchWithAuth: vi.fn() }));

const CAMPAIGN = 'camp-1877';

const place = (
  key: string,
  name: string,
  x: number,
): Omit<StoryMapPayload['places'][number], 'current'> => ({
  key,
  name,
  zoneKey: 'the-upper-reach',
  x,
  y: 0.5,
  state: 'visited' as const,
  summary: null,
  imageUrl: null,
});

/** What GET /v1/story-map answers while the player stands at `currentPlaceKey`. */
const payloadAt = (currentPlaceKey: string): StoryMapPayload => ({
  campaignId: CAMPAIGN,
  available: true,
  currentPlaceKey,
  zones: [{ key: 'the-upper-reach', name: 'The Upper Reach' }],
  places: [
    place('the-drop', 'The Drop', 0.2),
    place('base-camp-alpha', 'Base Camp Alpha', 0.8),
  ].map((p) => ({ ...p, current: p.key === currentPlaceKey })),
  edges: [],
});

/** The server's stored current place. The fetch mock reads it on every request. */
let serverPlace = 'the-drop';

/** One DM call as AIService.chatWithDM makes it: tracked until the server's turn is done. */
function startDmCall(): () => Promise<void> {
  let finish!: () => void;
  const call = trackDmWait(new Promise<void>((resolve) => (finish = resolve)));
  return async () => {
    await act(async () => {
      finish();
      await call;
    });
  };
}

/** GameMainContent's refresh when a new DM message id appears (the first streamed words). */
const replyShows = (): void => act(() => refreshStoryMap(CAMPAIGN));

/** The server's applyStoryMapPlace for this turn. */
const serverWritesPlace = (key: string): void => {
  serverPlace = key;
};

async function renderMapAtTheDrop(): Promise<
  RenderHookResult<ReturnType<typeof useStoryMap>, unknown>
> {
  const map = renderHook(() => useStoryMap(CAMPAIGN));
  await waitFor(() => expect(map.result.current.view?.current?.name).toBe('The Drop'));
  return map;
}

beforeEach(() => {
  serverPlace = 'the-drop';
  vi.mocked(fetchWithAuth).mockImplementation(async () => jsonResponse(payloadAt(serverPlace)));
});

afterEach(() => {
  resetStoryMapCache();
  vi.mocked(fetchWithAuth).mockReset();
});

describe('#1877: the map follows the place the turn wrote', () => {
  it('no roll: the reply shows first, then the server writes the place', async () => {
    const map = await renderMapAtTheDrop();
    const settle = startDmCall();

    replyShows();
    await waitFor(() => expect(fetchWithAuth).toHaveBeenCalledTimes(2));
    expect(map.result.current.view?.current?.name).toBe('The Drop');

    serverWritesPlace('base-camp-alpha');
    await settle();

    await waitFor(() => expect(map.result.current.view?.current?.name).toBe('Base Camp Alpha'));
  });

  it('no roll: the server writes the place first, then the reply shows', async () => {
    const map = await renderMapAtTheDrop();
    const settle = startDmCall();

    serverWritesPlace('base-camp-alpha');
    await settle();
    replyShows();

    await waitFor(() => expect(map.result.current.view?.current?.name).toBe('Base Camp Alpha'));
  });

  it('roll: the result reply shows first, then the server writes the place', async () => {
    const map = await renderMapAtTheDrop();

    // The declaration asks for a roll; the server writes no place on that call.
    const settleDeclaration = startDmCall();
    replyShows();
    await settleDeclaration();
    await waitFor(() => expect(map.result.current.status).toBe('ready'));
    expect(map.result.current.view?.current?.name).toBe('The Drop');

    // The result call narrates the outcome and moves the player.
    const settleResult = startDmCall();
    replyShows();
    serverWritesPlace('base-camp-alpha');
    await settleResult();

    await waitFor(() => expect(map.result.current.view?.current?.name).toBe('Base Camp Alpha'));
  });

  it('roll: the server writes the place first, then the result reply shows', async () => {
    const map = await renderMapAtTheDrop();

    const settleDeclaration = startDmCall();
    await settleDeclaration();
    replyShows();

    const settleResult = startDmCall();
    serverWritesPlace('base-camp-alpha');
    await settleResult();
    replyShows();

    await waitFor(() => expect(map.result.current.view?.current?.name).toBe('Base Camp Alpha'));
  });

  it('a rejected DM call loads the map again, and the caller still gets the rejection', async () => {
    // The stream can fail after the server wrote the place (a dropped connection after
    // applyStoryMapPlace, before `done`), so a rejected call refreshes the map too.
    const map = await renderMapAtTheDrop();
    let fail!: (reason: Error) => void;
    const call = trackDmWait(new Promise<void>((_, reject) => (fail = reject)));

    replyShows();
    await waitFor(() => expect(fetchWithAuth).toHaveBeenCalledTimes(2));
    serverWritesPlace('base-camp-alpha');
    const outcome = call.then(
      () => 'resolved',
      (error: Error) => error.message,
    );
    await act(async () => {
      fail(new Error('stream dropped'));
      await outcome;
    });

    await expect(outcome).resolves.toBe('stream dropped');
    await waitFor(() => expect(fetchWithAuth).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(map.result.current.view?.current?.name).toBe('Base Camp Alpha'));
  });

  it('a settled DM call loads a map no hook has open again on the next open', async () => {
    const first = await renderMapAtTheDrop();
    first.unmount();

    const settle = startDmCall();
    serverWritesPlace('base-camp-alpha');
    await settle();

    const reopened = renderHook(() => useStoryMap(CAMPAIGN));
    await waitFor(() =>
      expect(reopened.result.current.view?.current?.name).toBe('Base Camp Alpha'),
    );
  });
});
