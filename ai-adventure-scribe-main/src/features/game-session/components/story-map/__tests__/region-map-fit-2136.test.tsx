/**
 * #2136 item 4: the region map was "tiny in a large box with micro labels" on production. The
 * left rail draws it 236 px wide, and the map always showed the whole 400-unit region with text
 * in map units, so a label was 5.9 px.
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FIXTURE_STORY_MAP } from './fixture-graph';
import { fitView, FULL_VIEW, MAP_H, MAP_W } from '../region-map-view';
import { RegionMap } from '../RegionMap';
import { deriveStoryMapView, type StoryMapGraph } from '../useStoryMap';

/** What the rail gives the drawing at 1920x959 and at 1280x720. */
const RAIL_PX = 236;

const early: StoryMapGraph = {
  ...FIXTURE_STORY_MAP,
  progress: {
    currentPlaceKey: 'reedhaven',
    places: [
      { key: 'reedhaven', state: 'visited' },
      { key: 'toll-bridge', state: 'known' },
      { key: 'sunken-chapel', state: 'known' },
    ],
    revealedEdges: [],
  },
};

const viewBox = (): number[] =>
  (screen.getByTestId('region-map').getAttribute('viewBox') ?? '').split(' ').map(Number);

afterEach(() => vi.restoreAllMocks());

describe('fitView: the map opens on the places the hero knows', () => {
  it('holds every known place, in the 4:3 frame, and leaves the rest of the region out', () => {
    const places = deriveStoryMapView(early).places;
    const view = fitView(places);
    expect(view.w).toBeLessThan(MAP_W / 2);
    expect(view.w / view.h).toBeCloseTo(MAP_W / MAP_H);
    for (const place of places) {
      expect(place.x * MAP_W).toBeGreaterThan(view.x);
      expect(place.x * MAP_W).toBeLessThan(view.x + view.w);
      expect(place.y * MAP_H).toBeGreaterThan(view.y);
      expect(place.y * MAP_H).toBeLessThan(view.y + view.h);
    }
  });

  it('stays inside the map for one place in a corner', () => {
    const view = fitView([{ x: 0.99, y: 0.01 }]);
    expect(view.x + view.w).toBeLessThanOrEqual(MAP_W);
    expect(view.y).toBeGreaterThanOrEqual(0);
    expect(view.w).toBe(MAP_W / 4);
  });

  it('shows the whole region when the known places reach across it, or when none is known', () => {
    expect(fitView(FIXTURE_STORY_MAP.places)).toEqual(FULL_VIEW);
    expect(fitView([])).toEqual(FULL_VIEW);
  });
});

describe('RegionMap in the rail', () => {
  it('draws every label at 12 px, in the opening view and in the whole region', async () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      width: RAIL_PX,
      height: 177,
    } as DOMRect);
    render(
      <RegionMap view={deriveStoryMapView(early)} selectedKey={null} onSelectPlace={() => {}} />,
    );
    const labels = (): [string, number][] =>
      [...screen.getByTestId('region-map').querySelectorAll(':scope > g > text')].map((text) => [
        text.textContent ?? '',
        Math.round((Number(text.getAttribute('font-size')) * RAIL_PX) / viewBox()[2]),
      ]);
    expect(viewBox()[2]).toBeLessThan(MAP_W / 2);
    expect(labels()).toContainEqual(['Reedhaven', 12]);
    expect(labels().every(([, px]) => px === 12)).toBe(true);

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Show the whole region' }));
    expect(viewBox()).toEqual([0, 0, MAP_W, MAP_H]);
    expect(labels().length).toBeGreaterThan(0);
    expect(labels().every(([, px]) => px === 12)).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Show known places' }));
    expect(viewBox()[2]).toBeLessThan(MAP_W / 2);
  });

  it('follows the story: a new known place widens the view', () => {
    const { rerender } = render(
      <RegionMap view={deriveStoryMapView(early)} selectedKey={null} onSelectPlace={() => {}} />,
    );
    const before = viewBox()[2];
    rerender(
      <RegionMap
        view={deriveStoryMapView(FIXTURE_STORY_MAP)}
        selectedKey={null}
        onSelectPlace={() => {}}
      />,
    );
    expect(viewBox()[2]).toBeGreaterThan(before);
  });
});
