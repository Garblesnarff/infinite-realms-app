/**
 * #1941: a client that leaves ends the provider's voice call.
 *
 * What is real: a listening server, a client that aborts its fetch, the request pipeline, the
 * voice route, and the provider call over HTTP to a local stand-in host. What is injected: the
 * plan lookup and the usage store, which keeps the units and rows it was given.
 */
import { afterAll, beforeEach, describe, expect, it, mock, setSystemTime } from 'bun:test';
import { Elysia } from 'elysia';

import type { TtsRouteOptions } from '../tts.js';

const testLogger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
mock.module('../../../lib/db.js', () => ({ sql: async () => [] }));
mock.module('../../../lib/env.js', () => ({ env: { WORKOS_CLIENT_ID: 'test-workos-client' } }));
mock.module('../../../lib/logger.js', () => ({ logger: testLogger }));
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({ user: null, error: 'Unauthorized' }),
}));
mock.module('../../../lib/user-plan.js', () => ({ resolveUserPlanStrict: async () => 'pro' }));
mock.module('../../../services/ai-usage-service.js', () => ({
  AIUsageService: {},
  elevenLabsCharacterCostUsd: (characters: number) => (characters * 0.05) / 1000,
  voiceQuotaUnits: (characters: number) => Math.max(0, Math.floor(characters)),
}));

const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
const { createTtsRoutes } = await import('../tts.js');

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (done: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !done(); i += 1) await sleep(10);
  expect(done()).toBe(true);
};

let provider: 'silent' | 'conflict' | 'conflict-then-silent' | 'streams' | 'answers' = 'silent';
let reserveDelayMs = 0;
let calls = 0;
let callsCutOff = 0;
let unitsUsed = 0;
let refunds = 0;
const rows: Array<{ inputTokens: number; costUsd?: number; periodStart?: string }> = [];

const host = Bun.serve({
  port: 0,
  idleTimeout: 0,
  async fetch(request) {
    calls += 1;
    request.signal.addEventListener('abort', () => (callsCutOff += 1));
    if (provider === 'conflict' || (provider === 'conflict-then-silent' && calls === 1))
      return new Response('busy', { status: 409 });
    if (provider === 'answers') return new Response('audio-bytes');
    if (provider === 'streams') {
      return new Response(
        new ReadableStream({
          async pull(controller) {
            controller.enqueue(new Uint8Array(64));
            await sleep(20);
          },
        }),
      );
    }
    await sleep(5_000);
    return new Response('late');
  },
});

const app = createRequestPipelineApp()
  .use(
    createTtsRoutes({
      auth: new Elysia({ name: 'test-tts-leaves-auth' }).resolve({ as: 'scoped' }, () => ({
        user: { userId: 'leaving-user', email: 'leaving@example.test', plan: 'pro' },
      })) as unknown as TtsRouteOptions['auth'],
      rateLimit: new Elysia({
        name: 'test-tts-leaves-limit',
      }) as unknown as TtsRouteOptions['rateLimit'],
      providers: [
        {
          id: 'elevenlabs',
          modelId: () => 'test-voice-model',
          credential: () => 'test-key',
          requestUrl: () => `http://localhost:${host.port}/voice`,
          headers: () => ({}),
          fallbackVoiceId: () => null,
          costUsd: (characters) => (characters * 0.05) / 1000,
        },
      ],
      providerId: 'elevenlabs',
      usageService: {
        assertUsageStoreAvailable: async () => {},
        getQuotaStatus: async () => ({ remaining: 54_000 - unitsUsed }),
        checkQuotaAndConsume: async ({ units = 1 }: { units?: number }) => {
          await sleep(reserveDelayMs);
          unitsUsed += units;
          return { allowed: true, periodStart: '2026-01-01' };
        },
        refundQuota: async ({ units = 1 }: { units?: number }) => {
          refunds += 1;
          unitsUsed -= units;
        },
        recordProviderUsage: async (row: (typeof rows)[number]) => {
          rows.push(row);
          return null;
        },
      } as unknown as TtsRouteOptions['usageService'],
    }),
  )
  .listen(0);

const TEXT = 'The lantern flickers. '.repeat(10); // 220 characters, 3 units

const speak = (signal?: AbortSignal): Promise<Response> =>
  fetch(`http://localhost:${app.server!.port}/v1/ai-proxy/voice/voice-1`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: TEXT }),
    signal,
  });

beforeEach(() => {
  setSystemTime();
  provider = 'silent';
  reserveDelayMs = 0;
  calls = 0;
  callsCutOff = 0;
  unitsUsed = 0;
  refunds = 0;
  rows.length = 0;
});

afterAll(async () => {
  setSystemTime();
  await app.stop(true);
  await host.stop(true);
});

describe('the client leaves during a premium voice call (#1941)', () => {
  it('ends the provider call, and a call cut off early stays charged once', async () => {
    const client = new AbortController();
    const response = speak(client.signal).catch((error: Error) => error.name);
    await until(() => calls === 1);
    client.abort();

    expect(await response).toBe('AbortError');
    await until(() => callsCutOff === 1);
    await until(() => rows.length === 1);
    expect(unitsUsed).toBe(220);
    expect(refunds).toBe(0);
    expect(rows[0]).toMatchObject({ inputTokens: 220, costUsd: 0.011, periodStart: '2026-01-01' });
  });

  it('gives the units back when the provider was silent for a long time', async () => {
    const client = new AbortController();
    const response = speak(client.signal).catch((error: Error) => error.name);
    await until(() => calls === 1);
    setSystemTime(new Date(Date.now() + 9_000));
    client.abort();

    expect(await response).toBe('AbortError');
    await until(() => refunds === 1);
    await until(() => callsCutOff === 1);
    expect(unitsUsed).toBe(0);
    expect(rows).toEqual([]);
  });

  it('counts the silence from the first call, not from the retry after a 409', async () => {
    provider = 'conflict-then-silent';
    const start = Date.now();
    const client = new AbortController();
    const response = speak(client.signal).catch((error: Error) => error.name);
    await until(() => calls === 1);
    setSystemTime(new Date(start + 5_000));
    await until(() => calls === 2);
    setSystemTime(new Date(start + 9_500));
    client.abort();

    expect(await response).toBe('AbortError');
    await until(() => refunds === 1);
    expect(unitsUsed).toBe(0);
    expect(rows).toEqual([]);
  });

  it('sends no provider call and charges nothing when the client left before it', async () => {
    reserveDelayMs = 150;
    const client = new AbortController();
    const response = speak(client.signal).catch((error: Error) => error.name);
    await sleep(60);
    client.abort();

    expect(await response).toBe('AbortError');
    await until(() => refunds === 1);
    expect(calls).toBe(0);
    expect(unitsUsed).toBe(0);
    expect(rows).toEqual([]);
  });

  it('sends no second call when the client left during the wait after a 409', async () => {
    provider = 'conflict';
    const client = new AbortController();
    const response = speak(client.signal).catch((error: Error) => error.name);
    await until(() => calls === 1);
    await sleep(50);
    client.abort();

    expect(await response).toBe('AbortError');
    await until(() => refunds === 1);
    expect(calls).toBe(1);
    expect(unitsUsed).toBe(0);
    expect(rows).toEqual([]);
  });

  it('keeps the charge of an answered call, and stops its stream', async () => {
    provider = 'streams';
    const client = new AbortController();
    const response = await speak(client.signal);
    await response.body!.getReader().read();
    client.abort();

    await until(() => callsCutOff === 1);
    expect(unitsUsed).toBe(220);
    expect(refunds).toBe(0);
    expect(rows).toHaveLength(1);
  });

  it('changes nothing for a client that stays', async () => {
    provider = 'answers';
    const response = await speak();

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('audio-bytes');
    expect(unitsUsed).toBe(220);
    expect(refunds).toBe(0);
    expect(rows).toHaveLength(1);
  });
});
