import { render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RegionMapOffer } from '../RegionMapOffer';
import { resetStoryMapCache, type StoryMapPayload } from '../useStoryMap';
import { jsonResponse } from './story-map-response';

import { fetchWithAuth } from '@/infrastructure/api/rest-client';

vi.mock('@/infrastructure/api/rest-client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchWithAuth: vi.fn(),
}));

/** What GET /v1/story-map/:campaignId sends when there is no map (story-map-service.ts, #2018). */
const noMap = (
  campaignId: string,
  unavailableReason: StoryMapPayload['unavailableReason'],
): StoryMapPayload => ({
  campaignId,
  available: false,
  unavailableReason,
  currentPlaceKey: null,
  zones: [],
  places: [],
  edges: [],
});

describe('#2018 RegionMapOffer when the campaign has no map', () => {
  beforeEach(() => {
    resetStoryMapCache();
    vi.mocked(fetchWithAuth).mockReset();
  });

  it('a starter campaign whose map was never written says so in plain words', async () => {
    vi.mocked(fetchWithAuth).mockResolvedValue(
      jsonResponse(noMap('jersey', 'no_map_rows')) as never,
    );
    render(<RegionMapOffer campaignId="jersey" fallback={<p>Map unavailable</p>} />);

    expect(await screen.findByText('This adventure has no region map yet.')).toBeInTheDocument();
    expect(screen.queryByText('Map unavailable')).not.toBeInTheDocument();
  });

  it('a player-made campaign keeps the caller fallback', async () => {
    vi.mocked(fetchWithAuth).mockResolvedValue(
      jsonResponse(noMap('own', 'no_starter_campaign')) as never,
    );
    render(<RegionMapOffer campaignId="own" fallback={<p>Map unavailable</p>} />);

    expect(await screen.findByText('Map unavailable')).toBeInTheDocument();
    expect(screen.queryByText('This adventure has no region map yet.')).not.toBeInTheDocument();
  });
});
