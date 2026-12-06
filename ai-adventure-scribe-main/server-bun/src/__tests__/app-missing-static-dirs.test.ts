/**
 * Building the app must not list a static asset directory that does not exist (#1940).
 *
 * app.ts mounts @elysiajs/static on the client bundle directory and on the blog
 * assets under /var/www. With alwaysStatic: true the plugin lists its directory
 * with Bun.Glob.scan(), which has no error handling: a missing directory rejects
 * with ENOENT, and the Bun test runner reports that as an "Unhandled error
 * between tests" on whichever test happens to be running.
 *
 * This test records every directory the Glob scanner is asked to list while the
 * app is built, and fails if any of them does not exist.
 */
import { existsSync } from 'node:fs';

import { describe, expect, it } from 'bun:test';

process.env.DATABASE_URL ??= 'postgres://u1940:u1940@127.0.0.1:1/db_1940';
process.env.WORKOS_API_KEY ??= 'test-dummy-key';
process.env.WORKOS_CLIENT_ID ??= 'test-dummy-client-id';
process.env.PORT ??= '3102';
process.env.CORS_ORIGIN ??= 'http://localhost:3102';
process.env.SUPABASE_URL ??= 'http://127.0.0.1:1';
process.env.SUPABASE_ANON_KEY ??= 'test-dummy-anon';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'test-dummy-service';
process.env.RESEND_API_KEY ??= 'test-dummy-resend';

const { createApp } = (await import('../app.js')) as unknown as {
  createApp: () => unknown;
};

describe('createApp with missing static asset directories (#1940)', () => {
  it('lists only static directories that exist', async () => {
    const scanned: string[] = [];
    const originalScan = Bun.Glob.prototype.scan;
    Bun.Glob.prototype.scan = function (this: Bun.Glob, ...args: Parameters<Bun.Glob['scan']>) {
      const root = args[0];
      scanned.push(typeof root === 'string' ? root : (root?.cwd ?? '.'));
      return originalScan.apply(this, args);
    };
    try {
      createApp();
      // The static plugins list their directories asynchronously; let them settle.
      await new Promise((resolve) => setTimeout(resolve, 300));
    } finally {
      Bun.Glob.prototype.scan = originalScan;
    }
    expect(scanned.filter((dir) => !existsSync(dir))).toEqual([]);
  });
});
