/* eslint-disable no-console */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, beforeAll, beforeEach, mock, test } from 'bun:test';

// Same module-mock cleanup as index.ingest-exit.test.ts: restore the real Supabase client.
const realSupabase = createRequire(import.meta.url)('@supabase/supabase-js');
mock.module('@supabase/supabase-js', () => realSupabase);

const { buildProgram } = await import('./index.js');

/**
 * #2018: the 12-13 re-ingest gave Curse of the Jersey Devil 5 zones, 25 places and 25 routes, but
 * the general `reingest` command never wrote a story map, so the game said "Map unavailable".
 * These tests run the real `reingest` command (real parser, chunker and map builder) on the
 * campaign's real `## Locations` and `## Routes` sections (the fixture is copied verbatim from the
 * content repo at fbe28074) against a local fake of the REST endpoint, and read what it wrote.
 */

const CAMPAIGN = 'curse-of-the-jersey-devil';
const BIBLE = readFileSync(
  join(import.meta.dir, '__fixtures__', 'curse-of-the-jersey-devil-locations-routes.md'),
  'utf-8',
);

let server: ReturnType<typeof Bun.serve>;
let writes: Array<{ method: string; table: string; body: unknown }> = [];

const savedEnv = {
  SUPABASE_URL: process.env.SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
};
const createdRepos: string[] = [];

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const table = url.pathname.replace('/rest/v1/', '');
      if (request.method === 'GET') return json([]);
      const text = await request.text();
      writes.push({ method: request.method, table, body: text ? JSON.parse(text) : null });
      if (table.startsWith('rpc/')) return json(null);
      return request.method === 'DELETE' ? json([]) : new Response(null, { status: 201 });
    },
  });
  process.env.SUPABASE_URL = `http://127.0.0.1:${server.port}`;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'local-test-service-role';
});

afterAll(() => {
  void server.stop(true);
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

beforeEach(() => {
  writes = [];
  process.exitCode = 0;
});

afterEach(() => {
  while (createdRepos.length > 0) {
    const repoPath = createdRepos.pop();
    if (repoPath) rmSync(repoPath, { recursive: true, force: true });
  }
  process.exitCode = 0;
});

function createRepo(bible: string): string {
  const repoPath = mkdtempSync(join(tmpdir(), 'lore-keeper-map-'));
  createdRepos.push(repoPath);
  const campaignPath = join(repoPath, 'campaign-ideas', 'Completed', 'Horror', CAMPAIGN);
  mkdirSync(campaignPath, { recursive: true });
  writeFileSync(join(campaignPath, 'overview.md'), '# Curse of the Jersey Devil\n\nA test.\n');
  writeFileSync(join(campaignPath, 'campaign-bible.md'), bible);
  return repoPath;
}

async function runReingest(bible: string, args: string[]): Promise<string> {
  const output: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...parts: unknown[]) => void output.push(parts.join(' '));
  console.error = (...parts: unknown[]) => void output.push(parts.join(' '));
  try {
    await buildProgram().parseAsync(
      ['reingest', '--campaign', CAMPAIGN, '--repo-path', createRepo(bible), ...args],
      { from: 'user' },
    );
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
  return output.join('\n');
}

test('--apply writes the Jersey Devil story map: 25 places in 5 zones and 25 two-way routes', async () => {
  const output = await runReingest(BIBLE, ['--apply', '--skip-embeddings']);

  assert.ok(!process.exitCode, output);
  assert.match(
    output,
    /curse-of-the-jersey-devil: story map 25 places, 5 zones, 25 routes from bible/,
  );
  assert.match(output, /curse-of-the-jersey-devil: story map wrote 25 places and 50 route rows/);

  const placeWrites = writes.filter((w) => w.table === 'story_map_places' && w.method === 'POST');
  assert.equal(placeWrites.length, 1);
  const places = placeWrites[0]!.body as Array<Record<string, unknown>>;
  assert.equal(places.length, 25);
  assert.ok(places.every((place) => place.campaign_id === CAMPAIGN));
  assert.deepEqual([...new Set(places.map((place) => place.zone_key))].sort(), [
    'leeds-point',
    'the-cedar-swamps',
    'the-devil-reach',
    'the-ironworks-ghost-town',
    'the-pine-barrens-wilderness',
  ]);
  const inn = places.find((place) => place.place_key === 'the-sawyer-inn');
  assert.equal(inn?.name, "The Sawyer's Inn");
  assert.equal(inn?.zone_key, 'leeds-point');

  const edgeWrites = writes.filter((w) => w.table === 'rpc/replace_story_map_edges');
  assert.equal(edgeWrites.length, 1);
  const { p_campaign_id, p_edges } = edgeWrites[0]!.body as {
    p_campaign_id: string;
    p_edges: Array<{ from_key: string; to_key: string; label: string | null }>;
  };
  assert.equal(p_campaign_id, CAMPAIGN);
  assert.equal(p_edges.length, 50);
  const placeKeys = new Set(places.map((place) => place.place_key));
  assert.ok(p_edges.every((edge) => placeKeys.has(edge.from_key) && placeKeys.has(edge.to_key)));
  assert.deepEqual(
    p_edges
      .filter((edge) => edge.from_key === 'the-sawyer-inn')
      .map((edge) => edge.to_key)
      .sort(),
    ['saint-michael-chapel', 'the-boundary-stones', 'town-hall-archive'],
  );
});

test('the dry run prints the map line and the place keys it would add, and writes nothing', async () => {
  const output = await runReingest(BIBLE, []);

  assert.ok(!process.exitCode, output);
  assert.match(
    output,
    /curse-of-the-jersey-devil: story map 25 places, 5 zones, 25 routes from bible/,
  );
  assert.match(
    output,
    /curse-of-the-jersey-devil: place keys removed: none; added: .*the-sawyer-inn/,
  );
  assert.deepEqual(writes, []);
});

test('a bible with places but no routes keeps no map: nothing is written to the map tables', async () => {
  const routeless = BIBLE.slice(0, BIBLE.indexOf('## Routes'));
  const output = await runReingest(routeless, ['--apply', '--skip-embeddings']);

  assert.ok(!process.exitCode, output);
  assert.match(
    output,
    /curse-of-the-jersey-devil: story map not written \(no ## Routes section and no routes\.json\)/,
  );
  assert.deepEqual(
    writes.filter((w) => w.table.includes('story_map')),
    [],
  );
});

test('a route naming a place the bible does not have stops the run before any write', async () => {
  const broken = BIBLE.replace(
    "- The Sawyer's Inn <-> Saint Michael's Chapel",
    "- Sawyer's Inn <-> Saint Michael's Chapel",
  );
  const output = await runReingest(broken, ['--apply', '--skip-embeddings']);

  assert.equal(process.exitCode, 1);
  assert.match(output, /names "Sawyer's Inn", which is not a place the parser found/);
  assert.deepEqual(writes, []);
});
