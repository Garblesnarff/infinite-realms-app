#!/usr/bin/env bun
/* eslint-disable no-console */
/**
 * Safely re-ingest the four starter campaign bibles after the parser fix.
 *
 * Dry-run is the default. The Hetzner operator must pass --apply explicitly.
 * This script never uses the destructive delete-first ingestion path; existing
 * campaign_chunks rows are matched by their cleaned identity and keep any
 * existing metadata.image_url values.
 *
 * Example:
 *   bun scripts/reingest-starter-campaigns.ts --repo-path ../infinite-realms
 *   bun scripts/reingest-starter-campaigns.ts --repo-path ../infinite-realms --apply
 */

import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { config } from 'dotenv';

import { getOpenRouterModelCandidates } from '../server-bun/src/services/llm-model-config.ts';
import { getModelPricing } from '../server-bun/src/services/model-pricing.ts';
import { chunkCampaignFiles } from '../tools/lore-keeper-ingest/src/chunker.ts';
import {
  estimateCost,
  generateEmbeddings,
  initGemini,
} from '../tools/lore-keeper-ingest/src/embeddings.ts';
import {
  extractTagline,
  isCampaignComplete,
  parseOverview,
  readCampaignFiles,
} from '../tools/lore-keeper-ingest/src/parser.ts';
import {
  reingestCampaignChunks,
  replaceCampaignRules,
  checkStoryMapAccess,
  diffPlaceKeys,
  placeKeyChangeLine,
  progressImpactLine,
  readMapProgressImpact,
  readStoryMapPlaceKeys,
  upsertStarterCampaignPreservingState,
} from '../tools/lore-keeper-ingest/src/reingest-database.ts';
import { isReingestableEntityName } from '../tools/lore-keeper-ingest/src/reingest.ts';
import {
  buildStoryMapWithProblems,
  placesAndZones,
  proposeRoutes,
  readApprovedRoutesFile,
  routesFileJson,
  storyMapReportLine,
  type ChatCompletion,
  type StoryMap,
} from '../tools/lore-keeper-ingest/src/story-map.ts';

import type {
  CampaignChunk,
  CampaignRule,
  ParsedCampaign,
  StoryMapRoute,
} from '../tools/lore-keeper-ingest/src/types.ts';

config();
config({ path: join(process.cwd(), 'server-bun/.env') });

const STARTER_CAMPAIGNS = [
  {
    id: 'abyssal-descent',
    relativePath: 'Completed/Horror/abyssal-descent',
  },
  {
    id: 'academy-of-arcane-gastronomy',
    relativePath: 'Completed/Fantasy/academy-of-arcane-gastronomy',
  },
  {
    id: 'the-eternal-feast',
    relativePath: 'Completed/Intrigue/the-eternal-feast',
  },
  {
    id: 'a-midsummer-nights-chaos',
    relativePath: 'Completed/Fantasy/a-midsummer-nights-chaos',
  },
] as const;

interface LoadedCampaign {
  campaign: ParsedCampaign & { isComplete: boolean };
  chunks: CampaignChunk[];
  rules: CampaignRule[];
  campaignPath: string;
  bible: string;
  /** Routes from the bible's `## Routes` section; null when it has none. */
  bibleRoutes: StoryMapRoute[] | null;
  /** Routes from an approved routes.json beside the bible; read only when the bible has none. */
  approvedRoutes: StoryMapRoute[] | null;
}

function loadCampaign(repoPath: string, campaignId: string, relativePath: string): LoadedCampaign {
  const campaignPath = join(repoPath, 'campaign-ideas', relativePath);
  const files = readCampaignFiles(campaignPath);
  if (!files.overview || !files.campaignBible) {
    throw new Error(`Missing overview or campaign bible for ${campaignId}: ${campaignPath}`);
  }

  const campaign = parseOverview(files.overview, campaignId);
  campaign.tagline = extractTagline(files.creativeBrief, files.overview);
  campaign.creativeBrief = files.creativeBrief;
  campaign.overview = files.overview;

  const { chunks, rules, routes: bibleRoutes } = chunkCampaignFiles(campaignId, files);
  const invalidMarkers = chunks.filter((chunk) => !isReingestableEntityName(chunk.entityName));
  if (invalidMarkers.length > 0) {
    throw new Error(
      `Parser emitted section markers for ${campaignId}: ${invalidMarkers
        .map((chunk) => chunk.entityName)
        .join(', ')}`,
    );
  }

  return {
    campaign: { ...campaign, isComplete: isCampaignComplete(files) },
    chunks,
    rules,
    campaignPath,
    bible: files.campaignBible,
    bibleRoutes,
    approvedRoutes: bibleRoutes ? null : readApprovedRoutesFile(campaignPath),
  };
}

interface Options {
  repoPath?: string;
  apply: boolean;
  proposeRoutes: boolean;
  skipEmbeddings: boolean;
  verbose: boolean;
}

function parseOptions(argv: string[]): Options {
  const options: Options = {
    apply: false,
    proposeRoutes: false,
    skipEmbeddings: false,
    verbose: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--apply') {
      options.apply = true;
    } else if (argument === '--propose-routes') {
      options.proposeRoutes = true;
    } else if (argument === '--skip-embeddings') {
      options.skipEmbeddings = true;
    } else if (argument === '--verbose' || argument === '-v') {
      options.verbose = true;
    } else if (argument === '--repo-path' || argument === '-r') {
      const repoPath = argv[index + 1];
      if (!repoPath) throw new Error(`${argument} requires a path`);
      options.repoPath = repoPath;
      index += 1;
    } else if (argument.startsWith('--repo-path=')) {
      options.repoPath = argument.slice('--repo-path='.length);
      if (!options.repoPath) throw new Error('--repo-path requires a path');
    } else if (argument === '--help' || argument === '-h') {
      console.log(
        'Usage: bun scripts/reingest-starter-campaigns.ts --repo-path <path> [--apply | --propose-routes] [--skip-embeddings] [--verbose]',
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${argument}`);
    }
  }

  return options;
}

async function main(options: Options): Promise<void> {
  if (!options.repoPath) {
    throw new Error('Pass --repo-path pointing at the infinite-realms content submodule');
  }

  const repoPath = resolve(options.repoPath);
  // A missing bible folder for one campaign must not fail the other three:
  // report it clearly and continue with the campaigns that did load.
  const loadedCampaigns: LoadedCampaign[] = [];
  for (const { id, relativePath } of STARTER_CAMPAIGNS) {
    try {
      loadedCampaigns.push(loadCampaign(repoPath, id, relativePath));
    } catch (error) {
      console.error(
        `SKIP ${id}: bible folder missing or unreadable at ${join(repoPath, 'campaign-ideas', relativePath)} — ${error instanceof Error ? error.message : error}`,
      );
    }
  }
  if (loadedCampaigns.length === 0) {
    throw new Error('No starter campaign bibles loaded; nothing to do.');
  }

  if (options.proposeRoutes) {
    await proposeRoutesForCampaigns(loadedCampaigns);
    return;
  }

  // #2018 follow-up, same rule as tools/lore-keeper-ingest/src/index.ts: a route that names an
  // unknown place, or a map with no places, stops that campaign before any of it is written.
  // The other campaigns are still checked and written, and the run exits 1.
  const storyMaps = new Map<string, StoryMap>();
  const blocked: string[] = [];
  for (const loaded of loadedCampaigns) {
    const { map, routeProblems } = buildStoryMapWithProblems(
      loaded.campaign.id,
      loaded.chunks,
      loaded.bibleRoutes,
      loaded.approvedRoutes,
    );
    // This script writes a map for every campaign, with routes or not; the builder checks for no
    // places only when there are routes.
    if (map.routeSource === 'none' && map.places.length === 0) {
      routeProblems.push(
        `${loaded.campaign.id}: the story map has no places; nothing of it is written`,
      );
    }
    if (routeProblems.length > 0) {
      for (const problem of routeProblems) console.error(`  bad route: ${problem}`);
      console.error(
        `${loaded.campaign.id}: not written: ${routeProblems.length} problem(s); fix them and run again`,
      );
      blocked.push(loaded.campaign.id);
      continue;
    }
    storyMaps.set(loaded.campaign.id, map);
  }
  if (blocked.length > 0) {
    process.exitCode = 1;
    console.error(`❌ ${blocked.length} campaign(s) are not written: ${blocked.join(', ')}`);
  }
  const writable = loadedCampaigns.filter(({ campaign }) => storyMaps.has(campaign.id));

  console.log(`${options.apply ? 'APPLY' : 'DRY RUN'}: ${repoPath}`);
  for (const { campaign, chunks, rules } of writable) {
    const { tokens } = estimateCost(chunks.map((chunk) => chunk.content));
    console.log(
      `${campaign.id}: ${chunks.length} chunks (${chunks.filter((chunk) => chunk.entityName).length} entities), ${rules.length} rules, ~${tokens} embedding tokens`,
    );
    console.log(storyMapReportLine(storyMaps.get(campaign.id)!));
  }

  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!options.apply) {
    // #1752 follow-up: the dry run also names the place keys a re-ingest would rename, read-only,
    // when database credentials are present. Without them it says it could not compare.
    if (supabaseUrl && serviceRoleKey) {
      const { createClient } = await import('@supabase/supabase-js');
      const readClient = createClient(supabaseUrl, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      await checkStoryMapAccess(readClient);
      for (const { campaign } of writable) {
        const map = storyMaps.get(campaign.id)!;
        const { removedKeys, addedKeys } = diffPlaceKeys(
          await readStoryMapPlaceKeys(readClient, campaign.id),
          map,
        );
        console.log(placeKeyChangeLine(campaign.id, removedKeys, addedKeys));
        if (removedKeys.length > 0) {
          const impact = await readMapProgressImpact(readClient, campaign.id, removedKeys);
          console.log(progressImpactLine(campaign.id, removedKeys, impact));
        }
      }
    } else {
      console.log(
        'Place key changes: not compared (no Supabase URL and service-role credential in this run).',
      );
    }
    console.log('No database changes made. Pass --apply on Hetzner after reviewing this output.');
    return;
  }

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('A Supabase URL and service-role credential are required for --apply');
  }

  const { createClient } = await import('@supabase/supabase-js');
  const client = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  // #1821: before any write, so a missing grant stops the run with nothing half-written.
  await checkStoryMapAccess(client);

  if (!options.skipEmbeddings) {
    const googleApiKey =
      process.env.GOOGLE_AI_API_KEY ||
      process.env.VITE_GOOGLE_GEMINI_API_KEY ||
      process.env.VITE_GEMINI_API_KEYS?.split(',')[0];
    if (!googleApiKey)
      throw new Error('A Google AI embedding key is required unless --skip-embeddings is set');
    initGemini(googleApiKey);
  }

  for (const { campaign, chunks, rules } of writable) {
    const embeddings = options.skipEmbeddings
      ? []
      : await generateEmbeddings(chunks.map((chunk) => chunk.content));
    if (!options.skipEmbeddings && embeddings.length !== chunks.length) {
      throw new Error(`Embedding count mismatch for ${campaign.id}`);
    }

    await upsertStarterCampaignPreservingState(client, campaign);
    // #2018 follow-up: the chunks and the map are written in one transaction.
    const result = await reingestCampaignChunks(
      client,
      chunks,
      embeddings,
      storyMaps.get(campaign.id)!,
    );
    await replaceCampaignRules(client, campaign.id, rules);
    const mapResult = result.storyMap!;
    console.log(
      `${campaign.id}: story map wrote ${mapResult.placesWritten} places and ${mapResult.edgesWritten} route rows`,
    );
    console.log(placeKeyChangeLine(campaign.id, mapResult.removedKeys, mapResult.addedKeys));
    if (mapResult.removedKeys.length > 0) {
      console.log(progressImpactLine(campaign.id, mapResult.removedKeys, mapResult));
    }

    console.log(
      `${campaign.id}: wrote ${result.rowsWritten}/${result.parsedChunks}, inserted ${result.rowsInserted}, updated ${result.rowsUpdated}, removed ${result.duplicateRowsRemoved} duplicates and ${result.sectionMarkerRowsRemoved} section markers`,
    );
    if (options.verbose) console.log(JSON.stringify(result, null, 2));
  }
}

/** One OpenRouter chat call. Asks for usage accounting so the reply carries its own cost. */
const openRouterCompletion: ChatCompletion = async ({ model, system, user }) => {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error('OPENROUTER_API_KEY is required for --propose-routes');
  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      usage: { include: true },
    }),
  });
  if (!response.ok) throw new Error(`OpenRouter ${response.status}: ${await response.text()}`);
  const body = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
  };
  return {
    text: body.choices?.[0]?.message?.content ?? '',
    inputTokens: body.usage?.prompt_tokens ?? 0,
    outputTokens: body.usage?.completion_tokens ?? 0,
    ...(typeof body.usage?.cost === 'number' ? { costUsd: body.usage.cost } : {}),
  };
};

/**
 * --propose-routes (#1752): one model call per campaign whose bible has no `## Routes` section.
 * Writes routes.proposed.json beside the bible for a person to check and rename to routes.json.
 * Ingest never reads the proposed file. No database access.
 */
async function proposeRoutesForCampaigns(loadedCampaigns: LoadedCampaign[]): Promise<void> {
  const model = getOpenRouterModelCandidates()[0];
  for (const loaded of loadedCampaigns) {
    if (loaded.bibleRoutes) {
      console.log(`${loaded.campaign.id}: the bible has a ## Routes section; nothing to propose`);
      continue;
    }
    const placeNames = placesAndZones(loaded.chunks).places.map((place) => place.name);
    const result = await proposeRoutes(
      loaded.bible,
      placeNames,
      model,
      openRouterCompletion,
      getModelPricing(model),
    );
    const path = join(loaded.campaignPath, 'routes.proposed.json');
    writeFileSync(path, routesFileJson(result.routes));
    const cost =
      result.costUsd == null
        ? 'cost unknown (no price for this model)'
        : `$${result.costUsd.toFixed(5)}`;
    console.log(
      `${loaded.campaign.id}: proposed ${result.routes.length} routes with ${result.model} (${result.inputTokens} input + ${result.outputTokens} output tokens, ${cost}) -> ${path}`,
    );
  }
  console.log(
    'Check each routes.proposed.json, then rename it to routes.json. Ingest reads only routes.json.',
  );
}

main(parseOptions(process.argv.slice(2))).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
