import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'bun:test';

/**
 * ci.yml skips the frontend jobs unless a changed file matches the `frontend` path filter. Client
 * code and tests import some server-bun files directly; a file missing from the filter lets a PR
 * break those tests unseen until main goes red (#2237). This runs in `checks`, which is never
 * skipped.
 */
const APP_DIR = path.resolve(import.meta.dir, '..', '..');
const REPO_ROOT = path.resolve(APP_DIR, '..');
const CLIENT_ROOTS = ['src', 'shared', 'tests', 'cli', 'e2e'];
// Every quoted relative path into server-bun/src: from, import(), and vi.mock() alike.
const SERVER_IMPORT = /(['"`])(?:\.\.?\/)+(server-bun\/src\/[^'"`\s]+)\1/g;

/** The path patterns under `frontend:` in the `changes` job. */
function frontendFilter(workflow: string): string[] {
  const lines = workflow.split('\n');
  const start = lines.findIndex(
    (line, i) => /^\s+frontend:$/.test(line) && /^\s+- '/.test(lines[i + 1]),
  );
  const patterns: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\s*#/.test(line)) continue;
    const pattern = line.match(/^\s+- '([^']+)'$/);
    if (!pattern) break;
    patterns.push(pattern[1]);
  }
  return patterns;
}

/** The file behind an import such as `server-bun/src/x`, as a path from the repository root. */
function serverFile(specifier: string): string {
  const base = path.join(APP_DIR, specifier);
  const names = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    base.replace(/\.js$/, '.ts'),
    `${base}/index.ts`,
  ];
  const file = names.find((name) => statSync(name, { throwIfNoEntry: false })?.isFile());
  return path.relative(REPO_ROOT, file ?? base);
}

describe('ci.yml frontend path filter', () => {
  it('covers every server-bun file that client code or a client test imports', () => {
    const globs = frontendFilter(
      readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8'),
    ).map((pattern) => new Bun.Glob(pattern));
    const imported = new Map<string, string>();
    for (const root of CLIENT_ROOTS) {
      for (const file of new Bun.Glob('**/*.{ts,tsx,js,jsx,mjs}').scanSync(
        path.join(APP_DIR, root),
      )) {
        if (file.includes('node_modules')) continue;
        const importer = path.join(APP_DIR, root, file);
        for (const [, , specifier] of readFileSync(importer, 'utf8').matchAll(SERVER_IMPORT)) {
          imported.set(serverFile(specifier), path.relative(REPO_ROOT, importer));
        }
      }
    }
    // An empty scan or an unread filter must not pass.
    expect(globs.length).toBeGreaterThan(0);
    expect(imported.size).toBeGreaterThan(0);

    const missing = [...imported]
      .filter(([target]) => !globs.some((glob) => glob.match(target)))
      .map(([target, importer]) => `${target} (imported by ${importer})`)
      .sort();
    expect(missing).toEqual([]);
  });
});
