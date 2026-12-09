/**
 * #1953 item 4 (Hark, Retest 12-06): after "I look around" at Base Camp Alpha, the newest DM
 * reply's scene image was labelled "The Wind-Tunnels", the last place the prose named. For the
 * newest DM message the band's order is: an explicit tag, the hero's current place on the
 * story map, the context location, the place named last in the prose, the last image. A step
 * with no image passes to the next. A campaign with no story map works as before.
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
import { resetStoryMapCache } from '@/features/game-session/components/story-map/useStoryMap';
import { fetchWithAuth } from '@/infrastructure/api/rest-client';

vi.mock('@/contexts/SceneBackgroundContext', () => ({
  useSceneBackground: () => ({
    currentBackgroundUrl: null,
    currentAssetName: null,
    currentAssetType: null,
    lastSceneArtUrl: null,
    lastSceneArtName: null,
    setSceneBackground: vi.fn(),
    isTransitioning: false,
  }),
}));
vi.mock('../MessageAssetDisplay', () => ({ MessageAssetDisplay: () => null }));
vi.mock('../MessageVoicePlayer', () => ({ MessageVoicePlayer: () => null }));
vi.mock('@/infrastructure/api/rest-client', () => ({ fetchWithAuth: vi.fn() }));

// The campaign-assets loader runs for real on these rows (key = generateAssetKey(name)).
// The Drop is a map place with no art, so the band has to pass over it.
const abyssalLocationRows = [
  { entity_name: 'Base Camp Alpha', chunk_type: 'location', metadata: { image_url: 'camp.png' } },
  {
    entity_name: 'The Wind-Tunnels',
    chunk_type: 'location',
    metadata: { image_url: 'tunnels.png' },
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

  it('an explicit tag in the reply still wins over the map place', async () => {
    act(() => setSessionStoryMapCampaign(CAMPAIGN, HERO));
    render(scene(dm('dm-tag', `${lookAround} [ASSET:location:the-wind-tunnels]`, true)));
    await settle();
    await waitFor(() =>
      expect(screen.getByRole('img', { name: 'The Wind-Tunnels' })).toHaveAttribute(
        'src',
        'tunnels.png',
      ),
    );
    expect(screen.queryByRole('img', { name: 'Base Camp Alpha' })).not.toBeInTheDocument();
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

  it('a map place with no image passes to the next step, so the band is not emptied', async () => {
    heroAt = 'the-drop';
    act(() => setSessionStoryMapCampaign(CAMPAIGN, HERO));
    render(scene(dm('dm-drop', lookAround, true)));
    await waitFor(() => expect(fetchWithAuth).toHaveBeenCalled());
    await settle();
    await waitFor(() =>
      expect(screen.getByRole('img', { name: 'The Wind-Tunnels' })).toHaveAttribute(
        'src',
        'tunnels.png',
      ),
    );
  });

  it('an older DM message keeps the art it named and asks for no map', async () => {
    act(() => setSessionStoryMapCampaign(CAMPAIGN, HERO));
    render(scene(dm('dm-old', lookAround, false)));
    await waitFor(() =>
      expect(screen.getByRole('img', { name: 'The Wind-Tunnels' })).toHaveAttribute(
        'src',
        'tunnels.png',
      ),
    );
    await settle();
    expect(fetchWithAuth).not.toHaveBeenCalled();
    expect(screen.queryByRole('img', { name: 'Base Camp Alpha' })).not.toBeInTheDocument();
  });
});
