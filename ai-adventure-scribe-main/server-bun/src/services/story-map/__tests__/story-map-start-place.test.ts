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
import { authoredStartPlace, openingNodePlace, type MapPlace } from '../story-map-rules.js';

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

/** #2100 step 2. The node texts are the openings of the published bibles. */
describe('#2100 openingNodePlace', () => {
  const at = (...names: string[]): MapPlace[] =>
    names.map((name, i) => ({ placeKey: name, name, zoneKey: 'z', x: i / 10, y: 0.5 }));
  const GARDENER = at('The Heartwood Basin', 'The Sweet Mud', 'The Heartwood');
  const named = (map: MapPlace[], node: string | null): string | null =>
    openingNodePlace(map, node)?.name ?? null;

  it.each([
    ['one place, italic, no "The"', 'Node 0, aboard the *Sweet Mud*.', 'The Sweet Mud'],
    ['a longer name is not also the shorter', 'At the Heartwood Basin.', 'The Heartwood Basin'],
    ['two places', 'From the Sweet Mud to the Heartwood.', null],
    ['none', 'The jungle falls silent.', null],
    ['part of a word', 'Heartwoods and mudflats.', null],
    ['empty', '', null],
    ['very long', `${'Silence. '.repeat(5000)}The Sweet Mud.`, 'The Sweet Mud'],
  ])('%s', (_label, node, expected) => {
    expect(named(GARDENER, node)).toBe(expected);
  });

  it('a name in lower case, as Twelve Bells writes it', () => {
    const map = at('Hodinov', 'The Market Square');
    expect(named(map, 'Node 0, about 25 minutes, in the market square.')).toBe('The Market Square');
  });

  it('a one-word name needs a capital, and in lower case still counts as a second place', () => {
    const map = at('The Forge', 'The Threshing Floor', 'The Agora');
    expect(named(map, 'You forge ahead to the ridge.')).toBeNull();
    expect(named(map, 'The night shift starts at the Forge.')).toBe('The Forge');
    expect(named(map, 'In the agora. Later, the Threshing Floor.')).toBeNull();
  });

  it('no node, and a name with pattern characters', () => {
    expect(named(GARDENER, null)).toBeNull();
    expect(named(at('The Weeping Pool (Lower)'), 'the weeping pool (lower)')).toBe(
      'The Weeping Pool (Lower)',
    );
  });
});
