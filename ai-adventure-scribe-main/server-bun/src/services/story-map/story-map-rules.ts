/**
 * Story map rules (#1753): pure functions over one campaign's map and one player's progress.
 * No database here; story-map-service.ts loads the rows and writes the results.
 */

import { inSameZone } from '../../../../shared/story-map-zone';
import { generateAssetKey } from '../../../../src/utils/asset-key';
import { isNullText } from '../dm/reply-repair.js';

export interface MapPlace {
  placeKey: string;
  name: string;
  zoneKey: string | null;
  x: number;
  y: number;
}

export interface MapEdge {
  fromKey: string;
  toKey: string;
  label: string | null;
  hidden: boolean;
}

export interface ProgressRow {
  placeKey: string;
  state: 'known' | 'visited';
  visitedAt: Date | null;
}

export interface RevealedEdge {
  fromKey: string;
  toKey: string;
}

export interface MapProgress {
  rows: ProgressRow[];
  revealed: RevealedEdge[];
}

const edgeId = (from: string, to: string): string => `${from}\u0000${to}`;

/** The current place: the 'visited' row with the newest visited_at. */
export function currentPlaceKey(progress: MapProgress): string | null {
  let best: ProgressRow | null = null;
  for (const row of progress.rows) {
    if (row.state !== 'visited' || !row.visitedAt) continue;
    if (!best || row.visitedAt.getTime() > (best.visitedAt as Date).getTime()) best = row;
  }
  return best?.placeKey ?? null;
}

/** Edges the player can see: not hidden, or hidden and revealed. */
export function usableEdges(edges: MapEdge[], progress: MapProgress): MapEdge[] {
  const revealed = new Set(progress.revealed.map((edge) => edgeId(edge.fromKey, edge.toKey)));
  return edges.filter((edge) => !edge.hidden || revealed.has(edgeId(edge.fromKey, edge.toKey)));
}

/** Same-zone neighbours: the rule lives in shared/story-map-zone.ts, which the client uses too (#1857). */
export function sameZone(a: MapPlace | undefined, b: MapPlace | undefined): boolean {
  return inSameZone(
    a && { key: a.placeKey, zoneKey: a.zoneKey },
    b && { key: b.placeKey, zoneKey: b.zoneKey },
  );
}

/**
 * #2100 reach rule B: the place between `from` and `to` when two open steps join them, else null.
 * A step is a usable route or a same-zone walk, so a hidden route that is not found never counts.
 * The first such place in `places` order, so the prompt and the move name the same one.
 */
export function placeBetween(
  from: string,
  to: string,
  places: MapPlace[],
  edges: MapEdge[],
  progress: MapProgress,
): string | null {
  if (from === to) return null;
  const byKey = new Map(places.map((place) => [place.placeKey, place]));
  const open = usableEdges(edges, progress);
  const step = (a: string, b: string): boolean =>
    open.some((edge) => edge.fromKey === a && edge.toKey === b) ||
    sameZone(byKey.get(a), byKey.get(b));
  const between = places.find(
    ({ placeKey }) =>
      placeKey !== from && placeKey !== to && step(from, placeKey) && step(placeKey, to),
  );
  return between?.placeKey ?? null;
}

export type PlaceDecision =
  | { accepted: true; placeKey: string; via: 'current' | 'neighbour' | 'two_steps' | 'opening' }
  | {
      accepted: false;
      reason: 'not_a_string' | 'unknown_key' | 'not_reachable';
    };

/**
 * Accept a DM `place` only when it is a key of this campaign's map AND it is the current place,
 * a neighbour of the current place, a neighbour of any visited place, or two open steps from the
 * current place (#2100). Hidden routes count for a neighbour: the DM names the place, and that is
 * how a secret route is found. They never count for two steps. When the player has visited
 * nothing yet, any key is accepted: that is the opening scene.
 *
 * #2100 (b): a place given by its exact name ("The Sawyer's Inn") counts as its key when
 * `generateAssetKey` of the name is exactly that key. No substring or partial match.
 */
export function decidePlace(
  candidate: unknown,
  places: MapPlace[],
  edges: MapEdge[],
  progress: MapProgress,
): PlaceDecision {
  if (typeof candidate !== 'string' || candidate.trim() === '') {
    return { accepted: false, reason: 'not_a_string' };
  }
  const given = candidate.trim();
  const isKey = (value: string): boolean => places.some((place) => place.placeKey === value);
  const key = isKey(given) ? given : generateAssetKey(given);
  if (!isKey(key)) {
    return { accepted: false, reason: 'unknown_key' };
  }
  const visited = new Set(
    progress.rows.filter((row) => row.state === 'visited').map((row) => row.placeKey),
  );
  if (visited.size === 0) return { accepted: true, placeKey: key, via: 'opening' };
  const current = currentPlaceKey(progress);
  if (key === current) return { accepted: true, placeKey: key, via: 'current' };
  const byKey = new Map(places.map((place) => [place.placeKey, place]));
  const reachable =
    edges.some((edge) => visited.has(edge.fromKey) && edge.toKey === key) ||
    [...visited].some((from) => sameZone(byKey.get(from), byKey.get(key)));
  if (reachable) return { accepted: true, placeKey: key, via: 'neighbour' };
  return current && placeBetween(current, key, places, edges, progress)
    ? { accepted: true, placeKey: key, via: 'two_steps' }
    : { accepted: false, reason: 'not_reachable' };
}

/**
 * What one accepted move writes: the place becomes visited; its neighbours by a usable route
 * become known. When no usable route leads to the place from a visited place but a hidden one
 * does, that hidden route is revealed (both directions, where both exist): the hero found it.
 * The route from the current place is preferred over one from another visited place. On a move
 * of two steps (#2100) the place between becomes known, not visited: nothing shows the hero
 * stopped there.
 */
export function planMove(
  placeKey: string,
  edges: MapEdge[],
  progress: MapProgress,
  places: MapPlace[] = [],
): { visit: string; know: string[]; reveal: RevealedEdge[] } {
  const byKey = new Map(places.map((place) => [place.placeKey, place]));
  const visited = new Set(
    progress.rows.filter((row) => row.state === 'visited').map((row) => row.placeKey),
  );
  const current = currentPlaceKey(progress);
  const usable = new Set(usableEdges(edges, progress).map((e) => edgeId(e.fromKey, e.toKey)));
  const into = edges.filter((edge) => edge.toKey === placeKey && visited.has(edge.fromKey));
  const reveal: RevealedEdge[] = [];
  // A same-zone place needs no route, so nothing hidden is found by walking to it.
  const zoneReach = [...visited].some((from) => sameZone(byKey.get(from), byKey.get(placeKey)));
  if (!zoneReach && !into.some((edge) => usable.has(edgeId(edge.fromKey, edge.toKey)))) {
    const found = into.find((edge) => edge.fromKey === current) ?? into[0];
    if (found) {
      for (const [from, to] of [
        [found.fromKey, found.toKey],
        [found.toKey, found.fromKey],
      ]) {
        if (edges.some((edge) => edge.fromKey === from && edge.toKey === to)) {
          reveal.push({ fromKey: from, toKey: to });
        }
      }
    }
  }
  const after: MapProgress = { rows: progress.rows, revealed: [...progress.revealed, ...reveal] };
  const between =
    !zoneReach && into.length === 0 && current
      ? placeBetween(current, placeKey, places, edges, progress)
      : null;
  const know = [
    ...(between ? [between] : []),
    ...usableEdges(edges, after)
      .filter((edge) => edge.fromKey === placeKey && edge.toKey !== placeKey)
      .map((edge) => edge.toKey),
    ...places
      .filter((place) => sameZone(byKey.get(placeKey), place))
      .map((place) => place.placeKey),
  ];
  return { visit: placeKey, know: [...new Set(know)], reveal };
}

export interface VisibleMap {
  currentPlaceKey: string | null;
  places: Array<MapPlace & { state: 'known' | 'visited'; current: boolean }>;
  edges: Array<{ fromKey: string; toKey: string; label: string | null }>;
}

/** What the player may see: known and visited places only, and usable routes between them. */
export function visibleMap(
  places: MapPlace[],
  edges: MapEdge[],
  progress: MapProgress,
): VisibleMap {
  const state = new Map(progress.rows.map((row) => [row.placeKey, row.state]));
  const current = currentPlaceKey(progress);
  const shown = places
    .filter((place) => state.has(place.placeKey))
    .map((place) => ({
      ...place,
      state: state.get(place.placeKey) as 'known' | 'visited',
      current: place.placeKey === current,
    }));
  const shownKeys = new Set(shown.map((place) => place.placeKey));
  return {
    currentPlaceKey: current,
    places: shown,
    edges: usableEdges(edges, progress)
      .filter((edge) => shownKeys.has(edge.fromKey) && shownKeys.has(edge.toKey))
      .map(({ fromKey, toKey, label }) => ({ fromKey, toKey, label })),
  };
}

/**
 * The <story_map> block for the DM prompt (starter campaigns only). Before the first visit it
 * lists every place so the opening scene can be placed; after it, the current place, the known
 * places, the places one route away from any visited place (hidden routes included, marked,
 * so the DM can let the hero find them), and the places two open steps from the current one.
 *
 * #2082: on the opening scene (`openingPlaceKey`, the campaign's authored start place) it names
 * that one place as where the scene is set, so the narration and the map start in the same place.
 */
export function storyMapPromptBlock(
  places: MapPlace[],
  edges: MapEdge[],
  progress: MapProgress,
  options: { openingPlaceKey?: string } = {},
): string {
  const byKey = new Map(places.map((place) => [place.placeKey, place]));
  const label = (key: string): string => `${key} (${byKey.get(key)?.name ?? key})`;
  const lines = ['<story_map>'];
  const current = currentPlaceKey(progress);
  const opening = options.openingPlaceKey;
  if (!current && opening && byKey.has(opening)) {
    lines.push('The hero has not been placed on the map yet.');
    lines.push(
      `The opening scene is set at ${label(opening)}: begin the story there, and set \`place\` to ${opening}.`,
    );
    lines.push('</story_map>');
    return lines.join('\n');
  }
  if (!current) {
    lines.push('The hero has not been placed on the map yet. Places:');
    for (const place of places) lines.push(`- ${label(place.placeKey)}`);
  } else {
    lines.push(`The hero is at ${label(current)}.`);
    const state = new Map(progress.rows.map((row) => [row.placeKey, row.state]));
    const visited = new Set(
      progress.rows.filter((row) => row.state === 'visited').map((row) => row.placeKey),
    );
    const known = places.filter((place) => state.has(place.placeKey));
    lines.push('Known places:');
    for (const place of known)
      lines.push(`- ${label(place.placeKey)}: ${state.get(place.placeKey)}`);
    const usable = new Set(usableEdges(edges, progress).map((e) => edgeId(e.fromKey, e.toKey)));
    const next = edges.filter((edge) => visited.has(edge.fromKey) && edge.toKey !== current);
    const seen = new Set<string>();
    lines.push('Routes from visited places:');
    for (const edge of next) {
      const id = edgeId(edge.fromKey, edge.toKey);
      if (seen.has(id)) continue;
      seen.add(id);
      const secret = usable.has(id) ? '' : ' [hidden: the hero must find it]';
      const via = edge.label ? ` by ${edge.label}` : '';
      lines.push(`- ${label(edge.fromKey)} -> ${label(edge.toKey)}${via}${secret}`);
    }
    // Same-zone neighbours need no route line (strategist decision on #1762).
    const zoneSeen = new Set<string>();
    for (const from of visited) {
      for (const place of places) {
        if (place.placeKey === current || !sameZone(byKey.get(from), place)) continue;
        if (seen.has(edgeId(from, place.placeKey)) || zoneSeen.has(place.placeKey)) continue;
        zoneSeen.add(place.placeKey);
        lines.push(`- ${label(from)} -> ${label(place.placeKey)} (same zone)`);
      }
    }
    // #2100: further places in reach. Those one step from a visited place are listed above.
    const near = new Set([...next.map((edge) => edge.toKey), ...zoneSeen]);
    const further = places.flatMap((place) => {
      if (place.placeKey === current || near.has(place.placeKey)) return [];
      if ([...visited].some((from) => sameZone(byKey.get(from), place))) return [];
      const between = placeBetween(current, place.placeKey, places, edges, progress);
      return between ? [`- ${label(place.placeKey)} by way of ${label(between)}`] : [];
    });
    if (further.length) {
      lines.push(
        'Two steps away. Set `place` to one of these only when this turn ends with the hero there, not on the way and not with it close ahead:',
        ...further,
      );
    }
  }
  lines.push(
    'When this turn ends with the hero at one of these places, set `place` to its key. ' +
      'Do not name a place that is not listed here as somewhere the hero can go.',
    'A `place` on a reply that asks for a roll waits for that roll. Still send it; when a later reply ends with the hero there, set `place` again.',
  );
  lines.push('</story_map>');
  return lines.join('\n');
}

/**
 * The DM's `place` as a key, or null when the reply carries none. On the Haiku tool path an
 * optional `null` is already dropped, but the string "null" (Haiku's spelling of "no value")
 * survives for a string field; it, an empty string, and any non-string are absent here.
 */
export function normalizeDmPlace(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' || isNullText(trimmed) ? null : trimmed;
}

/**
 * #2100 step 2: the place the bible's opening node names, when it names exactly one map place
 * ("aboard the *Sweet Mud*"). A leading "The" is optional, a space and a hyphen are equal, and a
 * longer name is read before a shorter one inside it. None or two: null.
 */
export function openingNodePlace(places: MapPlace[], openingNode: string | null): MapPlace | null {
  if (!openingNode) return null;
  let text = openingNode.replace(/[*_]/g, '');
  const named: MapPlace[] = [];
  const weak = new Set<MapPlace>();
  for (const place of [...places].sort((a, b) => b.name.length - a.name.length)) {
    const pattern = place.name
      .replace(/^the\s+/i, '')
      .split(/[\s-]+/)
      .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['’]/g, "['’]"))
      .join('[\\s-]+');
    if (!pattern) continue;
    const name = new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, 'giu');
    const found = text.match(name);
    if (!found) continue;
    named.push(place);
    // A one-word name can be an ordinary word ("you forge ahead"): it needs a capital to be the
    // start. In lower case it still makes a second place ambiguous ("the plaza").
    if (!/[\s-]/.test(place.name.replace(/^the\s+/i, ''))) {
      if (found.every((match) => match === match.toLowerCase())) weak.add(place);
    }
    text = text.replace(name, '|');
  }
  return named.length === 1 && !weak.has(named[0]) ? named[0] : null;
}

/**
 * #2018: the campaign's authored start place, for an opening scene whose DM reply gave no place
 * or one that is not a place key.
 *
 * Rule: the first place, in bible order, of the zone the DM named (by zone key or zone name, e.g.
 * "Leeds Point" or "leeds-point"); when the DM named no zone, the first place of the first zone.
 * A DM value that is a place's name rather than its key ("The Sawyer's Inn") is that place.
 *
 * Bible order: story_map_places stores no order column, but the ingest layout (`layoutPlaces` in
 * tools/lore-keeper-ingest/src/story-map.ts) gives each zone, in bible order, one grid cell,
 * row-major, and lays the zone's places out in bible order, row-major, inside it. Cells do not
 * overlap, so the order reads back from x/y: zone A comes before zone B when all of A lies above
 * B (an earlier grid row), else when A starts further left (the same row); inside a zone, by y
 * then x. Places with no zone are laid out last, so they come last here too.
 */
export function authoredStartPlace(places: MapPlace[], hint: unknown): MapPlace | null {
  if (places.length === 0) return null;
  const key = typeof hint === 'string' ? generateAssetKey(hint) : '';
  const named = key ? places.find((place) => place.placeKey === key) : undefined;
  if (named) return named;

  const zones = new Map<string | null, MapPlace[]>();
  for (const place of places) {
    const group = zones.get(place.zoneKey) ?? [];
    group.push(place);
    zones.set(place.zoneKey, group);
  }
  const byLayout = (a: MapPlace, b: MapPlace): number => a.y - b.y || a.x - b.x;
  const firstOf = (group: MapPlace[]): MapPlace => [...group].sort(byLayout)[0];

  if (key && zones.has(key)) return firstOf(zones.get(key) as MapPlace[]);

  const bounds = (group: MapPlace[]): { minY: number; maxY: number; minX: number } => ({
    minY: Math.min(...group.map((place) => place.y)),
    maxY: Math.max(...group.map((place) => place.y)),
    minX: Math.min(...group.map((place) => place.x)),
  });
  const zoned = [...zones.entries()].filter(([zoneKey]) => zoneKey !== null);
  if (zoned.length === 0) return firstOf(places);
  const [, firstZone] = zoned.sort(([, a], [, b]) => {
    const boxA = bounds(a);
    const boxB = bounds(b);
    if (boxA.maxY < boxB.minY) return -1;
    if (boxB.maxY < boxA.minY) return 1;
    return boxA.minX - boxB.minX;
  })[0];
  return firstOf(firstZone);
}
