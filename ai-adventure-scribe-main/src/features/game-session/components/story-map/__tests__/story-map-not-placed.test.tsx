/**
 * #2018 (Hark Retest Y): a map that exists but where the hero knows no place yet showed a blank
 * parchment, "0 places known". The panel now says why in plain words. The response is the shape
 * the server sends for that state: `available: true`, no current place, no places, no routes.
 */
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { resetStoryMapState } from '../story-map-state';
import { StoryMapPanel } from '../StoryMapPanel';
import { resetStoryMapCache, type StoryMapPayload } from '../useStoryMap';

vi.mock('@/infrastructure/api/rest-client', async (importOriginal) => {
  const notPlaced: StoryMapPayload = {
    campaignId: 'campaign-1',
    available: true,
    currentPlaceKey: null,
    zones: [],
    places: [],
    edges: [],
  };
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    fetchWithAuth: vi.fn(
      async () =>
        new Response(JSON.stringify(notPlaced), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    ),
  };
});

afterEach(() => {
  resetStoryMapState();
  resetStoryMapCache();
});

describe('#2018 StoryMapPanel never shows a blank parchment', () => {
  it.each(['rail', 'sheet'] as const)(
    '%s: no known place says why in plain words',
    async (layout) => {
      render(<StoryMapPanel campaignId="campaign-1" layout={layout} />);
      expect(await screen.findByTestId('story-map-not-placed')).toHaveTextContent(
        'Your hero is not on the map yet.',
      );
      expect(screen.queryByRole('img', { name: /Region map/ })).not.toBeInTheDocument();
    },
  );
});
