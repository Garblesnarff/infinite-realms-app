import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, test } from 'bun:test';

/**
 * #2042 review: scripts/reingest-starter-campaigns.ts built every map with buildStoryMap, so one
 * bad route threw and stopped all four starter campaigns. It now has the rule of the `reingest`
 * command in index.ts: a bad route (or a map with no places) stops that campaign only, the
 * others are still checked, and the run exits 1. This runs the real script, dry run, with no
 * database credentials, on two starter campaign folders.
 */

const SCRIPT = join(import.meta.dir, '..', '..', '..', 'scripts', 'reingest-starter-campaigns.ts');
const BIBLE = readFileSync(
  join(import.meta.dir, '__fixtures__', 'curse-of-the-jersey-devil-locations-routes.md'),
  'utf-8',
);
const repoPath = mkdtempSync(join(tmpdir(), 'starter-reingest-'));

afterAll(() => rmSync(repoPath, { recursive: true, force: true }));

function addCampaign(relativePath: string, title: string, bible: string): void {
  const path = join(repoPath, 'campaign-ideas', relativePath);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'overview.md'), `# ${title}\n\nA test.\n`);
  writeFileSync(join(path, 'campaign-bible.md'), bible);
}

test('one bad route stops that starter campaign only; the run goes on and exits 1', () => {
  addCampaign('Completed/Horror/abyssal-descent', 'Abyssal Descent', BIBLE);
  addCampaign(
    'Completed/Intrigue/the-eternal-feast',
    'The Eternal Feast',
    BIBLE.replace(
      "- The Sawyer's Inn <-> Saint Michael's Chapel",
      "- Sawyer's Inn <-> Saint Michael's Chapel",
    ),
  );

  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !name.startsWith('SUPABASE') && !name.startsWith('VITE_SUPABASE')) {
      env[name] = value;
    }
  }
  // cwd is the fixture repo, so the script's dotenv reads no .env file.
  const run = Bun.spawnSync(['bun', SCRIPT, '--repo-path', repoPath], { cwd: repoPath, env });
  const output = `${run.stdout.toString()}\n${run.stderr.toString()}`;

  assert.equal(run.exitCode, 1, output);
  assert.match(
    output,
    /bad route: the-eternal-feast: .*names "Sawyer's Inn", which is not a place/,
  );
  assert.match(output, /the-eternal-feast: not written: 1 problem\(s\)/);
  assert.match(output, /abyssal-descent: \d+ chunks/);
  assert.match(output, /abyssal-descent: story map 25 places, 5 zones, 25 routes/);
  assert.doesNotMatch(output, /the-eternal-feast: \d+ chunks/);
  assert.match(output, /No database changes made/);
});
