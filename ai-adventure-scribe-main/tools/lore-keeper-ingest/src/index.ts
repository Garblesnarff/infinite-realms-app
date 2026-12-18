#!/usr/bin/env node
/**
 * Lore Keeper Campaign Ingestion CLI
 *
 * Parses campaign files from the external repo and ingests them into Supabase
 * for use by the Lore Keeper MCP server.
 *
 * Usage:
 *   bun run ingest                      # Ingest all campaigns
 *   bun run ingest -- --campaign foo    # Ingest specific campaign
 *   bun run ingest -- --dry-run         # Preview without database changes
 *   bun run ingest -- --skip-embeddings # Skip embedding generation
 *
 *   bun run reingest -- --campaign foo --repo-path ../../../repo   # read-only diff
 *   bun run reingest -- --campaign foo --apply                     # explicit write
 *
 * `ingest` is the default command, so the option-only form above still works.
 * Each flag is declared on exactly one command — see buildProgram() and #1805.
 */

import { existsSync, statSync } from 'fs';
import { join, resolve } from 'path';
import { fileURLToPath } from 'url';

import { createClient } from '@supabase/supabase-js';
import { Command } from 'commander';
import { config } from 'dotenv';

import { chunkCampaignFiles } from './chunker.js';
import {
  initSupabase,
  testConnection,
  upsertStarterCampaign,
  deleteCampaignChunks,
  deleteCampaignRules,
  insertCampaignChunks,
  insertCampaignRules,
  listStarterCampaigns,
} from './database.js';
import { DEFAULT_CAMPAIGN_REPO_PATH } from './default-repo-path.js';
import { initOpenAI, generateEmbeddings, estimateCost } from './embeddings.js';
import {
  readCampaignFiles,
  listCampaignDirectories,
  parseOverview,
  extractTagline,
  isCampaignComplete,
} from './parser.js';
import {
  checkStoryMapAccess,
  diffPlaceKeys,
  placeKeyChangeLine,
  readExistingCampaignChunks,
  readStoryMapPlaceKeys,
  reingestCampaignChunks,
  removeStaleRows,
  progressImpactLine,
  readMapProgressImpact,
  replaceCampaignRules,
  upsertStarterCampaignPreservingState,
} from './reingest-database.js';
import { isReingestableEntityName, listStaleRows, summarizeReingestDiff } from './reingest.js';
import {
  buildStoryMapWithProblems,
  readApprovedRoutesFile,
  storyMapReportLine,
} from './story-map.js';
import { formatTableCounts } from './table-counts.js';

import type { StaleRow } from './reingest.js';
import type { StoryMap } from './story-map.js';
import type { TableCount } from './table-counts.js';
import type {
  CampaignChunk,
  CampaignRule,
  IngestOptions,
  IngestResult,
  ParsedCampaign,
} from './types.js';

// Load environment variables.
// server-bun/.env is included because that is where the Gemini credential actually lives on the
// deployed host; without it an apply run had to have the key bridged in by hand. See #1816.
config({ path: join(process.cwd(), '.env') });
config({ path: join(process.cwd(), '../../server-bun/.env') });
config({ path: join(process.cwd(), '../../.env') }); // Try parent directories
config({ path: join(process.cwd(), '../../../.env') });

export { DEFAULT_CAMPAIGN_REPO_PATH };

class MissingCompletedCampaignsError extends Error {}

/**
 * Every env var name the Gemini credential is known to live under, in precedence order.
 * `GOOGLE_GEMINI_API_KEY` is the name used by `server-bun/.env`, which is what the deployed
 * host actually has — omitting it meant an apply run could not embed at all. See #1816.
 */
export const GEMINI_KEY_NAMES = [
  'GOOGLE_AI_API_KEY',
  'GOOGLE_GEMINI_API_KEY',
  'VITE_GOOGLE_GEMINI_API_KEY',
] as const;

/** Resolve the embedding credential from any supported name. One source of truth. */
export function resolveGeminiApiKey(): string | undefined {
  for (const name of GEMINI_KEY_NAMES) {
    const value = process.env[name];
    if (value) return value;
  }
  return process.env.VITE_GEMINI_API_KEYS?.split(',')[0] || undefined;
}

export function resolveCampaignRepoPath(repoPath: string): string {
  const resolvedRepoPath = resolve(process.cwd(), repoPath);
  const campaignsPath = join(resolvedRepoPath, 'campaign-ideas');
  const campaignDirectories = existsSync(campaignsPath)
    ? listCampaignDirectories(resolvedRepoPath)
    : [];

  if (campaignDirectories.length === 0) {
    throw new Error(
      `Campaign repo path is invalid: ${resolvedRepoPath}. It must contain campaign-ideas/ with at least one campaign directory. Pass a valid path with --repo-path.`,
    );
  }

  return resolvedRepoPath;
}

/**
 * Build the CLI.
 *
 * Every flag is declared on exactly one command. The root program deliberately
 * declares NO options: when the root and a subcommand both declared `-c`/`-p`
 * (and `-v`/`-s`), the root's definitions shadowed the subcommand's, so
 * `reingest --campaign <slug> --repo-path <path>` silently received its
 * defaults instead of what the operator passed. `--campaign` being ignored was
 * the dangerous half — an `--apply` run would have processed every campaign
 * directory rather than the requested one. See #1805.
 *
 * `enablePositionalOptions()` keeps options bound to the command they follow,
 * and `ingest` is the default command so the historical option-only invocation
 * (`lore-keeper-ingest --campaign foo`) still routes to the legacy path.
 */
export function buildProgram(): Command {
  const program = new Command();

  program
    .name('lore-keeper-ingest')
    .description('Ingest campaign files into Supabase for Lore Keeper')
    .version('1.0.0')
    .enablePositionalOptions();

  program
    .command('ingest', { isDefault: true })
    .description('Ingest campaigns using the legacy delete-then-insert flow')
    .option('-c, --campaign <id>', 'Ingest a specific campaign by directory name')
    .option('-d, --dry-run', 'Preview changes without modifying database', false)
    .option('-v, --verbose', 'Show detailed output', false)
    .option('-s, --skip-embeddings', 'Skip embedding generation', false)
    .option('-p, --repo-path <path>', 'Path to the campaign repo', DEFAULT_CAMPAIGN_REPO_PATH)
    .option('-l, --list', 'List all campaigns in repo', false)
    .option('--list-ingested', 'List all ingested campaigns', false)
    .action(main);

  program
    .command('reingest')
    .description('Safely re-ingest campaigns without the legacy delete-first flow')
    .option('-c, --campaign <slug>', 'Re-ingest one campaign by slug')
    .option('--apply', 'Write the safe re-ingestion changes (dry-run by default)', false)
    .option('-v, --verbose', 'Show detailed output', false)
    .option('-s, --skip-embeddings', 'Skip embedding generation when applying', false)
    .option(
      '--remove-stale',
      'With --apply, delete existing rows the chunk set no longer matches, except rows with an image_url',
      false,
    )
    .option('-p, --repo-path <path>', 'Path to the campaign repo', DEFAULT_CAMPAIGN_REPO_PATH)
    .action(reingestCommand);

  return program;
}

// Parse only when invoked as a CLI, so the program stays importable by tests.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildProgram().parse();
}

async function main(options: {
  campaign?: string;
  dryRun: boolean;
  verbose: boolean;
  skipEmbeddings: boolean;
  repoPath: string;
  list: boolean;
  listIngested: boolean;
}): Promise<void> {
  const opts: IngestOptions = {
    dryRun: options.dryRun,
    verbose: options.verbose,
    campaignId: options.campaign,
    repoPath: options.repoPath,
    skipEmbeddings: options.skipEmbeddings,
  };

  console.log('🏰 Lore Keeper Campaign Ingestion');
  console.log('================================\n');

  // Resolve and validate repo path before any ingestion work starts.
  let repoPath: string;
  try {
    repoPath = resolveCampaignRepoPath(opts.repoPath);
  } catch (error) {
    console.error(`❌ ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }

  // List campaigns in repo
  if (options.list) {
    console.log('📚 Campaigns in repository:\n');
    const campaigns = listCampaignDirectories(repoPath);
    campaigns.forEach((c, i) => console.log(`  ${i + 1}. ${c}`));
    console.log(`\nTotal: ${campaigns.length} campaigns`);
    return;
  }

  // Initialize services
  if (!opts.dryRun) {
    const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
    const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !supabaseKey) {
      console.error('❌ Missing environment variables:');
      if (!supabaseUrl) console.error('  - SUPABASE_URL or VITE_SUPABASE_URL');
      if (!supabaseKey) console.error('  - Supabase service-role credential');
      process.exit(1);
    }

    initSupabase(supabaseUrl, supabaseKey);

    // Test connection
    const connected = await testConnection();
    if (!connected) {
      console.error('❌ Failed to connect to Supabase. Check your credentials.');
      process.exit(1);
    }
    console.log('✅ Connected to Supabase\n');
  }

  // List ingested campaigns
  if (options.listIngested) {
    if (opts.dryRun) {
      console.error('❌ Cannot list ingested campaigns in dry-run mode');
      process.exit(1);
    }

    console.log('📚 Ingested campaigns:\n');
    const campaigns = await listStarterCampaigns();
    if (campaigns.length === 0) {
      console.log('  No campaigns ingested yet.');
    } else {
      campaigns.forEach((c, i) => {
        const status = c.isPublished
          ? '✅ Published'
          : c.isComplete
            ? '📝 Complete'
            : '⏳ Incomplete';
        console.log(`  ${i + 1}. ${c.title} (${c.id}) - ${status}`);
      });
    }
    console.log(`\nTotal: ${campaigns.length} campaigns`);
    return;
  }

  // Initialize Gemini for embeddings
  if (!opts.skipEmbeddings && !opts.dryRun) {
    const googleApiKey = resolveGeminiApiKey();
    if (!googleApiKey) {
      console.error(`❌ Missing embedding credential. Set one of: ${GEMINI_KEY_NAMES.join(', ')}`);
      console.error('Use --skip-embeddings to skip embedding generation');
      process.exit(1);
    }
    initOpenAI(googleApiKey); // Uses legacy alias for Gemini
    console.log('✅ Gemini embedding client initialized\n');
  }

  // Get campaigns to ingest
  let campaignIds: string[];
  if (opts.campaignId) {
    campaignIds = [opts.campaignId];
  } else {
    campaignIds = listCampaignDirectories(repoPath);
  }

  console.log(`📋 Campaigns to process: ${campaignIds.length}\n`);

  // Process each campaign
  const results: IngestResult[] = [];

  for (const campaignId of campaignIds) {
    try {
      const result = await ingestCampaign(campaignId, repoPath, opts);
      results.push(result);

      if (result.errors.length > 0) {
        console.log(`⚠️  ${campaignId}: ${result.errors.join(', ')}`);
      } else {
        console.log(
          `✅ ${campaignId}: ${result.chunksCreated} chunks, ${result.rulesCreated} rules`,
        );
      }
      if (result.tableCounts) console.log(`   ${formatTableCounts(result.tableCounts)}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error(`❌ ${campaignId}: ${message}`);
      results.push({
        campaignId,
        title: campaignId,
        chunksCreated: 0,
        rulesCreated: 0,
        embeddingsGenerated: 0,
        errors: [message],
      });
    }
  }

  // Summary
  console.log('\n================================');
  console.log('📊 Ingestion Summary\n');

  const successful = results.filter((r) => r.errors.length === 0);
  const failed = results.filter((r) => r.errors.length > 0);

  console.log(`  Successful: ${successful.length}`);
  console.log(`  Failed:     ${failed.length}`);

  if (failed.length > 0) {
    console.log('\n  Errors:');
    failed.forEach((f) => {
      console.log(`    - ${f.campaignId}: ${f.errors.join(', ')}`);
    });
  }

  console.log(`\n  Total chunks: ${results.reduce((sum, r) => sum + r.chunksCreated, 0)}`);
  console.log(`  Total rules: ${results.reduce((sum, r) => sum + r.rulesCreated, 0)}`);
  console.log(`  Total embeddings: ${results.reduce((sum, r) => sum + r.embeddingsGenerated, 0)}`);

  if (opts.dryRun) {
    console.log('\n⚠️  DRY RUN - No changes were made to the database');
  }

  // A campaign that could not be fully ingested is not a success. See #2360.
  if (failed.length > 0) process.exitCode = 1;
}

interface ReingestCampaign {
  campaign: ParsedCampaign & { isComplete: boolean };
  chunks: CampaignChunk[];
  rules: CampaignRule[];
  /**
   * #2018: the campaign's story map, built before any write so a route naming an unknown place
   * stops this campaign before anything of it is written. Null when the bible has no `## Routes` and no routes.json sits beside it:
   * a written map turns on the DM's place gate, and with no routes the hero could not leave
   * the first zone, so no map is written for it. A map already stored is left as it is.
   * Null too when routeProblems is not empty.
   */
  storyMap: StoryMap | null;
  /**
   * #2018 follow-up: every route that names a place the parser did not find. When there is
   * one, nothing of this campaign is written; the other campaigns are still checked and written.
   */
  routeProblems: string[];
}

interface ReingestCommandOptions {
  campaign?: string;
  apply: boolean;
  verbose: boolean;
  skipEmbeddings: boolean;
  removeStale: boolean;
  repoPath: string;
}

function describeStaleRow(row: StaleRow): string {
  let action = 'apply: leave; apply with --remove-stale: delete';
  if (row.removedByApply) action = 'apply: delete (section marker)';
  else if (row.refusedByApply)
    action = 'apply: ERROR, refuses to delete an asset-linked section marker';
  else if (row.hasImageUrl) action = 'apply: leave (has image_url, never deleted)';
  return `    stale ${row.id} chunk_type=${row.chunkType} entity_name=${JSON.stringify(row.entityName)} has_image_url=${row.hasImageUrl} -> ${action}`;
}

async function reingestCommand(options: ReingestCommandOptions): Promise<void> {
  try {
    await runReingestCommand(options);
  } catch (error) {
    console.error(`❌ ${error instanceof Error ? error.message : error}`);
    process.exitCode = error instanceof MissingCompletedCampaignsError ? 2 : 1;
  }
}

function createReingestClient() {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error(
      'Re-ingestion requires a Supabase URL and service-role credential for its read-only diff and apply paths',
    );
  }

  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

function resolveReingestCampaignDirectories(repoPath: string, campaignSlug?: string): string[] {
  const directories = listCampaignDirectories(repoPath);
  if (!campaignSlug) return directories;

  const requestedSlug = campaignSlug.trim().toLowerCase();
  const matches = directories.filter((directory) => {
    const directorySlug = directory.split('/').pop()?.toLowerCase();
    return directory.toLowerCase() === requestedSlug || directorySlug === requestedSlug;
  });

  if (matches.length === 0) {
    throw new Error(
      `Campaign slug not found: ${campaignSlug}. Use the repository campaign directory name or --campaign with a listed slug.`,
    );
  }
  if (matches.length > 1) {
    throw new Error(`Campaign slug is ambiguous: ${campaignSlug} (${matches.join(', ')})`);
  }

  return matches;
}

function loadReingestCampaign(repoPath: string, campaignDirectory: string): ReingestCampaign {
  const campaignPath = join(repoPath, 'campaign-ideas', campaignDirectory);
  if (!existsSync(campaignPath)) {
    throw new Error(`Campaign directory not found: ${campaignPath}`);
  }

  const files = readCampaignFiles(campaignPath);
  if (!files.overview || !files.campaignBible) {
    throw new Error(`Missing overview or campaign bible for ${campaignDirectory}`);
  }

  const campaign = parseOverview(files.overview, campaignDirectory);
  campaign.tagline = extractTagline(files.creativeBrief, files.overview);
  campaign.creativeBrief = files.creativeBrief;
  campaign.overview = files.overview;

  const { chunks, rules, routes: bibleRoutes } = chunkCampaignFiles(campaignDirectory, files);
  const invalidMarkers = chunks.filter((chunk) => !isReingestableEntityName(chunk.entityName));
  if (invalidMarkers.length > 0) {
    throw new Error(
      `Parser emitted section markers for ${campaign.id}: ${invalidMarkers
        .map((chunk) => chunk.entityName)
        .join(', ')}`,
    );
  }

  const approvedRoutes = bibleRoutes ? null : readApprovedRoutesFile(campaignPath);
  const { map: storyMap, routeProblems } = buildStoryMapWithProblems(
    campaign.id,
    chunks,
    bibleRoutes,
    approvedRoutes,
  );

  return {
    campaign: { ...campaign, isComplete: isCampaignComplete(files) },
    chunks,
    rules,
    storyMap: storyMap.routeSource === 'none' || routeProblems.length > 0 ? null : storyMap,
    routeProblems,
  };
}

/** #2018: one report line per campaign for its story map, and the place keys it would change. */
function describeStoryMap(campaignId: string, map: StoryMap | null): string {
  return map
    ? storyMapReportLine(map)
    : `${campaignId}: story map not written (no ## Routes section and no routes.json); any map already stored is left as it is`;
}

async function runReingestCommand(options: ReingestCommandOptions): Promise<void> {
  const completedPath = join(
    resolve(process.cwd(), options.repoPath),
    'campaign-ideas',
    'Completed',
  );
  if (!existsSync(completedPath) || !statSync(completedPath).isDirectory()) {
    throw new MissingCompletedCampaignsError('no campaign-ideas/Completed in --repo-path');
  }
  const repoPath = resolveCampaignRepoPath(options.repoPath);

  const directories = resolveReingestCampaignDirectories(repoPath, options.campaign);
  const campaigns = directories.map((directory) => loadReingestCampaign(repoPath, directory));
  const client = createReingestClient();

  console.log(`🏰 Lore Keeper Safe Re-ingestion (${options.apply ? 'APPLY' : 'DRY RUN'})`);
  console.log(`Repository: ${repoPath}`);
  console.log(`Campaigns: ${campaigns.length}\n`);

  // #2018: a map write needs the service-role grant; check it before any write (#1821).
  if (campaigns.some(({ storyMap }) => storyMap)) await checkStoryMapAccess(client);

  const staleByCampaign = new Map<string, StaleRow[]>();
  for (const { campaign, chunks, rules, storyMap, routeProblems } of campaigns) {
    const existingRows = await readExistingCampaignChunks(client, campaign.id);
    const diff = summarizeReingestDiff(chunks, existingRows);
    const staleRows = listStaleRows(chunks, existingRows);
    staleByCampaign.set(campaign.id, staleRows);
    console.log(
      `${campaign.slug}: entities added=${diff.entitiesAdded}, renamed=${diff.entitiesRenamed}, unchanged=${diff.entitiesUnchanged}, image_url rows preserved=${diff.imageUrlRowsPreserved}`,
    );
    if (options.verbose || !options.apply) {
      console.log(
        `  chunks=${chunks.length}, rules=${rules.length}, existing_rows=${existingRows.length}, stale_rows=${staleRows.length}`,
      );
      for (const row of staleRows) console.log(describeStaleRow(row));
    }
    if (routeProblems.length > 0) {
      for (const problem of routeProblems) console.log(`  bad route: ${problem}`);
      console.log(
        `${campaign.id}: not written: ${routeProblems.length} bad route(s); fix them and run again`,
      );
      continue;
    }
    console.log(describeStoryMap(campaign.id, storyMap));
    if (storyMap && !options.apply) {
      const { removedKeys, addedKeys } = diffPlaceKeys(
        await readStoryMapPlaceKeys(client, campaign.id),
        storyMap,
      );
      console.log(placeKeyChangeLine(campaign.id, removedKeys, addedKeys));
      if (removedKeys.length > 0) {
        const impact = await readMapProgressImpact(client, campaign.id, removedKeys);
        console.log(progressImpactLine(campaign.id, removedKeys, impact));
      }
    }
  }

  // #2018 follow-up: a campaign with a bad route is skipped, and the run still exits 1.
  const blocked = campaigns.filter(({ routeProblems }) => routeProblems.length > 0);
  if (blocked.length > 0) {
    process.exitCode = 1;
    console.error(
      `❌ ${blocked.length} campaign(s) have bad routes and are not written: ${blocked
        .map(({ campaign }) => campaign.id)
        .join(', ')}`,
    );
  }

  if (!options.apply) {
    console.log(
      '\nDRY RUN: no database changes made. Pass --apply to write safe re-ingestion changes.',
    );
    if (options.removeStale) {
      console.log('--remove-stale only acts together with --apply; nothing was removed.');
    }
    return;
  }

  if (!options.skipEmbeddings) {
    const googleApiKey = resolveGeminiApiKey();
    if (!googleApiKey) {
      throw new Error(
        `Missing embedding credential. Set one of: ${GEMINI_KEY_NAMES.join(', ')}. ` +
          'Use --skip-embeddings to preserve existing embeddings.',
      );
    }
    initOpenAI(googleApiKey);
  }

  for (const { campaign, chunks, rules, storyMap, routeProblems } of campaigns) {
    if (routeProblems.length > 0) continue;
    const embeddings = options.skipEmbeddings
      ? []
      : await generateEmbeddings(chunks.map((chunk) => chunk.content));
    if (!options.skipEmbeddings && embeddings.length !== chunks.length) {
      throw new Error(`Embedding count mismatch for ${campaign.id}`);
    }

    await upsertStarterCampaignPreservingState(client, campaign);
    // #2018 follow-up: the chunks and the map are one transaction (reingest_campaign_write).
    const result = await reingestCampaignChunks(client, chunks, embeddings, storyMap);
    let rulesWritten = 0;
    try {
      rulesWritten = await replaceCampaignRules(client, campaign.id, rules);
    } finally {
      // Printed on failure too: a rejected rules insert must show up as written 0, not vanish.
      console.log(
        `${campaign.slug}: ${formatTableCounts([
          { table: 'campaign_chunks', attempted: result.parsedChunks, written: result.rowsWritten },
          { table: 'campaign_rules', attempted: rules.length, written: rulesWritten },
        ])}`,
      );
    }

    console.log(
      `${campaign.slug}: applied rows=${result.rowsWritten}, inserted=${result.rowsInserted}, updated=${result.rowsUpdated}, duplicate_rows_removed=${result.duplicateRowsRemoved}, section_marker_rows_removed=${result.sectionMarkerRowsRemoved}`,
    );

    // #2018: the map is written with the chunks it was built from. Before this, only the
    // four-campaign starter script wrote maps, so a re-ingested campaign kept 0 places.
    const mapResult = result.storyMap;
    if (mapResult) {
      console.log(
        `${campaign.id}: story map wrote ${mapResult.placesWritten} places and ${mapResult.edgesWritten} route rows`,
      );
      console.log(placeKeyChangeLine(campaign.id, mapResult.removedKeys, mapResult.addedKeys));
      if (mapResult.removedKeys.length > 0) {
        console.log(progressImpactLine(campaign.id, mapResult.removedKeys, mapResult));
      }
    }

    if (options.removeStale) {
      const removed = await removeStaleRows(
        client,
        campaign.id,
        staleByCampaign.get(campaign.id) || [],
      );
      console.log(
        `${campaign.slug}: stale_rows_removed=${removed.length}${
          removed.length > 0 ? ` ids=${removed.join(',')}` : ''
        }`,
      );
    }
  }
}

/**
 * Ingest a single campaign
 */
async function ingestCampaign(
  campaignId: string,
  repoPath: string,
  opts: IngestOptions,
): Promise<IngestResult> {
  const campaignPath = join(repoPath, 'campaign-ideas', campaignId);

  if (!existsSync(campaignPath)) {
    return {
      campaignId,
      title: campaignId,
      chunksCreated: 0,
      rulesCreated: 0,
      embeddingsGenerated: 0,
      errors: [`Directory not found: ${campaignPath}`],
    };
  }

  // Read campaign files
  const files = readCampaignFiles(campaignPath);
  const dirName = campaignId.split('/').pop() || '';

  // Validate required files per spec
  const missingFiles: string[] = [];
  if (!files.creativeBrief) {
    missingFiles.push('creative-brief.md');
  }
  if (!files.worldBuildingSpec) {
    missingFiles.push('world-building-spec.md');
  }
  if (!files.campaignBible) {
    missingFiles.push(`${dirName}-campaign-bible.md`);
  }
  if (!files.overview) {
    missingFiles.push(`${dirName}.md`);
  }

  if (missingFiles.length > 0) {
    return {
      campaignId,
      title: campaignId,
      chunksCreated: 0,
      rulesCreated: 0,
      embeddingsGenerated: 0,
      errors: [`missing ${missingFiles.join(', ')}`],
    };
  }

  // Parse campaign metadata
  let campaign, chunks, rules;
  try {
    campaign = parseOverview(files.overview!, campaignId);
    campaign.tagline = extractTagline(files.creativeBrief, files.overview);
    campaign.creativeBrief = files.creativeBrief;
    campaign.overview = files.overview;

    const chunkResult = chunkCampaignFiles(campaignId, files);
    chunks = chunkResult.chunks;
    rules = chunkResult.rules;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown parsing error';
    return {
      campaignId,
      title: campaignId,
      chunksCreated: 0,
      rulesCreated: 0,
      embeddingsGenerated: 0,
      errors: [`Malformed markdown: ${message}`],
    };
  }
  const isComplete = isCampaignComplete(files);

  if (opts.verbose) {
    console.log(`\n  Processing: ${campaign.title}`);
    console.log(`  Complete: ${isComplete ? 'Yes' : 'No'}`);
    console.log(`  Genre: ${campaign.genre.join(', ')}`);
    console.log(`  Difficulty: ${campaign.difficulty}`);
  }

  if (opts.verbose) {
    console.log(`  Chunks: ${chunks.length}`);
    console.log(`  Rules: ${rules.length}`);
  }

  if (opts.verbose) {
    console.log(`  Chunks: ${chunks.length}`);
    console.log(`  Rules: ${rules.length}`);
  }

  // Estimate embedding cost
  if (!opts.skipEmbeddings && !opts.dryRun) {
    const { tokens, cost } = estimateCost(chunks.map((c) => c.content));
    if (opts.verbose) {
      console.log(`  Embedding cost: ~${tokens} tokens (~$${cost.toFixed(4)})`);
    }
  }

  // Dry run - stop here
  if (opts.dryRun) {
    return {
      campaignId,
      title: campaign.title,
      chunksCreated: chunks.length,
      rulesCreated: rules.length,
      embeddingsGenerated: 0,
      errors: [],
    };
  }

  // Generate embeddings
  let embeddings: (number[] | null)[] = [];
  let embeddingsGenerated = 0;
  if (!opts.skipEmbeddings && chunks.length > 0) {
    try {
      const texts = chunks.map((c) => c.content);
      embeddings = await generateEmbeddings(texts);
      embeddingsGenerated = embeddings.length;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown embedding error';
      return {
        campaignId,
        title: campaign.title,
        chunksCreated: 0,
        rulesCreated: 0,
        embeddingsGenerated: 0,
        errors: [`Embedding generation error: ${message}`],
      };
    }
  }

  // Database operations
  let chunksCreated = 0;
  let rulesCreated = 0;
  const tableCounts: TableCount[] = [
    { table: 'campaign_chunks', attempted: chunks.length, written: 0 },
    { table: 'campaign_rules', attempted: rules.length, written: 0 },
  ];

  try {
    // Upsert campaign
    await upsertStarterCampaign({
      ...campaign,
      isComplete,
      isPublished: false, // Always start unpublished
    });

    // Delete existing chunks and rules
    await deleteCampaignChunks(campaignId);
    await deleteCampaignRules(campaignId);

    // Insert chunks and rules
    chunksCreated = await insertCampaignChunks(chunks, embeddings);
    tableCounts[0].written = chunksCreated;
    rulesCreated = await insertCampaignRules(rules);
    tableCounts[1].written = rulesCreated;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown database error';
    return {
      campaignId,
      title: campaign.title,
      chunksCreated,
      rulesCreated,
      embeddingsGenerated,
      tableCounts,
      errors: [`Database error: ${message}`],
    };
  }

  return {
    campaignId,
    title: campaign.title,
    chunksCreated,
    rulesCreated,
    embeddingsGenerated,
    tableCounts,
    errors: [],
  };
}
