/**
 * #144: one `DM_GENERATE_TIMING` line for every DM generate.
 *
 * Real POST /v1/llm/generate through the request pipeline and the real LLMProviderService;
 * only the provider's HTTP call is stubbed. No live model.
 */
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { Elysia } from 'elysia';

type LogLine = Record<string, unknown>;
const lines: LogLine[] = [];
const record = (line: unknown) => {
  if (line && typeof line === 'object') lines.push(line as LogLine);
};
const testLogger = {
  debug: () => {},
  info: record,
  warn: record,
  error: record,
  child: () => testLogger,
};
mock.module('../../../lib/logger.js', () => ({
  logger: testLogger,
  combatLogger: testLogger,
  spellLogger: testLogger,
  progressionLogger: testLogger,
  errorLogSerializers: {},
  default: testLogger,
}));
// The caller owns the session here; session-owner.real-db.test.ts has the owner check itself.
mock.module('../../../services/session/session-owner.js', () => ({
  ownsSession: async () => true,
}));
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId: 'smoke-user', email: 'smoke@example.test', plan: 'free' },
    error: null,
  }),
}));
mock.module('../../../middleware/admin.js', () => ({ isAdmin: () => false }));
mock.module('../../../middleware/rate-limit.js', () => ({
  planRateLimit: () => new Elysia({ name: 'test-plan-rate-limit' }),
}));
mock.module('../../../services/ai-usage-service.js', () => ({
  AIUsageService: {
    checkQuotaAndConsume: async () => ({
      allowed: true,
      remaining: 99,
      resetAt: new Date(Date.now() + 60_000),
    }),
    recordProviderUsage: async () => {},
    refundQuota: async () => {},
  },
}));
mock.module('../../../services/session/session-message-service.js', () => ({
  SessionMessageService: {
    withRollTurn: async (
      _sessionId: string,
      _userId: string,
      _playerInput: string | undefined,
      _rollId: string | undefined,
      _replyId: string | undefined,
      generate: () => Promise<unknown>,
    ) => generate(),
  },
}));

const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
mock.module('../../../lib/user-plan.js', () => ({
  resolveUserPlanStrict: async () => 'free',
}));
const { llmRoutes } = await import('../llm.js');
const app = createRequestPipelineApp().use(llmRoutes);

const ENVELOPE_JSON = JSON.stringify({
  text: 'Lamplight fills the room. What do you do?',
  options: [],
  narration_segments: [],
  roll_requests: [],
  combat_transition: 'none',
  map_actions: [],
  handout_actions: [],
  combatants: [],
  combat_actions: [],
});

/** Every model answers 500, or the first model does (always, or for a marked request). */
let providerMode: 'ok' | 'fail' | 'first-fails' | 'first-fails-for-marked' = 'ok';
let streamHoldMs = 0;
let firstModel: string | null = null;
const realFetch = globalThis.fetch;

beforeEach(() => {
  lines.length = 0;
  providerMode = 'ok';
  streamHoldMs = 0;
  firstModel = null;
  process.env.OPENROUTER_API_KEY = 'test-key';
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    if (!String(input).includes('openrouter.ai')) return realFetch(input as never, init);
    const request = JSON.parse(String(init?.body ?? '{}')) as { model: string; stream?: boolean };
    firstModel ??= request.model;
    const firstFails =
      providerMode === 'first-fails' ||
      (providerMode === 'first-fails-for-marked' && String(init?.body).includes('FAIL-FIRST'));
    if (providerMode === 'fail' || (firstFails && request.model === firstModel)) {
      return new Response('upstream broke', { status: 500 });
    }
    const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
    if (!request.stream) {
      return Response.json({
        model: request.model,
        choices: [{ message: { content: ENVELOPE_JSON }, finish_reason: 'stop' }],
        usage,
      });
    }
    const chunk = JSON.stringify({
      model: request.model,
      choices: [{ delta: { content: ENVELOPE_JSON } }],
      usage,
    });
    const encoder = new TextEncoder();
    return new Response(
      new ReadableStream({
        async start(controller) {
          await new Promise((resolve) => setTimeout(resolve, streamHoldMs));
          controller.enqueue(encoder.encode(`data: ${chunk}\n\ndata: [DONE]\n\n`));
          controller.close();
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.DM_GENERATE_TIMING_STREAM_COPY;
});

// Bodies as LlmApiClient.generateText sends them (src/services/ai-service.ts).
const base = {
  prompt: 'SECRET-PROMPT',
  maxTokens: 8192,
  temperature: 0.9,
  provider: 'openrouter',
  requestType: 'user',
};
const playerTurn = {
  ...base,
  systemPrompt: 'SECRET-SYSTEM',
  player_input: 'SECRET-PLAYER',
  history: [],
  sessionId: 'session-144',
  dmReply: { messageId: '0b7e4f5a-2c9d-4e1b-8a3f-6d5c4b3a2e1f', inCombat: true },
};
const narration = {
  ...base,
  systemPrompt: 'SECRET-SYSTEM',
  history: [{ role: 'assistant', content: 'SECRET-HISTORY' }],
  sessionId: 'session-144',
};
const regeneration = { ...base, temperature: 0.3, maxTokens: 2048, sessionId: 'session-144' };

const post = (body: unknown): Promise<Response> =>
  app.handle(
    new Request('http://localhost/v1/llm/generate', {
      method: 'POST',
      headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );

const timing = () => lines.filter((line) => line.msg === 'DM_GENERATE_TIMING');

const DENIED = ['text', 'content', 'prompt', 'email', 'ip', 'userId', 'characterId'];
const expectClean = (line: LogLine) => {
  for (const key of DENIED) expect(Object.keys(line)).not.toContain(key);
  expect(JSON.stringify(line)).not.toContain('SECRET');
  expect(JSON.stringify(line)).not.toContain('smoke');
};

describe('DM_GENERATE_TIMING (#144)', () => {
  it.each([
    ['player_turn', playerTurn],
    ['engine_narration', narration],
    ['gate_regeneration', regeneration],
    ['other', { ...base, player_input: 'SECRET-PLAYER' }],
  ])('logs one %s line', async (phase, body) => {
    const response = await post(body);
    expect(response.status).toBe(200);
    expect(timing()).toHaveLength(1);
    expect(timing()[0]).toMatchObject({
      phase,
      sessionId: 'sessionId' in body ? 'session-144' : null,
      provider: 'openrouter',
      model: firstModel,
      failover: false,
      status: 200,
      outcome: 'success',
    });
    expect(timing()[0]!.durationMs).toEqual(expect.any(Number));
    expectClean(timing()[0]!);
  });

  it('marks a failover and names the model that answered', async () => {
    providerMode = 'first-fails';
    await post(playerTurn);
    expect(timing()).toHaveLength(1);
    expect(timing()[0]).toMatchObject({ failover: true, outcome: 'success' });
    expect(timing()[0]!.model).not.toBe(firstModel);
  });

  it('keeps the failover flag on its own request on a real server', async () => {
    process.env.DM_GENERATE_TIMING_STREAM_COPY = 'true';
    providerMode = 'first-fails-for-marked';
    const server = new Elysia().use(app).listen(0);
    try {
      const send = (body: unknown) =>
        realFetch(`http://localhost:${server.server!.port}/v1/llm/generate`, {
          method: 'POST',
          headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      await Promise.all([
        send({ ...playerTurn, systemPrompt: 'SECRET-FAIL-FIRST' }),
        send(narration),
      ]);
      const failover = Object.fromEntries(timing().map((line) => [line.phase, line.failover]));
      expect(failover).toEqual({ player_turn: true, engine_narration: false });

      lines.length = 0;
      const streamed = await send({ ...playerTurn, stream: true });
      expect(await streamed.text()).toContain('"type":"done"');
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(timing()).toHaveLength(1);
      expect(timing()[0]).toMatchObject({ outcome: 'success', streamComplete: true });
    } finally {
      await server.stop();
    }
  });

  it('logs once when the provider fails', async () => {
    providerMode = 'fail';
    const response = await post(narration);
    expect(response.status).toBe(200);
    expect(timing()).toHaveLength(1);
    expect(timing()[0]).toMatchObject({
      phase: 'engine_narration',
      status: 200,
      outcome: 'degraded',
    });
    expectClean(timing()[0]!);
  });

  it('logs once with the status of a refused request', async () => {
    const response = await post({ ...playerTurn, maxTokens: 'no' });
    expect(response.status).toBe(422);
    expect(timing()).toHaveLength(1);
    expect(timing()[0]).toMatchObject({ phase: 'player_turn', status: 422, outcome: 'error' });
  });

  it('by default does not copy a stream: one line at the headers, marked incomplete', async () => {
    streamHoldMs = 60;
    const clone = spyOn(Response.prototype, 'clone');
    const response = await post({ ...playerTurn, stream: true });
    expect(clone).not.toHaveBeenCalled();
    clone.mockRestore();
    expect(timing()).toHaveLength(1);
    expect(timing()[0]).toMatchObject({
      phase: 'player_turn',
      stream: true,
      streamComplete: false,
      model: null,
      failover: null,
      outcome: 'unknown',
    });
    expect(await response.text()).toContain('"type":"done"');
    expect(timing()).toHaveLength(1);
  });

  it('with the flag on, times a streamed turn to its end and leaves the stream as it was', async () => {
    process.env.DM_GENERATE_TIMING_STREAM_COPY = 'true';
    streamHoldMs = 60;
    const response = await post({ ...playerTurn, stream: true });
    expect(timing()).toHaveLength(0);
    const events = await response.text();
    expect(events).toContain('"type":"delta"');
    expect(events).toContain('"type":"done"');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(timing()).toHaveLength(1);
    expect(timing()[0]).toMatchObject({
      phase: 'player_turn',
      stream: true,
      streamComplete: true,
      model: firstModel,
      outcome: 'success',
    });
    expect(timing()[0]!.durationMs as number).toBeGreaterThanOrEqual(50);
  });

  it('with the flag on, ends the copy when the client leaves after the first chunk', async () => {
    process.env.DM_GENERATE_TIMING_STREAM_COPY = 'true';
    streamHoldMs = 150;
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);
    process.on('unhandledRejection', onRejection);
    const server = new Elysia().use(app).listen(0);
    try {
      const client = new AbortController();
      const response = await realFetch(`http://localhost:${server.server!.port}/v1/llm/generate`, {
        method: 'POST',
        headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
        body: JSON.stringify({ ...playerTurn, stream: true }),
        signal: client.signal,
      });
      await response.body!.getReader().read();
      expect(timing()).toHaveLength(0);
      client.abort();
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(timing()).toHaveLength(1);
      expect(timing()[0]).toMatchObject({ outcome: 'aborted', streamComplete: true });
      expect(rejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
      await server.stop();
    }
  });
});
