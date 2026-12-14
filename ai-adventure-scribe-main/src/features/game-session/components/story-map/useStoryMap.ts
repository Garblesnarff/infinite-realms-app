import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';

import { storyMapPath } from '../../../../../shared/story-map-path';
import { inSameZone } from '../../../../../shared/story-map-zone';

import { fetchWithAuth } from '@/infrastructure/api/rest-client';
import { onDmCallSettled } from '@/services/ai/dm-wait';

/** One place of a starter campaign (design §4, story_map_places). x and y run 0..1. */
export interface StoryMapPlace {
  key: string;
  name: string;
  zoneKey: string | null;
  x: number;
  y: number;
  thumbnailUrl?: string | null;
}

/** A route between two places (design §4, story_map_edges). */
export interface StoryMapEdge {
  from: string;
  to: string;
  label: string | null;
  hidden: boolean;
}

/** What the player's campaign has found (design §4, story_map_progress + revealed edges). */
export interface StoryMapProgress {
  currentPlaceKey: string | null;
  places: { key: string; state: 'known' | 'visited' }[];
  revealedEdges: { from: string; to: string }[];
}

export interface StoryMapGraph {
  zones: { key: string; name: string }[];
  places: StoryMapPlace[];
  edges: StoryMapEdge[];
  progress: StoryMapProgress;
}

export type PlaceState = 'visited' | 'known';

export interface StoryMapPlaceView extends StoryMapPlace {
  state: PlaceState;
  isCurrent: boolean;
  /**
   * Joined to the current place by a known route, or in the current place's zone (the server's
   * same-zone rule, #1857), so the player can travel there.
   */
  isNeighbour: boolean;
}

export interface StoryMapZoneView {
  key: string;
  name: string;
  /** Places of this zone the player knows, in list order. */
  places: StoryMapPlaceView[];
  /** Bounding box (0..1) of every place of the zone in the payload. */
  bounds: { minX: number; minY: number; maxX: number; maxY: number } | null;
}

export interface StoryMapView {
  zones: StoryMapZoneView[];
  /** Known and visited places only; unknown places are not drawn (design §8). */
  places: StoryMapPlaceView[];
  routes: { from: StoryMapPlaceView; to: StoryMapPlaceView; label: string | null }[];
  current: StoryMapPlaceView | null;
}

export const PLACE_STATE_WORDS: Record<PlaceState, string> = {
  visited: 'Visited',
  known: 'Known, not visited',
};

/** A place can be travelled to when a known route or the same zone joins it to where the player stands. */
export const canTravelTo = (place: StoryMapPlaceView): boolean =>
  place.isNeighbour && !place.isCurrent;

const edgeId = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** Fog of war per design §4 and §8: what the player may see of the graph. */
export function deriveStoryMapView(graph: StoryMapGraph): StoryMapView {
  const stateByKey = new Map(graph.progress.places.map((p) => [p.key, p.state]));
  const revealed = new Set(graph.progress.revealedEdges.map((e) => edgeId(e.from, e.to)));
  const routeEdges = graph.edges.filter(
    (edge) =>
      stateByKey.has(edge.from) &&
      stateByKey.has(edge.to) &&
      (!edge.hidden || revealed.has(edgeId(edge.from, edge.to))),
  );
  const current = graph.progress.currentPlaceKey;
  const neighbours = new Set<string>();
  for (const edge of routeEdges) {
    if (edge.from === current) neighbours.add(edge.to);
    if (edge.to === current) neighbours.add(edge.from);
  }
  const currentPlace = graph.places.find((place) => place.key === current);
  const places: StoryMapPlaceView[] = graph.places
    .filter((place) => stateByKey.has(place.key))
    .map((place) => ({
      ...place,
      state: stateByKey.get(place.key) as PlaceState,
      isCurrent: place.key === current,
      isNeighbour: neighbours.has(place.key) || inSameZone(currentPlace, place),
    }));
  const byKey = new Map(places.map((place) => [place.key, place]));
  const zoneOf = (key: string | null): string => key ?? '';
  const zones: StoryMapZoneView[] = [
    ...graph.zones,
    ...(graph.places.some((p) => p.zoneKey == null) ? [{ key: '', name: 'Elsewhere' }] : []),
  ].map((zone) => {
    const all = graph.places.filter((place) => zoneOf(place.zoneKey) === zone.key);
    return {
      key: zone.key,
      name: zone.name,
      places: places.filter((place) => zoneOf(place.zoneKey) === zone.key),
      bounds: all.length
        ? {
            minX: Math.min(...all.map((p) => p.x)),
            minY: Math.min(...all.map((p) => p.y)),
            maxX: Math.max(...all.map((p) => p.x)),
            maxY: Math.max(...all.map((p) => p.y)),
          }
        : null,
    };
  });
  return {
    zones,
    places: zones.flatMap((zone) => zone.places),
    routes: routeEdges.map((edge) => ({
      from: byKey.get(edge.from) as StoryMapPlaceView,
      to: byKey.get(edge.to) as StoryMapPlaceView,
      label: edge.label,
    })),
    current: current ? (byKey.get(current) ?? null) : null,
  };
}

/** One place as GET /v1/story-map/:campaignId sends it (story-map-service.ts, #1762). */
export interface StoryMapPayloadPlace {
  key: string;
  name: string;
  zoneKey: string | null;
  x: number;
  y: number;
  state: PlaceState;
  current: boolean;
  summary: string | null;
  imageUrl: string | null;
}

/**
 * #2018: `no_map_rows` is a starter campaign whose map was never written; `no_starter_campaign`
 * is a player-made campaign (or no starter session of this hero).
 */
export type StoryMapUnavailableReason = 'no_map_rows' | 'no_starter_campaign';

/** The route response. Only known places and visible routes are in it; each route has one row per direction. */
export interface StoryMapPayload {
  campaignId: string;
  available: boolean;
  /** #2018: why `available` is false (story-map-service.ts). */
  unavailableReason?: StoryMapUnavailableReason;
  currentPlaceKey: string | null;
  zones: { key: string; name: string }[];
  places: StoryMapPayloadPlace[];
  edges: { from: string; to: string; label: string | null }[];
}

/**
 * Turns the server payload into the graph the view model reads. Returns null when the
 * campaign has no map (available: false). The server already hides unknown places and
 * hidden routes, so the progress lists only what it sent, and every route is shown.
 * Two rows for one two-way route become one route.
 */
export function mapStoryMapPayload(payload: StoryMapPayload): StoryMapGraph | null {
  if (!payload.available) return null;
  const routes = new Map<string, StoryMapEdge>();
  for (const row of payload.edges) {
    const id = row.from < row.to ? `${row.from}|${row.to}` : `${row.to}|${row.from}`;
    const existing = routes.get(id);
    if (!existing) {
      routes.set(id, { from: row.from, to: row.to, label: row.label, hidden: false });
    } else if (existing.label == null && row.label != null) {
      existing.label = row.label;
    }
  }
  return {
    zones: payload.zones.map((zone) => ({ key: zone.key, name: zone.name })),
    places: payload.places.map((place) => ({
      key: place.key,
      name: place.name,
      zoneKey: place.zoneKey,
      x: place.x,
      y: place.y,
      thumbnailUrl: place.imageUrl,
    })),
    edges: [...routes.values()],
    progress: {
      currentPlaceKey: payload.currentPlaceKey,
      places: payload.places.map((place) => ({ key: place.key, state: place.state })),
      revealedEdges: [],
    },
  };
}

/**
 * Loads the map for one campaign and hero (#1906: progress is kept per playthrough). A 404 means
 * the campaign has no map (another user's campaign, or a player-made one); it resolves to null
 * with nothing logged. Other failures throw. Nothing here logs.
 */
interface LoadedStoryMap {
  graph: StoryMapGraph | null;
  /** #2018: the server's reason when the campaign has no map; null when it gave none. */
  unavailableReason: StoryMapUnavailableReason | null;
}

async function fetchStoryMap(
  campaignId: string,
  characterId: string | null,
): Promise<LoadedStoryMap> {
  const res = await fetchWithAuth(storyMapPath(campaignId, characterId));
  if (res.status === 404) return { graph: null, unavailableReason: null };
  if (!res.ok) throw new Error(`story map request failed: ${res.status}`);
  const payload = (await res.json()) as StoryMapPayload;
  return {
    graph: mapStoryMapPayload(payload),
    unavailableReason: payload.available ? null : (payload.unavailableReason ?? null),
  };
}

/**
 * One request per campaign and hero per session: the plaque's availability check and the panel
 * share it. Keyed by the request path, so two heroes of one campaign never share a map (#1906).
 */
const graphCache = new Map<string, { campaignId: string; graph: Promise<LoadedStoryMap> }>();

function loadStoryMap(campaignId: string, characterId: string | null): Promise<LoadedStoryMap> {
  const key = storyMapPath(campaignId, characterId);
  let entry = graphCache.get(key);
  if (!entry) {
    const graph = fetchStoryMap(campaignId, characterId).catch((error: unknown) => {
      graphCache.delete(key);
      throw error;
    });
    entry = { campaignId, graph };
    graphCache.set(key, entry);
  }
  return entry.graph;
}

/** How many times each campaign's map was refreshed; a hook loads again when it changes. */
const graphVersions = new Map<string, number>();
const versionListeners = new Set<() => void>();

function subscribeToVersions(listener: () => void): () => void {
  versionListeners.add(listener);
  return () => versionListeners.delete(listener);
}

/**
 * #1877: forget the loaded map, so every hook for this campaign loads it again (still one
 * shared request). Call it after anything that may have moved the player, such as a DM reply.
 */
export function refreshStoryMap(campaignId: string): void {
  for (const [key, entry] of graphCache) {
    if (entry.campaignId === campaignId) graphCache.delete(key);
  }
  graphVersions.set(campaignId, (graphVersions.get(campaignId) ?? 0) + 1);
  for (const listener of versionListeners) listener();
}

/**
 * #1877: the server writes the DM's place after the whole reply is generated, but the streamed
 * reply shows (and the DM-reply refresh fires) earlier. A DM call settles only after the server's
 * turn, so every loaded map is loaded again then.
 */
onDmCallSettled(() => {
  const campaignIds = new Set([...graphCache.values()].map((entry) => entry.campaignId));
  for (const campaignId of campaignIds) refreshStoryMap(campaignId);
});

/** Tests only: forget loaded maps so each test fetches again. */
export function resetStoryMapCache(): void {
  graphCache.clear();
}

export type StoryMapResult =
  | { status: 'loading'; view: null }
  | { status: 'unavailable'; view: null; reason: StoryMapUnavailableReason | null }
  | { status: 'error'; view: null }
  | { status: 'ready'; view: StoryMapView };

interface LoadOutcome {
  /** The request path: the campaign and the hero the outcome belongs to. */
  key: string;
  graph: StoryMapGraph | null;
  unavailableReason: StoryMapUnavailableReason | null;
  failed: boolean;
}

/** The map of `campaignId` as `characterId` has played it (#1906); with no hero, the server's default. */
export function useStoryMap(
  campaignId: string | null,
  characterId: string | null = null,
): StoryMapResult {
  const [outcome, setOutcome] = useState<LoadOutcome | null>(null);
  const version = useSyncExternalStore(subscribeToVersions, () =>
    campaignId ? (graphVersions.get(campaignId) ?? 0) : 0,
  );
  useEffect(() => {
    if (!campaignId) return;
    let live = true;
    const key = storyMapPath(campaignId, characterId);
    loadStoryMap(campaignId, characterId).then(
      (loaded) => live && setOutcome({ key, ...loaded, failed: false }),
      () => live && setOutcome({ key, graph: null, unavailableReason: null, failed: true }),
    );
    return () => {
      live = false;
    };
  }, [campaignId, characterId, version]);
  const current =
    outcome && campaignId && outcome.key === storyMapPath(campaignId, characterId) ? outcome : null;
  const graph = current?.graph ?? null;
  const view = useMemo(() => (graph ? deriveStoryMapView(graph) : null), [graph]);
  if (!current) return { status: 'loading', view: null };
  if (current.failed) return { status: 'error', view: null };
  if (!view) return { status: 'unavailable', view: null, reason: current.unavailableReason };
  return { status: 'ready', view };
}

/** True only when the campaign has a map the player can open. Drives the plaque button. */
export function useStoryMapAvailable(
  campaignId: string | null,
  characterId: string | null = null,
): boolean {
  return useStoryMap(campaignId, characterId).status === 'ready';
}
