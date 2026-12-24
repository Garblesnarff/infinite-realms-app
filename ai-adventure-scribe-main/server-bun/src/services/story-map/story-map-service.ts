/**
 * Story map service (#1753): loads one campaign's map and the player's progress, builds the
 * DM's <story_map> block, applies the DM's `place`, and reads the map for the client.
 *
 * RLS is off (AGENTS §4): every read and write of player rows goes through a campaign the
 * caller owns (`campaigns.user_id`). Player-made campaigns (no starter campaign) and sessions
 * with no campaign get no map and write nothing.
 */
import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';

import {
  currentPlaceKey,
  authoredStartPlace,
  openingNodePlace,
  decidePlace,
  planMove,
  storyMapPromptBlock,
  visibleMap,
  type MapEdge,
  type MapPlace,
  type MapProgress,
  type PlaceDecision,
} from './story-map-rules.js';
import { db } from '../../../../db/client';
import {
  campaignChunks,
  campaigns,
  gameSessions,
  storyMapEdges,
  storyMapPlaces,
  storyMapProgress,
  storyMapRevealedEdges,
} from '../../../../db/schema/index';
import { generateAssetKey } from '../../../../src/utils/asset-key';
import { logger } from '../../lib/logger.js';

import type { JournalPlace } from '../../../../shared/journal-fact-group';

export interface MapScope {
  campaignId: string;
  /** The playthrough's hero (#1906): progress is kept per campaign and character. */
  characterId: string;
  starterCampaignId: string;
  sessionId: string | null;
  /** The owner: every story_map_progress / story_map_revealed_edges query filters by it. */
  userId: string;
}

/** The session's campaign and starter campaign, for the owner only; null when there is no map. */
export async function loadSessionMapScope(
  sessionId: string,
  userId: string,
): Promise<MapScope | null> {
  const [row] = await db
    .select({
      campaignId: gameSessions.campaignId,
      characterId: gameSessions.characterId,
      starterCampaignId: gameSessions.starterCampaignId,
    })
    .from(gameSessions)
    .innerJoin(campaigns, eq(campaigns.id, gameSessions.campaignId))
    .where(and(eq(gameSessions.id, sessionId), eq(campaigns.userId, userId)))
    .limit(1);
  if (!row?.campaignId || !row.characterId || !row.starterCampaignId) return null;
  return {
    campaignId: row.campaignId,
    characterId: row.characterId,
    starterCampaignId: row.starterCampaignId,
    sessionId,
    userId,
  };
}

/**
 * A campaign's scope by campaign id, for the owner only. The starter campaign and the hero come
 * from the campaign's newest starter session, of `characterId` when it is given (#1906).
 * Undefined = not the caller's campaign (or no such campaign); null = the caller's campaign,
 * but it has no starter map (player-made) or no session of that hero.
 */
export async function loadCampaignMapScope(
  campaignId: string,
  userId: string,
  characterId?: string,
): Promise<MapScope | null | undefined> {
  const [owned] = await db
    .select({ id: campaigns.id })
    .from(campaigns)
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.userId, userId)))
    .limit(1);
  if (!owned) return undefined;
  const [session] = await db
    .select({
      starterCampaignId: gameSessions.starterCampaignId,
      characterId: gameSessions.characterId,
    })
    .from(gameSessions)
    .where(
      and(
        eq(gameSessions.campaignId, campaignId),
        isNotNull(gameSessions.starterCampaignId),
        isNotNull(gameSessions.characterId),
        characterId ? eq(gameSessions.characterId, characterId) : undefined,
      ),
    )
    .orderBy(desc(gameSessions.createdAt))
    .limit(1);
  if (!session?.starterCampaignId || !session.characterId) return null;
  return {
    campaignId,
    characterId: session.characterId,
    starterCampaignId: session.starterCampaignId,
    sessionId: null,
    userId,
  };
}

async function loadMap(
  starterCampaignId: string,
): Promise<{ places: MapPlace[]; edges: MapEdge[] }> {
  const places = await db
    .select({
      placeKey: storyMapPlaces.placeKey,
      name: storyMapPlaces.name,
      zoneKey: storyMapPlaces.zoneKey,
      x: storyMapPlaces.x,
      y: storyMapPlaces.y,
    })
    .from(storyMapPlaces)
    .where(eq(storyMapPlaces.campaignId, starterCampaignId))
    .orderBy(storyMapPlaces.placeKey);
  const edges = await db
    .select({
      fromKey: storyMapEdges.fromKey,
      toKey: storyMapEdges.toKey,
      label: storyMapEdges.label,
      hidden: storyMapEdges.hidden,
    })
    .from(storyMapEdges)
    .where(eq(storyMapEdges.campaignId, starterCampaignId));
  return { places, edges };
}

/** The player's progress. RLS is off (AGENTS §4): both reads join campaigns on the owner. */
async function loadProgress(scope: MapScope): Promise<MapProgress> {
  const rows = await db
    .select({
      placeKey: storyMapProgress.placeKey,
      state: storyMapProgress.state,
      visitedAt: storyMapProgress.visitedAt,
    })
    .from(storyMapProgress)
    .innerJoin(campaigns, eq(campaigns.id, storyMapProgress.campaignId))
    .where(
      and(
        eq(storyMapProgress.campaignId, scope.campaignId),
        eq(storyMapProgress.characterId, scope.characterId),
        eq(campaigns.userId, scope.userId),
      ),
    )
    // #2100: a fixed row order. The <story_map> block lists visited places in this order, and an
    // upserted row can move in storage, so without it the same state gave different prompt bytes.
    .orderBy(storyMapProgress.visitedAt, storyMapProgress.placeKey);
  const revealed = await db
    .select({ fromKey: storyMapRevealedEdges.fromKey, toKey: storyMapRevealedEdges.toKey })
    .from(storyMapRevealedEdges)
    .innerJoin(campaigns, eq(campaigns.id, storyMapRevealedEdges.campaignId))
    .where(
      and(
        eq(storyMapRevealedEdges.campaignId, scope.campaignId),
        eq(storyMapRevealedEdges.characterId, scope.characterId),
        eq(campaigns.userId, scope.userId),
      ),
    );
  return {
    rows: rows.map((row) => ({
      placeKey: row.placeKey,
      state: row.state === 'visited' ? 'visited' : 'known',
      visitedAt: row.visitedAt,
    })),
    revealed,
  };
}

/**
 * The places this session's hero has visited, newest visit first, for the Journal (#2079).
 * Owner only; empty when there is no map or nothing was visited. A failed read is logged and
 * answers empty, so the Journal still opens with its memory rows.
 */
export async function loadVisitedPlaces(
  sessionId: string,
  userId: string,
): Promise<JournalPlace[]> {
  try {
    const scope = await loadSessionMapScope(sessionId, userId);
    if (!scope) return [];
    const rows = await db
      .select({
        key: storyMapProgress.placeKey,
        name: storyMapPlaces.name,
        visitedAt: storyMapProgress.visitedAt,
      })
      .from(storyMapProgress)
      .innerJoin(campaigns, eq(campaigns.id, storyMapProgress.campaignId))
      .innerJoin(
        storyMapPlaces,
        and(
          eq(storyMapPlaces.campaignId, scope.starterCampaignId),
          eq(storyMapPlaces.placeKey, storyMapProgress.placeKey),
        ),
      )
      .where(
        and(
          eq(storyMapProgress.campaignId, scope.campaignId),
          eq(storyMapProgress.characterId, scope.characterId),
          eq(storyMapProgress.state, 'visited'),
          eq(campaigns.userId, scope.userId),
        ),
      )
      .orderBy(desc(storyMapProgress.visitedAt), desc(storyMapProgress.placeKey));
    return rows.flatMap(({ key, name, visitedAt }) =>
      visitedAt ? [{ key, name, visitedAt: visitedAt.toISOString() }] : [],
    );
  } catch (error) {
    logger.warn({ msg: 'JOURNAL_PLACES_READ_FAILED', sessionId, error });
    return [];
  }
}

/** Every place name on this session's map, listed to the DM or not. */
export async function loadMapPlaceNames(sessionId: string, userId: string): Promise<string[]> {
  const scope = await loadSessionMapScope(sessionId, userId);
  if (!scope) return [];
  return (await loadMap(scope.starterCampaignId)).places.map((place) => place.name);
}

/** Where a new game starts: the opening node's place (#2100), else the map's first place. */
async function startPlace(starterCampaignId: string, places: MapPlace[]): Promise<MapPlace | null> {
  const [node] = await db
    .select({ content: campaignChunks.content })
    .from(campaignChunks)
    .where(
      and(
        eq(campaignChunks.campaignId, starterCampaignId),
        eq(campaignChunks.chunkType, 'quest_main'),
      ),
    )
    .orderBy(campaignChunks.sequenceOrder)
    .limit(1);
  return openingNodePlace(places, node?.content ?? null) ?? authoredStartPlace(places, null);
}

/** The DM's <story_map> block for this session, or null when it has no map. */
export async function loadStoryMapDirective(input: {
  sessionId: string;
  userId: string;
  /** #2082: the opening scene is told to start at the authored start place. */
  opening?: boolean;
}): Promise<string | null> {
  const scope = await loadSessionMapScope(input.sessionId, input.userId);
  if (!scope) return null;
  const { places, edges } = await loadMap(scope.starterCampaignId);
  if (places.length === 0) return null;
  const openingPlaceKey = input.opening
    ? (await startPlace(scope.starterCampaignId, places))?.placeKey
    : undefined;
  return storyMapPromptBlock(places, edges, await loadProgress(scope), { openingPlaceKey });
}

export type ApplyPlaceResult = PlaceDecision | { accepted: false; reason: 'no_map' };

/**
 * Apply the DM's `place` for this session's campaign. Anything that does not fit the map is
 * dropped (the caller logs it); it is never an error.
 */
export async function applyStoryMapPlace(input: {
  sessionId: string;
  userId: string;
  place: unknown;
}): Promise<ApplyPlaceResult> {
  const scope = await loadSessionMapScope(input.sessionId, input.userId);
  if (!scope) return { accepted: false, reason: 'no_map' };
  const { places, edges } = await loadMap(scope.starterCampaignId);
  if (places.length === 0) return { accepted: false, reason: 'no_map' };
  const progress = await loadProgress(scope);
  const decision = decidePlace(input.place, places, edges, progress);
  if (!decision.accepted) return decision;
  await writeMove(scope, input.sessionId, decision.placeKey, edges, progress, places);
  return decision;
}

export type OpeningPlaceResult =
  | { accepted: true; placeKey: string; via: 'opening' | 'start_place' }
  | { accepted: false; reason: 'no_map' | 'already_placed' };

/**
 * #2018: the opening scene always leaves the hero on the map. The DM's `place` wins when it is a
 * place key the opening may take, or a place's name; otherwise (no place, a zone name, an unknown
 * key) the hero starts at the campaign's authored start place (`authoredStartPlace`). #2082: that
 * is the place the opening prompt set the scene in (`loadStoryMapDirective`), so a zone name the
 * DM gives does not move the hero away from it. A hero who has already visited a place (a
 * replayed opening) is left where they are.
 */
export async function applyOpeningPlace(input: {
  sessionId: string;
  userId: string;
  place: unknown;
}): Promise<OpeningPlaceResult> {
  const scope = await loadSessionMapScope(input.sessionId, input.userId);
  if (!scope) return { accepted: false, reason: 'no_map' };
  const { places, edges } = await loadMap(scope.starterCampaignId);
  if (places.length === 0) return { accepted: false, reason: 'no_map' };
  const progress = await loadProgress(scope);
  if (progress.rows.some((row) => row.state === 'visited')) {
    return { accepted: false, reason: 'already_placed' };
  }
  // A place's name counts as its key in decidePlace (#2100).
  const decision = decidePlace(input.place, places, edges, progress);
  const start = decision.accepted ? null : await startPlace(scope.starterCampaignId, places);
  const placeKey = decision.accepted ? decision.placeKey : start?.placeKey;
  if (!placeKey) return { accepted: false, reason: 'no_map' };
  const written = await writeMove(scope, input.sessionId, placeKey, edges, progress, places, {
    onlyIfUnplaced: true,
  });
  if (!written) return { accepted: false, reason: 'already_placed' };
  return { accepted: true, placeKey, via: decision.accepted ? 'opening' : 'start_place' };
}

/** One accepted move (planMove), written in one transaction for the owner only. */
async function writeMove(
  scope: MapScope,
  sessionId: string,
  placeKey: string,
  edges: MapEdge[],
  progress: MapProgress,
  places: MapPlace[],
  options: { onlyIfUnplaced?: boolean } = {},
): Promise<boolean> {
  const move = planMove(placeKey, edges, progress, places);
  // RLS is off (AGENTS §4): each write is INSERT ... SELECT FROM campaigns filtered on the
  // owner, so a row can only land on a campaign this user owns, whatever the scope said.
  const owned = sql`FROM campaigns c WHERE c.id = ${scope.campaignId}::uuid AND c.user_id = ${scope.userId}`;
  return db.transaction(async (tx) => {
    if (options.onlyIfUnplaced) {
      // Two openings for one hero at once (a double submit or a retry) must not both land:
      // the lock serialises them, and the second sees the first one's visited row.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`story-map-opening:${scope.campaignId}:${scope.characterId}`}, 0))`,
      );
      const placed = await tx.execute(sql`
        SELECT 1 FROM story_map_progress
        WHERE campaign_id = ${scope.campaignId}::uuid AND character_id = ${scope.characterId}::uuid
          AND state = 'visited'
        LIMIT 1`);
      if (placed.length > 0) return false;
    }
    const visited = await tx.execute(sql`
      INSERT INTO story_map_progress
        (campaign_id, character_id, place_key, state, first_session_id, visited_at)
      SELECT c.id, ${scope.characterId}::uuid, ${move.visit}, 'visited', ${sessionId}::uuid, now() ${owned}
      ON CONFLICT (campaign_id, character_id, place_key)
      DO UPDATE SET state = 'visited', visited_at = now()
      RETURNING place_key`);
    if (visited.length === 0) throw new Error("story map write: campaign is not the caller's");
    for (const knownKey of move.know) {
      await tx.execute(sql`
        INSERT INTO story_map_progress (campaign_id, character_id, place_key, state, first_session_id)
        SELECT c.id, ${scope.characterId}::uuid, ${knownKey}, 'known', ${sessionId}::uuid ${owned}
        ON CONFLICT (campaign_id, character_id, place_key) DO NOTHING`);
    }
    for (const edge of move.reveal) {
      await tx.execute(sql`
        INSERT INTO story_map_revealed_edges (campaign_id, character_id, from_key, to_key, session_id)
        SELECT c.id, ${scope.characterId}::uuid, ${edge.fromKey}, ${edge.toKey}, ${sessionId}::uuid ${owned}
        ON CONFLICT (campaign_id, character_id, from_key, to_key) DO NOTHING`);
    }
    return true;
  });
}

/** GET /v1/story-map/:campaignId payload (#1753). Shape posted on #1754 for the map screen. */
export interface StoryMapPayload {
  campaignId: string;
  /** False for a player-made campaign: the client shows no map. */
  available: boolean;
  /**
   * #2018: set only for a starter campaign whose map was never written (0 story_map_places
   * rows), so the client can say so in plain words. A player-made campaign has no reason.
   */
  unavailableReason?: 'no_map_rows';
  currentPlaceKey: string | null;
  zones: Array<{ key: string; name: string }>;
  places: Array<{
    key: string;
    name: string;
    zoneKey: string | null;
    x: number;
    y: number;
    state: 'known' | 'visited';
    current: boolean;
    summary: string | null;
    imageUrl: string | null;
  }>;
  edges: Array<{ from: string; to: string; label: string | null }>;
}

/** Starter campaigns already logged as having no map rows; the client refetches after every turn. */
const loggedMissingMaps = new Set<string>();

/** #2018: one log line per starter campaign per process, naming why its map is unavailable. */
function logMissingMapOnce(starterCampaignId: string): void {
  if (loggedMissingMaps.has(starterCampaignId)) return;
  loggedMissingMaps.add(starterCampaignId);
  logger.warn({
    msg: 'STORY_MAP_UNAVAILABLE',
    starterCampaignId,
    reason: 'no_map_rows',
    detail:
      'The starter campaign has 0 story_map_places rows: no ingest has written its map. ' +
      'Run lore-keeper-ingest reingest --apply for it; a bible needs a ## Routes section.',
  });
}

/** Tests only: forget which campaigns were logged. */
export function resetStoryMapUnavailableLog(): void {
  loggedMissingMaps.clear();
}

/** The map for one campaign, owner only. Undefined = not found for this caller (404). */
export async function loadStoryMapPayload(
  campaignId: string,
  userId: string,
  characterId?: string,
): Promise<StoryMapPayload | undefined> {
  const scope = await loadCampaignMapScope(campaignId, userId, characterId);
  if (scope === undefined) return undefined;
  const empty: StoryMapPayload = {
    campaignId,
    available: false,
    currentPlaceKey: null,
    zones: [],
    places: [],
    edges: [],
  };
  if (scope === null) return empty;
  const { places, edges } = await loadMap(scope.starterCampaignId);
  if (places.length === 0) {
    logMissingMapOnce(scope.starterCampaignId);
    return { ...empty, unavailableReason: 'no_map_rows' };
  }
  const view = visibleMap(places, edges, await loadProgress(scope));

  // Names of zones and each place's art and summary come from the same bible chunks the
  // story map was built from; they are matched by generateAssetKey, the key the map uses.
  const chunks = await db
    .select({
      entityName: campaignChunks.entityName,
      summary: campaignChunks.summary,
      metadata: campaignChunks.metadata,
    })
    .from(campaignChunks)
    .where(
      and(
        eq(campaignChunks.campaignId, scope.starterCampaignId),
        eq(campaignChunks.chunkType, 'location'),
      ),
    );
  const zoneNames = new Map<string, string>();
  const placeInfo = new Map<string, { summary: string | null; imageUrl: string | null }>();
  for (const chunk of chunks) {
    if (!chunk.entityName) continue;
    const key = generateAssetKey(chunk.entityName);
    const metadata = (chunk.metadata ?? {}) as Record<string, unknown>;
    if (metadata.isZone === true) zoneNames.set(key, chunk.entityName);
    else
      placeInfo.set(key, {
        summary: chunk.summary ?? null,
        imageUrl: typeof metadata.image_url === 'string' ? metadata.image_url : null,
      });
  }
  const shownZones = [...new Set(view.places.map((place) => place.zoneKey))].filter(
    (key): key is string => key !== null,
  );

  return {
    campaignId,
    available: true,
    currentPlaceKey: view.currentPlaceKey,
    zones: shownZones.map((key) => ({ key, name: zoneNames.get(key) ?? key })),
    places: view.places.map((place) => ({
      key: place.placeKey,
      name: place.name,
      zoneKey: place.zoneKey,
      x: place.x,
      y: place.y,
      state: place.state,
      current: place.current,
      summary: placeInfo.get(place.placeKey)?.summary ?? null,
      imageUrl: placeInfo.get(place.placeKey)?.imageUrl ?? null,
    })),
    edges: view.edges.map((edge) => ({ from: edge.fromKey, to: edge.toKey, label: edge.label })),
  };
}

/** A place's fight-board recipe (#1755): the scene_spec fields a fight there must use. */
export interface PlaceFightRecipe {
  placeKey: string;
  environment: string;
  size: string;
  seed: number;
}

/**
 * The recipe of the session campaign's current place, or null when there is none: no map
 * (player-made campaign, no campaign_id), or no visited place yet.
 */
export async function loadPlaceFightRecipe(
  sessionId: string,
  userId: string,
): Promise<PlaceFightRecipe | null> {
  const scope = await loadSessionMapScope(sessionId, userId);
  if (!scope) return null;
  const placeKey = currentPlaceKey(await loadProgress(scope));
  if (!placeKey) return null;
  const [row] = await db
    .select({
      environment: storyMapPlaces.fightEnv,
      size: storyMapPlaces.fightSize,
      seed: storyMapPlaces.fightSeed,
    })
    .from(storyMapPlaces)
    .where(
      and(
        eq(storyMapPlaces.campaignId, scope.starterCampaignId),
        eq(storyMapPlaces.placeKey, placeKey),
      ),
    )
    .limit(1);
  return row ? { placeKey, ...row } : null;
}
