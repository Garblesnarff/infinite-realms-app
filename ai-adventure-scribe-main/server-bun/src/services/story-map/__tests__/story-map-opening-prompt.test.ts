/**
 * #2082: on the opening scene the <story_map> block names one place, the campaign's authored
 * start place, as where the scene is set. The map falls back to the same place, so the narration
 * and the map start in the same place.
 */
import { describe, expect, it } from 'bun:test';

import {
  storyMapPromptBlock,
  type MapEdge,
  type MapPlace,
  type MapProgress,
} from '../story-map-rules.js';

const place = (placeKey: string, name: string): MapPlace => ({
  placeKey,
  name,
  zoneKey: 'upper',
  x: 0.5,
  y: 0.5,
});
const PLACES = [
  place('the-ledge', 'The Ledge'),
  place('the-archive', 'The Archive'),
  place('the-gate', 'The Gate'),
];
const EDGES: MapEdge[] = [{ fromKey: 'the-ledge', toKey: 'the-gate', hidden: false, label: null }];
const unplaced: MapProgress = { rows: [], revealed: [] };
const placed: MapProgress = {
  rows: [{ placeKey: 'the-archive', state: 'visited', visitedAt: new Date(Date.UTC(2026, 11, 1)) }],
  revealed: [],
};

describe('#2082 storyMapPromptBlock on the opening scene', () => {
  it('names only the start place as where the scene is set', () => {
    const block = storyMapPromptBlock(PLACES, EDGES, unplaced, { openingPlaceKey: 'the-gate' });
    expect(block).toBe(
      [
        '<story_map>',
        'The hero has not been placed on the map yet.',
        'The opening scene is set at the-gate (The Gate): begin the story there, and set `place` to the-gate.',
        '</story_map>',
      ].join('\n'),
    );
  });

  it('is the normal block once the hero is placed', () => {
    expect(storyMapPromptBlock(PLACES, EDGES, placed, { openingPlaceKey: 'the-gate' })).toBe(
      storyMapPromptBlock(PLACES, EDGES, placed),
    );
  });

  it('is the normal block when the start place is not a place of this map', () => {
    expect(storyMapPromptBlock(PLACES, EDGES, unplaced, { openingPlaceKey: 'nowhere' })).toBe(
      storyMapPromptBlock(PLACES, EDGES, unplaced),
    );
  });
});
