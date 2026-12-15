/* eslint-disable max-lines */

import { isSectionMarkerName, normalizeEntityNameForChunkType } from './entity-name.js';
import {
  campaignChunkIdentity,
  campaignChunkSourceIdentity,
  chunkIdentity,
  chooseReingestSurvivor,
  dedupeCampaignChunks,
  hasImageUrl,
  isReingestableEntityName,
  mergeMetadataPreservingImageUrl,
} from './reingest.js';
import { embeddingProvenance } from '../../../shared/embedding-limits.js';

import type { ExistingCampaignChunk, StaleRow } from './reingest.js';
import type { StoryMap } from './story-map.js';
import type { CampaignChunk, CampaignRule, ParsedCampaign } from './types.js';
import type { SupabaseClient } from '@supabase/supabase-js';

export interface ReingestResult {
  parsedChunks: number;
  parsedEntities: number;
  rowsWritten: number;
  rowsInserted: number;
  rowsUpdated: number;
  duplicateRowsRemoved: number;
  sectionMarkerRowsRemoved: number;
}

type ChunkUpdatePayload = {
  campaign_id: string;
  chunk_type: string;
  entity_name: string | null;
  parent_entity: string | null;
  content: string;
  summary: string | null;
  metadata: Record<string, unknown>;
  source_file: string;
  source_section: string | null;
  sequence_order: number | null;
  embedding?: string;
};

function formatEmbedding(embedding: number[]): string {
  return `[${embedding.join(',')}]`;
}

function rowIdentity(row: ExistingCampaignChunk): string {
  return (
    campaignChunkIdentity(row.campaign_id, row.chunk_type, row.entity_name) ||
    campaignChunkSourceIdentity(
      row.campaign_id,
      row.chunk_type,
      row.source_file || '',
      row.source_section,
    )
  );
}

function chunkPayload(
  chunk: CampaignChunk,
  metadata: Record<string, unknown>,
  embedding: number[] | null | undefined,
): ChunkUpdatePayload {
  const entityName =
    chunk.entityName == null
      ? null
      : normalizeEntityNameForChunkType(chunk.entityName, chunk.chunkType);

  return {
    campaign_id: chunk.campaignId,
    chunk_type: chunk.chunkType,
    entity_name: entityName,
    parent_entity: chunk.parentEntity || null,
    content: chunk.content,
    summary: chunk.summary || null,
    // Re-stamp provenance only when this write also replaces the vector. Under
    // `--skip-embeddings` the row keeps its existing embedding, so the merged metadata must
    // keep the existing stamp rather than claim the current model.
    metadata: embedding ? { ...metadata, ...embeddingProvenance() } : metadata,
    source_file: chunk.sourceFile,
    source_section: chunk.sourceSection || null,
    sequence_order: chunk.sequenceOrder ?? null,
    ...(embedding ? { embedding: formatEmbedding(embedding) } : {}),
  };
}

function addCandidate(
  candidatesByIdentity: Map<string, ExistingCampaignChunk[]>,
  identity: string,
  row: ExistingCampaignChunk,
): void {
  const candidates = candidatesByIdentity.get(identity) || [];
  candidates.push(row);
  candidatesByIdentity.set(identity, candidates);
}

async function deleteRows(
  client: SupabaseClient,
  campaignId: string,
  ids: Set<string>,
  options: { onlyWithoutImageUrl?: boolean } = {},
): Promise<string[]> {
  const rowIds = [...ids];
  const deleted: string[] = [];
  for (let index = 0; index < rowIds.length; index += 100) {
    const batch = rowIds.slice(index, index + 100);
    let query = client
      .from('campaign_chunks')
      .delete()
      .eq('campaign_id', campaignId)
      .in('id', batch);
    // The DB re-checks what the caller's snapshot said: a row that gained an image_url since
    // the read is not deleted.
    if (options.onlyWithoutImageUrl) query = query.is('metadata->>image_url', null);
    const { data, error } = await query.select('id');
    if (error) throw new Error(`Failed to remove stale campaign chunks: ${error.message}`);
    deleted.push(...(data ?? []).map((row: { id: string }) => row.id));
  }
  return deleted;
}

/**
 * Delete the stale rows `--remove-stale` is allowed to delete, inside one campaign. A row with
 * an image_url is never deleted, whatever the caller passes. Returns the ids the DB deleted.
 */
export async function removeStaleRows(
  client: SupabaseClient,
  campaignId: string,
  rows: StaleRow[],
): Promise<string[]> {
  const ids = new Set(
    rows.filter((row) => row.removedByRemoveStale && !row.hasImageUrl).map((row) => row.id),
  );
  return deleteRows(client, campaignId, ids, { onlyWithoutImageUrl: true });
}

export async function readExistingCampaignChunks(
  client: SupabaseClient,
  campaignId: string,
): Promise<ExistingCampaignChunk[]> {
  const { data, error } = await client
    .from('campaign_chunks')
    .select(
      'id, campaign_id, chunk_type, entity_name, metadata, source_file, source_section, created_at',
    )
    .eq('campaign_id', campaignId);
  if (error) throw new Error(`Failed to read existing chunks for ${campaignId}: ${error.message}`);

  return (data || []) as ExistingCampaignChunk[];
}

/** What one campaign's chunk re-ingest writes, worked out before anything is written. */
interface ChunkWritePlan {
  result: ReingestResult;
  updates: Array<{ id: string; row: ChunkUpdatePayload }>;
  inserts: ChunkUpdatePayload[];
  deleteIds: string[];
}

/**
 * Re-ingest one campaign without the destructive delete-first behavior of the
 * original CLI. Legacy formatted names are matched to their clean identity,
 * so asset-bearing rows keep their UUID and image metadata.
 *
 * #2018 follow-up: the chunk rows and, when `storyMap` is given, the campaign's story map are
 * written by one call to reingest_campaign_write, one transaction: either all of it is written
 * or none of it.
 */
export async function reingestCampaignChunks(
  client: SupabaseClient,
  chunks: CampaignChunk[],
  embeddings: (number[] | null)[] = [],
  storyMap: StoryMap | null = null,
): Promise<ReingestResult & { storyMap: StoryMapWriteResult | null }> {
  const plan = await planCampaignChunkWrites(client, chunks, embeddings);
  const campaignId = chunks[0]?.campaignId ?? storyMap?.campaignId;
  if (!campaignId || (!plan && !storyMap)) return { ...emptyResult(), storyMap: null };
  if (storyMap && storyMap.campaignId !== campaignId) {
    throw new Error(`The story map of ${storyMap.campaignId} cannot be written with ${campaignId}`);
  }
  const mapResult = await writeCampaign(client, campaignId, plan, storyMap);
  return { ...(plan?.result ?? emptyResult()), storyMap: mapResult };
}

function emptyResult(): ReingestResult {
  return {
    parsedChunks: 0,
    parsedEntities: 0,
    rowsWritten: 0,
    rowsInserted: 0,
    rowsUpdated: 0,
    duplicateRowsRemoved: 0,
    sectionMarkerRowsRemoved: 0,
  };
}

/** Reads the campaign's rows and works out every update, insert and delete. Writes nothing. */
async function planCampaignChunkWrites(
  client: SupabaseClient,
  chunks: CampaignChunk[],
  embeddings: (number[] | null)[],
): Promise<ChunkWritePlan | null> {
  const parsedChunks = dedupeCampaignChunks(chunks);
  const [firstChunk] = parsedChunks;
  if (!firstChunk) return null;

  const campaignId = firstChunk.campaignId;
  if (parsedChunks.some((chunk) => chunk.campaignId !== campaignId)) {
    throw new Error('Re-ingestion accepts chunks for exactly one campaign at a time');
  }

  const existingRows = await readExistingCampaignChunks(client, campaignId);
  const candidatesByIdentity = new Map<string, ExistingCampaignChunk[]>();
  for (const row of existingRows) addCandidate(candidatesByIdentity, rowIdentity(row), row);

  const embeddingByIdentity = new Map<string, number[] | null | undefined>();
  chunks.forEach((chunk, index) =>
    embeddingByIdentity.set(chunkIdentity(chunk), embeddings[index]),
  );

  const usedIds = new Set<string>();
  const rowsToDelete = new Set<string>();
  const sectionMarkerIds = new Set<string>();
  const updates: ChunkWritePlan['updates'] = [];
  const inserts: ChunkUpdatePayload[] = [];
  let rowsInserted = 0;
  let rowsUpdated = 0;

  for (const chunk of parsedChunks) {
    if (!isReingestableEntityName(chunk.entityName)) {
      throw new Error(`Parser emitted section marker "${chunk.entityName}" for ${campaignId}`);
    }

    const normalizedEntityName =
      chunk.entityName == null
        ? null
        : normalizeEntityNameForChunkType(chunk.entityName, chunk.chunkType);
    const identity =
      campaignChunkIdentity(campaignId, chunk.chunkType, normalizedEntityName) ||
      campaignChunkSourceIdentity(
        campaignId,
        chunk.chunkType,
        chunk.sourceFile,
        chunk.sourceSection,
      );
    const candidates = (candidatesByIdentity.get(identity) || []).filter(
      (candidate) => !rowsToDelete.has(candidate.id),
    );
    const embedding = embeddingByIdentity.get(chunkIdentity(chunk));

    let mergedMetadata: Record<string, unknown> = {};
    for (const candidate of candidates.sort(
      (left, right) => Number(hasImageUrl(right.metadata)) - Number(hasImageUrl(left.metadata)),
    )) {
      mergedMetadata = mergeMetadataPreservingImageUrl(mergedMetadata, candidate.metadata);
    }
    mergedMetadata = mergeMetadataPreservingImageUrl(mergedMetadata, chunk.metadata);

    if (candidates.length > 0) {
      const survivor = chooseReingestSurvivor(candidates, normalizedEntityName);
      updates.push({ id: survivor.id, row: chunkPayload(chunk, mergedMetadata, embedding) });
      usedIds.add(survivor.id);
      rowsUpdated += 1;
      for (const candidate of candidates) {
        if (candidate.id !== survivor.id) rowsToDelete.add(candidate.id);
      }
    } else {
      inserts.push(chunkPayload(chunk, mergedMetadata, embedding));
      rowsInserted += 1;
    }
  }

  for (const row of existingRows) {
    if (
      row.entity_name &&
      isSectionMarkerName(row.entity_name) &&
      !usedIds.has(row.id) &&
      !rowsToDelete.has(row.id)
    ) {
      if (hasImageUrl(row.metadata)) {
        throw new Error(
          `Refusing to delete asset-linked section marker ${campaignId}/${row.entity_name}`,
        );
      }
      rowsToDelete.add(row.id);
      sectionMarkerIds.add(row.id);
    }
  }

  const result: ReingestResult = {
    parsedChunks: parsedChunks.length,
    parsedEntities: parsedChunks.filter((chunk) => chunk.entityName != null).length,
    rowsWritten: rowsInserted + rowsUpdated,
    rowsInserted,
    rowsUpdated,
    duplicateRowsRemoved: rowsToDelete.size - sectionMarkerIds.size,
    sectionMarkerRowsRemoved: sectionMarkerIds.size,
  };

  if (result.rowsWritten !== result.parsedChunks) {
    throw new Error(
      `Re-ingestion count mismatch for ${campaignId}: parsed ${result.parsedChunks}, wrote ${result.rowsWritten}`,
    );
  }

  return { result, updates, inserts, deleteIds: [...rowsToDelete] };
}

export async function upsertStarterCampaignPreservingState(
  client: SupabaseClient,
  campaign: ParsedCampaign & { isComplete: boolean },
): Promise<void> {
  const payload = {
    slug: campaign.slug,
    title: campaign.title,
    tagline: campaign.tagline,
    genre: campaign.genre,
    sub_genre: campaign.subGenre,
    tone: campaign.tone,
    difficulty: campaign.difficulty,
    level_range: campaign.levelRange,
    estimated_sessions: campaign.estimatedSessions,
    premise: campaign.premise,
    creative_brief: campaign.creativeBrief,
    overview: campaign.overview,
    is_complete: campaign.isComplete,
    updated_at: new Date().toISOString(),
  };

  const { data: existing, error: readError } = await client
    .from('starter_campaigns')
    .select('id')
    .eq('id', campaign.id)
    .maybeSingle();
  if (readError) throw new Error(`Failed to read campaign ${campaign.id}: ${readError.message}`);

  if (existing) {
    const { error } = await client.from('starter_campaigns').update(payload).eq('id', campaign.id);
    if (error) throw new Error(`Failed to update campaign ${campaign.id}: ${error.message}`);
    return;
  }

  const { error } = await client
    .from('starter_campaigns')
    .insert({ id: campaign.id, ...payload, is_published: false });
  if (error) throw new Error(`Failed to insert campaign ${campaign.id}: ${error.message}`);
}

export async function replaceCampaignRules(
  client: SupabaseClient,
  campaignId: string,
  rules: CampaignRule[],
): Promise<number> {
  const { error: deleteError } = await client
    .from('campaign_rules')
    .delete()
    .eq('campaign_id', campaignId);
  if (deleteError)
    throw new Error(`Failed to replace rules for ${campaignId}: ${deleteError.message}`);

  if (rules.length === 0) return 0;

  const { error: insertError } = await client.from('campaign_rules').insert(
    rules.map((rule) => ({
      campaign_id: rule.campaignId,
      rule_type: rule.ruleType,
      condition: rule.condition,
      effect: rule.effect,
      reversible: rule.reversible,
      priority: rule.priority,
      metadata: rule.metadata,
    })),
  );
  if (insertError)
    throw new Error(`Failed to insert rules for ${campaignId}: ${insertError.message}`);

  return rules.length;
}

export interface StoryMapWriteResult {
  placesWritten: number;
  edgesWritten: number;
  /** Keys in the table before this write that the new map no longer has. */
  removedKeys: string[];
  /** Keys the new map has that the table did not. */
  addedKeys: string[];
  /** Playthroughs of this campaign whose map progress named a removed key. */
  playthroughsTouched: number;
  /** Of those, the ones whose current place was a removed key: they now have none. */
  playthroughsUnplaced: number;
}

/**
 * #1821: one read of story_map_places through the ingest's own client, at the start of a run.
 * The ingest uses the service-role key; if that role has no grant on the table, PostgREST answers
 * "Could not find the table ... in the schema cache", which reads like a missing table. Stop
 * instead with one line that names the table and the grant it needs.
 */
export async function checkStoryMapAccess(client: SupabaseClient): Promise<void> {
  const { error } = await client.from('story_map_places').select('place_key').limit(1);
  if (error) {
    throw new Error(
      `Cannot read public.story_map_places with the service-role key (${error.message}). ` +
        'The ingest needs GRANT SELECT, INSERT, UPDATE, DELETE on story_map_places, ' +
        'story_map_edges, story_map_progress and story_map_revealed_edges TO service_role ' +
        '(#1821, migration 0042), or the key is wrong.',
    );
  }
}

/** The place keys a campaign's story map has in the database now. Read-only. */
export async function readStoryMapPlaceKeys(
  client: SupabaseClient,
  campaignId: string,
): Promise<string[]> {
  const { data, error } = await client
    .from('story_map_places')
    .select('place_key')
    .eq('campaign_id', campaignId);
  if (error) throw new Error(`Failed to read story map for ${campaignId}: ${error.message}`);
  return (data ?? []).map((row: { place_key: string }) => row.place_key);
}

/** Keys the new map drops and keys it adds, compared with the keys stored now. */
export function diffPlaceKeys(
  storedKeys: string[],
  map: StoryMap,
): { removedKeys: string[]; addedKeys: string[] } {
  const before = new Set(storedKeys);
  const after = new Set(map.places.map((place) => place.placeKey));
  return {
    removedKeys: [...before].filter((key) => !after.has(key)).sort(),
    addedKeys: [...after].filter((key) => !before.has(key)).sort(),
  };
}

/**
 * One report line for place keys that change on re-ingest. A removed key is also taken out of
 * player map progress (reingest_campaign_write; no foreign key does it), so the dry run and the
 * apply both print it, with progressImpactLine for the playthroughs it touches.
 */
export function placeKeyChangeLine(
  campaignId: string,
  removedKeys: string[],
  addedKeys: string[],
): string {
  if (removedKeys.length === 0 && addedKeys.length === 0) {
    return `${campaignId}: place keys unchanged`;
  }
  return `${campaignId}: place keys removed: ${removedKeys.join(', ') || 'none'}; added: ${addedKeys.join(', ') || 'none'}`;
}

/** How many playthroughs have progress on `keys`, and how many stand on one of them. Read-only. */
export async function readMapProgressImpact(
  client: SupabaseClient,
  campaignId: string,
  keys: string[],
): Promise<{ playthroughsTouched: number; playthroughsUnplaced: number }> {
  if (keys.length === 0) return { playthroughsTouched: 0, playthroughsUnplaced: 0 };
  const { data, error } = await client.rpc('story_map_progress_on_keys', {
    p_campaign_id: campaignId,
    p_keys: keys,
  });
  if (error) throw new Error(`Failed to read map progress for ${campaignId}: ${error.message}`);
  const [row] = (data ?? []) as Array<{ playthroughs: number; unplaced: number }>;
  return { playthroughsTouched: row?.playthroughs ?? 0, playthroughsUnplaced: row?.unplaced ?? 0 };
}

/** The report line for player progress on removed place keys; empty when no key is removed. */
export function progressImpactLine(
  campaignId: string,
  removedKeys: string[],
  impact: { playthroughsTouched: number; playthroughsUnplaced: number },
): string {
  if (removedKeys.length === 0) return '';
  return (
    `${campaignId}: ${impact.playthroughsTouched} playthroughs have map progress on removed place keys; ` +
    `${impact.playthroughsUnplaced} of them are at a removed place and will have no current place`
  );
}

/**
 * Write one campaign's story map alone (#1752), in one transaction with its progress clean-up.
 * Places are upserted on (campaign_id, place_key), so a re-ingest updates rows in place; places
 * the bible no longer has are deleted. Edges have no other references, so they are replaced.
 */
export async function replaceStoryMap(
  client: SupabaseClient,
  map: StoryMap,
): Promise<StoryMapWriteResult> {
  return writeCampaign(client, map.campaignId, null, map);
}

/**
 * #2018 follow-up: one call to reingest_campaign_write (db/migrations/20261214_*), so the chunk
 * rows and the map of one campaign commit together or not at all. For each removed place key,
 * player progress on it is deleted, and a playthrough standing on it is left with no current
 * place (its visited list keeps every other place).
 */
async function writeCampaign(
  client: SupabaseClient,
  campaignId: string,
  plan: ChunkWritePlan | null,
  map: StoryMap,
): Promise<StoryMapWriteResult>;
async function writeCampaign(
  client: SupabaseClient,
  campaignId: string,
  plan: ChunkWritePlan | null,
  map: StoryMap | null,
): Promise<StoryMapWriteResult | null>;
async function writeCampaign(
  client: SupabaseClient,
  campaignId: string,
  plan: ChunkWritePlan | null,
  map: StoryMap | null,
): Promise<StoryMapWriteResult | null> {
  const before = map ? await readStoryMapPlaceKeys(client, campaignId) : [];
  const { data, error } = await client.rpc('reingest_campaign_write', {
    p_campaign_id: campaignId,
    p_chunks: plan
      ? { updates: plan.updates, inserts: plan.inserts, delete_ids: plan.deleteIds }
      : null,
    p_map: map
      ? {
          places: map.places.map((place) => ({
            place_key: place.placeKey,
            name: place.name,
            zone_key: place.zoneKey,
            x: place.x,
            y: place.y,
            fight_env: place.fightEnv,
            fight_size: place.fightSize,
            fight_seed: place.fightSeed,
          })),
          edges: map.edges.map((edge) => ({
            from_key: edge.fromKey,
            to_key: edge.toKey,
            label: edge.label,
            hidden: edge.hidden,
          })),
        }
      : null,
  });
  if (error) {
    throw new Error(`Failed to write ${campaignId} (nothing of it was written): ${error.message}`);
  }
  if (!map) return null;
  const written = data as {
    removed_keys: string[];
    playthroughs_touched: number;
    playthroughs_unplaced: number;
  };
  return {
    placesWritten: map.places.length,
    edgesWritten: map.edges.length,
    removedKeys: written.removed_keys,
    addedKeys: diffPlaceKeys(before, map).addedKeys,
    playthroughsTouched: written.playthroughs_touched,
    playthroughsUnplaced: written.playthroughs_unplaced,
  };
}
