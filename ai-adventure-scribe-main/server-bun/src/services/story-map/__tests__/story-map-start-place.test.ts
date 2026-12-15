/**
 * #2018: the authored start place, read from the map the ingest really builds. The map comes from
 * the Curse of the Jersey Devil Locations and Routes sections (the ingest fixture, verbatim from
 * the content repo) through the real `buildStoryMap`, so the x/y the rule reads are the layout's.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'bun:test';

import { chunkCampaignFiles } from '../../../../../tools/lore-keeper-ingest/src/chunker.js';
import { buildStoryMap } from '../../../../../tools/lore-keeper-ingest/src/story-map.js';
import { authoredStartPlace, type MapPlace } from '../story-map-rules.js';

const bible = readFileSync(
  join(
    import.meta.dir,
    '../../../../../tools/lore-keeper-ingest/src/__fixtures__/curse-of-the-jersey-devil-locations-routes.md',
  ),
  'utf-8',
);
const { chunks, routes } = chunkCampaignFiles('jersey', { campaignBible: bible });
const map = buildStoryMap('jersey', chunks, routes, null);
const places: MapPlace[] = map.places.map((place) => ({
  placeKey: place.placeKey,
  name: place.name,
  zoneKey: place.zoneKey,
  x: place.x,
  y: place.y,
}));
// The service loads places ordered by key; the rule must not depend on the order it is given.
const shuffled = [...places].sort((a, b) => a.placeKey.localeCompare(b.placeKey)).reverse();

describe('#2018 authoredStartPlace', () => {
  it('no place: the first place of the first zone, in bible order', () => {
    expect(authoredStartPlace(shuffled, null)?.placeKey).toBe('the-old-leeds-manor');
    expect(authoredStartPlace(shuffled, undefined)?.placeKey).toBe('the-old-leeds-manor');
  });

  it('a zone name or zone key: the first place of that zone', () => {
    expect(authoredStartPlace(shuffled, 'Leeds Point')?.placeKey).toBe('the-old-leeds-manor');
    expect(authoredStartPlace(shuffled, 'leeds-point')?.placeKey).toBe('the-old-leeds-manor');
    expect(authoredStartPlace(shuffled, 'The Cedar Swamps')?.placeKey).toBe('the-cranberry-bogs');
    expect(authoredStartPlace(shuffled, "The Devil's Reach")?.placeKey).toBe('the-leeds-homestead');
  });

  it("a place's name instead of its key: that place", () => {
    expect(authoredStartPlace(shuffled, "The Sawyer's Inn")?.placeKey).toBe('the-sawyer-inn');
  });

  it('an unknown value: the first place of the first zone', () => {
    expect(authoredStartPlace(shuffled, 'somewhere in the fog')?.placeKey).toBe(
      'the-old-leeds-manor',
    );
  });

  it('reads bible order for every zone of the map', () => {
    const firsts = ['Leeds Point', 'The Pine Barrens Wilderness', 'The Cedar Swamps'].map(
      (zone) => authoredStartPlace(shuffled, zone)?.placeKey,
    );
    expect(firsts).toEqual(['the-old-leeds-manor', 'the-twisted-oak', 'the-cranberry-bogs']);
    expect(authoredStartPlace(shuffled, 'The Ironworks Ghost Town')?.placeKey).toBe(
      'the-furnace-ruins',
    );
  });

  it('an empty map has no start place', () => {
    expect(authoredStartPlace([], 'Leeds Point')).toBeNull();
  });
});
