/**
 * #1941: a premium clip that the provider does not finish costs the player nothing.
 *
 * What is real: PostgreSQL and its `ai_usage` rows, AIUsageService, the plan lookup, the request
 * pipeline, the voice route, a listening server, a client that leaves, and the provider call over
 * HTTP to a local stand-in host. Faked: the sign-in, and the clock for the long waits.
 */
import { once } from 'node:events';
import { createServer } from 'node:http';

import { afterAll, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { Elysia } from 'elysia';

import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

import type { TtsRouteOptions } from '../tts.js';
import type { AddressInfo } from 'node:net';

process.env.NODE_ENV ??= 'test';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';
process.env.CORS_ORIGIN ??= 'http://localhost:8891';
process.env.PORT ??= '8894';

const { createRequestPipelineApp } = await importWithRealDb(
  () => import('../../../http-pipeline.js'),
);
const { createTtsRoutes } = await importWithRealDb(() => import('../tts.js'));

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (done: () => boolean | Promise<boolean>): Promise<void> => {
  let ok = await done();
  for (let i = 0; i < 200 && !ok; i += 1) {
    await sleep(10);
    ok = await done();
  }
  expect(ok).toBe(true);
};
const laterBy = (ms: number): void => {
  setSystemTime(new Date(Date.now() + ms));
};

type Clip = (push: (bytes: number) => void, end: () => void, lose: () => void) => unknown;
let clip: Clip = (_push, end) => end();
let beforeHeaders: () => Promise<void> = async () => {};
let emptyAnswer = false;
let calls = 0;
let callsCutOff = 0;
const userIds: string[] = [];

/** The stand-in host sends its headers at once. `lose` closes the connection inside the clip. */
const host = hasRealDb
  ? createServer(async (request, response) => {
      response.on('close', () => {
        if (!response.writableFinished) callsCutOff += 1;
      });
      request.resume();
      await beforeHeaders();
      response.writeHead(200, {
        'content-type': 'audio/mpeg',
        ...(emptyAnswer ? { 'content-length': '0' } : {}),
      });
      response.flushHeaders();
      calls += 1;
      if (emptyAnswer) return void response.end();
      await clip(
        (bytes) => void response.write(Buffer.alloc(bytes, 7)),
        () => void response.end(),
        () => void response.destroy(),
      );
    }).listen(0, '127.0.0.1')
  : null;
if (host) await once(host, 'listening');

const app = hasRealDb
  ? createRequestPipelineApp()
      .use(
        createTtsRoutes({
          auth: new Elysia({ name: 'test-lost-clip-auth' }).derive(
            { as: 'scoped' },
            ({ request }) => ({
              user: { userId: request.headers.get('x-test-user') ?? '', plan: 'pro' },
            }),
          ) as unknown as TtsRouteOptions['auth'],
          rateLimit: new Elysia({
            name: 'test-lost-clip-limit',
          }) as unknown as TtsRouteOptions['rateLimit'],
          providers: [
            {
              id: 'elevenlabs',
              modelId: () => 'test-voice-model',
              credential: () => 'test-key',
              requestUrl: () => `http://127.0.0.1:${(host!.address() as AddressInfo).port}/voice`,
              headers: () => ({}),
              fallbackVoiceId: () => null,
              costUsd: (characters) => (characters * 0.05) / 1000,
            },
          ],
          providerId: 'elevenlabs',
        }),
      )
      .listen(0)
  : null;

const TEXT = 'The lantern flickers. '.repeat(10); // 220 characters, 3 units

async function newLegend(): Promise<string> {
  const id = testId('lost-clip-user');
  userIds.push(id);
  await realDb().execute(
    sql`INSERT INTO users (id, email, plan) VALUES (${id}, 'lost-clip@example.test', 'pro')`,
  );
  return id;
}

const speak = (user: string, signal?: AbortSignal): Promise<Response> =>
  fetch(`http://localhost:${app!.server!.port}/v1/ai-proxy/voice/voice-1`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-test-user': user },
    body: JSON.stringify({ text: TEXT }),
    signal,
  });

async function units(user: string): Promise<number[]> {
  const rows = (await realDb().execute(
    sql`SELECT units FROM ai_usage WHERE user_id = ${user} AND type = 'voice' AND units <> 0
        ORDER BY id`,
  )) as unknown as Array<{ units: number }>;
  return rows.map((row) => Number(row.units));
}
const paid = async (user: string): Promise<number> =>
  (await units(user)).reduce((sum, value) => sum + value, 0);

describeWithDb('a premium clip that never finishes (#1941)', () => {
  beforeEach(() => {
    setSystemTime();
    calls = 0;
    callsCutOff = 0;
    beforeHeaders = async () => {};
    emptyAnswer = false;
  });

  afterAll(async () => {
    setSystemTime();
    await app!.stop(true);
    host!.closeAllConnections();
    host!.close();
    for (const id of userIds) {
      await realDb().execute(sql`DELETE FROM ai_usage WHERE user_id = ${id}`);
      await realDb().execute(sql`DELETE FROM users WHERE id = ${id}`);
    }
    await closeRealDb();
  });

  test('the first part comes, then the provider is silent and the client gives up: no charge', async () => {
    const user = await newLegend();
    clip = (push) => push(64);
    const client = new AbortController();
    const reader = (await speak(user, client.signal)).body!.getReader();
    expect((await reader.read()).value?.byteLength).toBe(64);
    expect(await paid(user)).toBe(220);
    await sleep(50);

    laterBy(10_000);
    client.abort();
    await until(async () => (await paid(user)) === 0);
    await until(() => callsCutOff === 1);
    await sleep(100);
    expect(await units(user)).toEqual([220, -220]);
  });

  test('the provider goes away in the middle: no charge, and the client sees a broken clip', async () => {
    const user = await newLegend();
    clip = async (push, _end, lose) => {
      push(64);
      await sleep(100);
      lose();
    };
    const response = await speak(user);
    await expect(response.arrayBuffer()).rejects.toThrow();
    await until(async () => (await paid(user)) === 0);
    await sleep(50);
    expect(await units(user)).toEqual([220, -220]);
  });

  test('the headers come late and no audio follows: the two waits count as one', async () => {
    const user = await newLegend();
    clip = () => {};
    beforeHeaders = async () => laterBy(5_000);
    const client = new AbortController();
    void speak(user, client.signal).catch(() => {});
    await until(() => calls === 1);
    await sleep(50);
    laterBy(5_000);
    client.abort();
    await until(async () => (await paid(user)) === 0);
    expect(await units(user)).toEqual([220, -220]);
  });

  test('a player who stops before the first audio of a healthy call still pays, as before', async () => {
    const user = await newLegend();
    clip = () => {};
    const client = new AbortController();
    void speak(user, client.signal).catch(() => {});
    await until(() => calls === 1);
    await sleep(50);
    client.abort();
    await until(() => callsCutOff === 1);
    await sleep(100);
    expect(await units(user)).toEqual([220]);
  });

  test.each([false, true])('a 200 with no audio in it (no body: %p): no charge', async (noBody) => {
    const user = await newLegend();
    emptyAnswer = noBody;
    clip = (_push, end) => end();
    const response = await speak(user);
    expect((await response.arrayBuffer()).byteLength).toBe(0);
    await until(async () => (await paid(user)) === 0);
    expect(await units(user)).toEqual([220, -220]);
  });

  test('a clip that drips for a minute until the client gives up: no charge', async () => {
    const user = await newLegend();
    let push!: (bytes: number) => void;
    clip = (send) => {
      push = send;
      push(8);
    };
    const client = new AbortController();
    const reader = (await speak(user, client.signal)).body!.getReader();
    await reader.read();
    for (let i = 0; i < 9; i += 1) {
      await sleep(30);
      laterBy(6_500);
      push(8);
      await reader.read();
    }
    await sleep(30);
    client.abort();
    await until(async () => (await paid(user)) === 0);
    expect(await units(user)).toEqual([220, -220]);
  });

  test('a clip that comes in full is paid once, also with pauses in it', async () => {
    const user = await newLegend();
    clip = async (push, end) => {
      push(64);
      await sleep(60);
      push(64);
      end();
    };
    const response = await speak(user);
    expect((await response.arrayBuffer()).byteLength).toBe(128);
    await sleep(100);
    expect(await units(user)).toEqual([220]);
  });

  test('a player who stops a clip that is coming still pays for it, as before', async () => {
    const user = await newLegend();
    clip = (push) => push(64);
    const client = new AbortController();
    const reader = (await speak(user, client.signal)).body!.getReader();
    await reader.read();
    client.abort();
    await until(() => callsCutOff === 1);
    await sleep(100);
    expect(await units(user)).toEqual([220]);
  });

  test('a client that does not read, waits a minute and leaves still pays', async () => {
    const user = await newLegend();
    clip = (push) => {
      for (let i = 0; i < 64; i += 1) push(1 << 20);
    };
    const client = new AbortController();
    const response = await speak(user, client.signal);
    expect(response.status).toBe(200);
    await sleep(300);
    laterBy(60_000);
    client.abort();
    await until(() => callsCutOff === 1);
    await sleep(100);
    expect(await units(user)).toEqual([220]);
  });
});
