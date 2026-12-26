import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'bun:test';

// #2354: a DM turn sends nothing before the storyteller's first word. With Elysia's default the
// server closed that connection after 30 s, and the page said that the connection was lost.
// This starts the real entry file and reads the options that reach Bun.serve.

// Placeholder, as in create-app-boot-smoke.test.ts: nothing here calls Supabase.
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'test-dummy-service';

const SERVER_ROOT = new URL('../../', import.meta.url).pathname;
const CLIENT_TURN_LIMIT_FILE = new URL(
  '../../../src/features/game-session/components/game/message/use-message-handler-logic.ts',
  import.meta.url,
).pathname;

const START = `
  const serve = Bun.serve;
  Bun.serve = (options) => {
    const server = serve(options);
    const { idleTimeout, reusePort } = options;
    console.log('SERVED ' + JSON.stringify({ idleTimeout, reusePort }));
    return server;
  };
  await import('./src/index.ts');
`;

async function servedOptions(): Promise<{ idleTimeout: number; reusePort: boolean }> {
  const child = Bun.spawn(['bun', '-e', START], {
    cwd: SERVER_ROOT,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'test',
      PORT: '0',
      DATABASE_URL: 'postgres://nobody:nobody@127.0.0.1:1/none',
      WORKOS_API_KEY: 'test-dummy-key',
      WORKOS_CLIENT_ID: 'test-dummy-client-id',
      CORS_ORIGIN: 'http://localhost:3100',
      SUPABASE_URL: 'http://127.0.0.1:1',
      SUPABASE_ANON_KEY: 'test-dummy-anon',
      SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
      RESEND_API_KEY: 'test-dummy-resend',
      // Standby: no background sweeps, which would look for a database.
      IR_STANDBY: '1',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  let output = '';
  try {
    for await (const chunk of child.stdout as unknown as AsyncIterable<Uint8Array>) {
      output += new TextDecoder().decode(chunk);
      const line = output.match(/^SERVED (.*)$/m);
      if (line) return JSON.parse(line[1]);
    }
  } finally {
    child.kill('SIGKILL');
    await child.exited;
  }
  throw new Error(`The server did not start: ${output}${await new Response(child.stderr).text()}`);
}

describe('the server waits longer than the page (#2354)', () => {
  it('keeps a silent turn open past the page limit, inside the maximum of Bun', async () => {
    const clientLimit = readFileSync(CLIENT_TURN_LIMIT_FILE, 'utf8').match(
      /export const DM_TURN_TIMEOUT_MS = ([\d_]+);/,
    );
    const clientSeconds = Number(clientLimit?.[1]?.replaceAll('_', '')) / 1000;
    expect(clientSeconds).toBeGreaterThan(0);

    const served = await servedOptions();

    expect(served.idleTimeout).toBeGreaterThan(clientSeconds);
    expect(served.idleTimeout).toBeLessThanOrEqual(255);
    // The deploy handoff (#422) needs it.
    expect(served.reusePort).toBe(true);
  }, 30_000);
});
