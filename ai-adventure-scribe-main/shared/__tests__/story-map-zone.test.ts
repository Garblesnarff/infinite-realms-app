import { describe, expect, it } from 'vitest';

import { inSameZone, type ZonedPlace } from '../story-map-zone';

/**
 * #1857 follow-up: the same-zone rule the server's travel check and the client's Travel here
 * button share. A place with no zone has no same-zone neighbours, even another place with no
 * zone: null never equals null here.
 */
describe('inSameZone', () => {
  const place = (key: string, zoneKey: string | null): ZonedPlace => ({ key, zoneKey });

  it('two places in one zone are neighbours', () => {
    expect(inSameZone(place('a', 'marsh'), place('b', 'marsh'))).toBe(true);
  });

  it('two places with no zone are not neighbours', () => {
    expect(inSameZone(place('a', null), place('b', null))).toBe(false);
  });

  it('a place with no zone and a place with a zone are not neighbours, either way round', () => {
    expect(inSameZone(place('a', null), place('b', 'marsh'))).toBe(false);
    expect(inSameZone(place('a', 'marsh'), place('b', null))).toBe(false);
  });

  it('an empty zone key counts as no zone', () => {
    expect(inSameZone(place('a', ''), place('b', ''))).toBe(false);
  });

  it('places in different zones, a place and itself, and a missing place are not neighbours', () => {
    expect(inSameZone(place('a', 'marsh'), place('b', 'hills'))).toBe(false);
    expect(inSameZone(place('a', 'marsh'), place('a', 'marsh'))).toBe(false);
    expect(inSameZone(undefined, place('b', 'marsh'))).toBe(false);
    expect(inSameZone(place('a', 'marsh'), undefined)).toBe(false);
  });
});
