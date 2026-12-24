import { describe, expect, it } from 'vitest';

import { labelBox, layoutMapLabels, PLACE_FONT, ZONE_FONT, type Box } from '../region-map-labels';
import { fitView, MAP_H, MAP_W } from '../region-map-view';
import { deriveStoryMapView, type StoryMapGraph } from '../useStoryMap';
import states from './start-states.fixture.json';

/**
 * #2136: the map as each of the 21 published campaigns first shows it (98 places). The shapes and
 * word widths are the real ones; the names are random letters, because this repo is public.
 */
/**
 * [map width in px, names that have a spot]. At 236 px three names of one 12-place map have no
 * spot by their pin; they stay in the place list and on the pin.
 */
const WIDTHS: Array<[number, number]> = [
  [236, 95],
  [296, 98],
  [328, 98],
  [340, 98],
  [560, 98],
];

const overlaps = (a: Box, b: Box): boolean =>
  a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;

describe.each(WIDTHS)('every start state at %i px', (width, expected) => {
  it('names the places inside the view, by its own pin, with no overlap or cut', () => {
    let named = 0;
    const faults: string[] = [];
    states.forEach((state, index) => {
      const view = deriveStoryMapView(state as unknown as StoryMapGraph);
      const home = fitView(view.places);
      const unit = home.w / width;
      const labels = layoutMapLabels(view, () => true, { unit, home });
      const boxes: Array<[string, Box]> = [];
      for (const place of view.places) {
        const label = labels.places.get(place.key);
        if (label && !label.hidden) {
          const box = labelBox(label, PLACE_FONT * unit);
          boxes.push([place.key, box]);
          const gap = (pin: { x: number; y: number }): number =>
            Math.hypot(
              Math.max(box.x1 - pin.x * MAP_W, 0, pin.x * MAP_W - box.x2),
              Math.max(box.y1 - pin.y * MAP_H, 0, pin.y * MAP_H - box.y2),
            );
          if (box.x1 < home.x || box.x2 > home.x + home.w)
            faults.push(`${index}: ${place.key} out`);
          if (box.y1 < home.y || box.y2 > home.y + home.h)
            faults.push(`${index}: ${place.key} out`);
          // Beside its own pin (16 px), or nearer to it than to any other.
          const far = gap(place) > 16 * unit;
          if (far && view.places.some((other) => other !== place && gap(other) <= gap(place))) {
            faults.push(`state ${index}: ${place.key} reads as another pin's name`);
          }
        }
      }
      named += boxes.length;
      for (const [key, label] of labels.zones) {
        if (!label.hidden) boxes.push([key, labelBox(label, ZONE_FONT * unit)]);
      }
      boxes.forEach(([key, box], i) => {
        const inside =
          box.x1 >= home.x &&
          box.y1 >= home.y &&
          box.x2 <= home.x + home.w &&
          box.y2 <= home.y + home.h;
        const outside = !overlaps(box, {
          x1: home.x,
          y1: home.y,
          x2: home.x + home.w,
          y2: home.y + home.h,
        });
        if (!inside && !outside) faults.push(`state ${index}: ${key} is cut by the edge`);
        for (const [other, taken] of boxes.slice(i + 1)) {
          if (overlaps(box, taken)) faults.push(`state ${index}: ${key} overlaps ${other}`);
        }
      });
    });
    expect(faults).toEqual([]);
    expect(named).toBe(expected);
  });
});
