/**
 * #2100 (b): after the opening, a place the DM gives by its exact name counts as its key, under
 * the same reach rules as a key. The names and keys here are the real ones from Curse of the
 * Jersey Devil (keys are generateAssetKey of the bible's place names).
 */
import { describe, expect, it } from 'bun:test';

import { decidePlace, type MapEdge, type MapPlace, type MapProgress } from '../story-map-rules.js';

const place = (placeKey: string, name: string, zoneKey: string): MapPlace => ({
  placeKey,
  name,
  zoneKey,
  x: 0.5,
  y: 0.5,
});
const PLACES = [
  place('the-old-leeds-manor', 'The Old Leeds Manor', 'leeds-point'),
  place('the-sawyer-inn', "The Sawyer's Inn", 'leeds-point'),
  place('the-boundary-stones', 'The Boundary Stones', 'the-pine-barrens-wilderness'),
  place('the-furnace-ruins', 'The Furnace Ruins', 'the-ironworks'),
];
const EDGES: MapEdge[] = [
  { fromKey: 'the-sawyer-inn', toKey: 'the-boundary-stones', hidden: false, label: 'sand road' },
  { fromKey: 'the-boundary-stones', toKey: 'the-sawyer-inn', hidden: false, label: 'sand road' },
];
const at = (...visited: string[]): MapProgress => ({
  rows: visited.map((placeKey, minute) => ({
    placeKey,
    state: 'visited',
    visitedAt: new Date(Date.UTC(2026, 11, 20, 0, minute)),
  })),
  revealed: [],
});

describe('#2100 decidePlace accepts a place by its exact name', () => {
  it('a name in the same zone is accepted as its key', () => {
    expect(decidePlace("The Sawyer's Inn", PLACES, EDGES, at('the-old-leeds-manor'))).toEqual({
      accepted: true,
      placeKey: 'the-sawyer-inn',
      via: 'neighbour',
    });
  });

  it('a name one route away is accepted; the current place by name is accepted', () => {
    const progress = at('the-old-leeds-manor', 'the-sawyer-inn');
    expect(decidePlace('The Boundary Stones', PLACES, EDGES, progress)).toEqual({
      accepted: true,
      placeKey: 'the-boundary-stones',
      via: 'neighbour',
    });
    expect(decidePlace("The Sawyer's Inn", PLACES, EDGES, progress)).toEqual({
      accepted: true,
      placeKey: 'the-sawyer-inn',
      via: 'current',
    });
  });

  it('a name out of reach is refused like its key', () => {
    const progress = at('the-old-leeds-manor');
    expect(decidePlace('The Furnace Ruins', PLACES, EDGES, progress)).toEqual(
      decidePlace('the-furnace-ruins', PLACES, EDGES, progress),
    );
    expect(decidePlace('The Furnace Ruins', PLACES, EDGES, progress)).toEqual({
      accepted: false,
      reason: 'not_reachable',
    });
  });

  it('part of a name, a longer phrase, or a zone name is not a place', () => {
    const progress = at('the-old-leeds-manor');
    for (const given of ["Sawyer's Inn", "The Sawyer's Inn porch", 'the inn', 'Leeds Point']) {
      expect(decidePlace(given, PLACES, EDGES, progress)).toEqual({
        accepted: false,
        reason: 'unknown_key',
      });
    }
  });
});
