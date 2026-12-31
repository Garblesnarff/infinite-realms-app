/**
 * #1953 item 4 (Hark, Retest 12-06): after "I look around" at Base Camp Alpha, the newest DM
 * reply's scene image was labelled "The Wind-Tunnels", the last place the prose named.
 * #2135: in a game session the newest DM message shows the art of the hero's known place or
 * none, and an older one keeps what it showed. Outside a session the band works as before.
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DMMessage } from '../DMMessage';

import type { StoryMapPayload } from '../../../story-map/useStoryMap';

import { CampaignAssetsProvider } from '@/contexts/CampaignAssetsContext';
import {
  resetStoryMapState,
  setSessionStoryMapCampaign,
} from '@/features/game-session/components/story-map/story-map-state';
import {
  refreshStoryMap,
  resetStoryMapCache,
} from '@/features/game-session/components/story-map/useStoryMap';
import { fetchWithAuth } from '@/infrastructure/api/rest-client';

const setSceneBackground = vi.hoisted(() => vi.fn());
vi.mock('@/contexts/SceneBackgroundContext', () => ({
  useSceneBackground: () => ({
    currentBackgroundUrl: null,
    currentAssetName: null,
    currentAssetType: null,
    lastSceneArtUrl: null,
    lastSceneArtName: null,
    setSceneBackground,
    isTransitioning: false,
  }),
}));
vi.mock('../MessageAssetDisplay', () => ({ MessageAssetDisplay: () => null }));
vi.mock('../MessageVoicePlayer', () => ({ MessageVoicePlayer: () => null }));
vi.mock('@/infrastructure/api/rest-client', () => ({ fetchWithAuth: vi.fn() }));

// The campaign-assets loader runs for real on these rows (key = generateAssetKey(name)).
// The Drop is a map place whose campaign_chunks row has no image_url, so the band has to
// pass over it (#1964 item 6). The loader drops such a row: the live query filters
// `metadata->image_url is null` (use-campaign-assets.ts:81), and the mapping keeps only rows
// with an image (:112). This mock ignores the query filter, so the mapping is what drops it.
const abyssalLocationRows = [
  { entity_name: 'Base Camp Alpha', chunk_type: 'location', metadata: { image_url: 'camp.png' } },
  {
    entity_name: 'The Wind-Tunnels',
    chunk_type: 'location',
    metadata: { image_url: 'tunnels.png' },
  },
  { entity_name: 'The Drop', chunk_type: 'location', metadata: { summary: 'A sheer shaft.' } },
  {
    entity_name: 'The Fossil Wall',
    chunk_type: 'location',
    metadata: { image_url: 'fossil.png' },
  },
];

function queryResult<T>(result: T): unknown {
  const chain = {
    select: () => chain,
    eq: () => chain,
    not: () => chain,
    single: () => Promise.resolve(result),
    then: (resolve: (value: T) => unknown, reject: (reason: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject),
  };
  return chain;
}

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: (table: string) =>
      table === 'campaign_chunks'
        ? queryResult({ data: abyssalLocationRows, error: null })
        : queryResult({
            data: { title: 'Abyssal Descent', cover_image_url: null, banner_image_url: null },
            error: null,
          }),
  },
}));
vi.mock('@/services/user-data-api', () => ({
  userDataApi: { listStarterCharacterTemplates: async () => [] },
}));

const CAMPAIGN = 'campaign-1953';
const HERO = '3a9b7c1d-5e2f-4a8b-9c0d-1e2f3a4b5c6d';

/** GET /v1/story-map: the hero stands at `currentPlaceKey`. */
function mapAt(currentPlaceKey: string): StoryMapPayload {
  const place = (key: string, name: string, x: number): StoryMapPayload['places'][number] => ({
    key,
    name,
    zoneKey: 'the-throat-of-basalt',
    x,
    y: 0.5,
    state: 'visited',
    current: key === currentPlaceKey,
    summary: null,
    imageUrl: null,
  });
  return {
    campaignId: CAMPAIGN,
    available: true,
    currentPlaceKey,
    zones: [{ key: 'the-throat-of-basalt', name: 'The Throat of Basalt' }],
    places: [
      place('base-camp-alpha', 'Base Camp Alpha', 0.2),
      place('the-drop', 'The Drop', 0.5),
      place('the-wind-tunnels', 'The Wind-Tunnels', 0.8),
      place('the-fossil-wall', 'The Fossil Wall', 0.9),
    ],
    edges: [],
  };
}

let heroAt = 'base-camp-alpha';

/** Hark's reply: it looks around the camp and names the tunnels last. */
const lookAround =
  'You scan the camp: tents, a cold winch, and past it the dark mouth of The Wind-Tunnels.';

const dm = (id: string, text: string, isLatestDmMessage: boolean): JSX.Element => (
  <DMMessage
    key={id}
    message={{ id, sender: 'dm', text }}
    messageId={id}
    isFirstInGroup
    isLastInGroup
    isLatestDmMessage={isLatestDmMessage}
    displayContent={text}
    isExpanded={false}
    onToggleExpanded={vi.fn()}
    isGeneratingImage={false}
    onGenerateImage={vi.fn()}
  />
);

const scene = (children: React.ReactNode): JSX.Element => (
  <CampaignAssetsProvider starterCampaignId="abyssal-descent">{children}</CampaignAssetsProvider>
);

const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

beforeEach(() => {
  heroAt = 'base-camp-alpha';
  setSceneBackground.mockClear();
  vi.mocked(fetchWithAuth).mockImplementation(
    async () =>
      new Response(JSON.stringify(mapAt(heroAt)), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
  );
});

afterEach(() => {
  resetStoryMapState();
  resetStoryMapCache();
  vi.mocked(fetchWithAuth).mockReset();
});

describe('#1953 item 4: the newest scene band follows the hero on the story map', () => {
  it('a reply that names another place, while the hero is at Base Camp Alpha, shows Base Camp Alpha', async () => {
    act(() => setSessionStoryMapCampaign(CAMPAIGN, HERO));
    render(scene(dm('dm-look', lookAround, true)));
    await waitFor(() =>
      expect(screen.getByRole('img', { name: 'Base Camp Alpha' })).toHaveAttribute(
        'src',
        'camp.png',
      ),
    );
    expect(screen.queryByRole('img', { name: 'The Wind-Tunnels' })).not.toBeInTheDocument();
    expect(fetchWithAuth).toHaveBeenCalledWith(`/v1/story-map/${CAMPAIGN}?character=${HERO}`);
  });

  it('#2135: a tag for another place does not replace the map place', async () => {
    act(() => setSessionStoryMapCampaign(CAMPAIGN, HERO));
    render(scene(dm('dm-tag', `${lookAround} [ASSET:location:the-wind-tunnels]`, true)));
    await waitFor(() =>
      expect(screen.getByRole('img', { name: 'Base Camp Alpha' })).toHaveAttribute(
        'src',
        'camp.png',
      ),
    );
    await settle();
    expect(screen.queryByRole('img', { name: 'The Wind-Tunnels' })).not.toBeInTheDocument();
  });

  it('with no story map, the band is what it was: the place named last in the prose', async () => {
    render(scene(dm('dm-no-map', lookAround, true)));
    await waitFor(() =>
      expect(screen.getByRole('img', { name: 'The Wind-Tunnels' })).toHaveAttribute(
        'src',
        'tunnels.png',
      ),
    );
    expect(fetchWithAuth).not.toHaveBeenCalled();
  });

  it('#2135: a map place with no art shows no picture, not another place', async () => {
    heroAt = 'the-drop';
    act(() => setSessionStoryMapCampaign(CAMPAIGN, HERO));
    render(scene(dm('dm-drop', `${lookAround} [ASSET:location:the-wind-tunnels]`, true)));
    await waitFor(() =>
      expect(fetchWithAuth).toHaveBeenCalledWith(`/v1/story-map/${CAMPAIGN}?character=${HERO}`),
    );
    await settle();
    await waitFor(() => expect(setSceneBackground).toHaveBeenLastCalledWith(null, null, null));
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it.each([
    ['fails', () => Promise.resolve(new Response('{}', { status: 500 }))],
    [
      'has no rows',
      () =>
        Promise.resolve(
          new Response(
            JSON.stringify({ ...mapAt(''), available: false, unavailableReason: 'no_map_rows' }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        ),
    ],
  ])('#2135: when the map read %s, a named place shows no picture', async (_label, answer) => {
    vi.mocked(fetchWithAuth).mockImplementation(answer);
    act(() => setSessionStoryMapCampaign(CAMPAIGN, HERO));
    render(scene(dm('dm-none', `${lookAround} [ASSET:location:the-wind-tunnels]`, true)));
    await waitFor(() => expect(setSceneBackground).toHaveBeenLastCalledWith(null, null, null));
    await settle();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('#2135: an older reply keeps the art it had while it was the newest', async () => {
    act(() => setSessionStoryMapCampaign(CAMPAIGN, HERO));
    const view = render(scene(dm('dm-kept', lookAround, true)));
    await waitFor(() =>
      expect(screen.getByRole('img', { name: 'Base Camp Alpha' })).toBeInTheDocument(),
    );
    // The picture is on the page before the effect that sets the background has run. On a busy
    // machine that call came after the clear below and was taken for one by the older reply.
    await waitFor(() =>
      expect(setSceneBackground).toHaveBeenLastCalledWith(
        'camp.png',
        'Base Camp Alpha',
        'location',
      ),
    );
    setSceneBackground.mockClear();

    view.rerender(scene(dm('dm-kept', lookAround, false)));
    await settle();
    expect(screen.getByRole('img', { name: 'Base Camp Alpha' })).toHaveAttribute('src', 'camp.png');
    expect(screen.queryByRole('img', { name: 'The Wind-Tunnels' })).not.toBeInTheDocument();
    expect(setSceneBackground).not.toHaveBeenCalled();
  });

  it('a map that arrives after mount moves the band to the hero, with no old label left', async () => {
    // GameMainContent sets the session map in an effect, after the chat below it has mounted.
    render(scene(dm('dm-late', lookAround, true)));
    await waitFor(() =>
      expect(screen.getByRole('img', { name: 'The Wind-Tunnels' })).toBeInTheDocument(),
    );

    act(() => setSessionStoryMapCampaign(CAMPAIGN, HERO));
    await waitFor(() =>
      expect(screen.getByRole('img', { name: 'Base Camp Alpha' })).toHaveAttribute(
        'src',
        'camp.png',
      ),
    );
    expect(screen.queryByRole('img', { name: 'The Wind-Tunnels' })).not.toBeInTheDocument();
    expect(screen.queryByText('The Wind-Tunnels')).not.toBeInTheDocument();
  });

  it('a story-map refresh after the hero moves shows the new place, not the old label', async () => {
    act(() => setSessionStoryMapCampaign(CAMPAIGN, HERO));
    render(scene(dm('dm-move', lookAround, true)));
    await waitFor(() =>
      expect(screen.getByRole('img', { name: 'Base Camp Alpha' })).toBeInTheDocument(),
    );
    const requestsBefore = vi.mocked(fetchWithAuth).mock.calls.length;

    // The turn moved the hero; the DM reply (or the settled DM call, #1877) refreshes the map.
    heroAt = 'the-fossil-wall';
    act(() => refreshStoryMap(CAMPAIGN));
    await waitFor(() =>
      expect(vi.mocked(fetchWithAuth).mock.calls.length).toBeGreaterThan(requestsBefore),
    );
    await waitFor(() =>
      expect(screen.getByRole('img', { name: 'The Fossil Wall' })).toHaveAttribute(
        'src',
        'fossil.png',
      ),
    );
    expect(screen.queryByRole('img', { name: 'Base Camp Alpha' })).not.toBeInTheDocument();
    expect(screen.queryByText('Base Camp Alpha')).not.toBeInTheDocument();
  });

  it('#2135: while the map is still loading, the reply shows nothing and clears nothing', async () => {
    let answer: (response: Response) => void = () => {};
    vi.mocked(fetchWithAuth).mockImplementation(
      () => new Promise<Response>((resolve) => (answer = resolve)),
    );
    act(() => setSessionStoryMapCampaign(CAMPAIGN, HERO));
    setSceneBackground.mockClear();
    render(scene(dm('dm-loading', `${lookAround} [ASSET:location:the-wind-tunnels]`, true)));
    await waitFor(() => expect(fetchWithAuth).toHaveBeenCalled());
    await settle();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(setSceneBackground).not.toHaveBeenCalled();

    await act(async () => {
      answer(new Response(JSON.stringify(mapAt('base-camp-alpha')), { status: 200 }));
    });
    await waitFor(() =>
      expect(screen.getByRole('img', { name: 'Base Camp Alpha' })).toHaveAttribute(
        'src',
        'camp.png',
      ),
    );
  });

  it('#2135: an older reply that was never the newest shows no picture and sets none', async () => {
    act(() => setSessionStoryMapCampaign(CAMPAIGN, HERO));
    setSceneBackground.mockClear();
    render(scene(dm('dm-old', lookAround, false)));
    await settle();
    await settle();
    expect(fetchWithAuth).not.toHaveBeenCalled();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(setSceneBackground).not.toHaveBeenCalled();
  });
});
