/**
 * Same-zone neighbours (strategist decision on #1762): places in one zone reach each other
 * without a route line; routes are for paths between zones and hidden paths. A place with no
 * zone has no same-zone neighbours. The server's travel rules (story-map-rules.ts) and the
 * client's Travel here button (useStoryMap.ts) both call this, so they cannot drift (#1857).
 */
export interface ZonedPlace {
  key: string;
  zoneKey: string | null;
}

export function inSameZone(a: ZonedPlace | undefined, b: ZonedPlace | undefined): boolean {
  return Boolean(a && b && a.key !== b.key && a.zoneKey && a.zoneKey === b.zoneKey);
}
