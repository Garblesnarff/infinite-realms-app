/**
 * A paid call is counted before it starts, and what cannot be counted has a limit. Real routes, real
 * counts in a real database; the token check and the providers are stand-ins that count their calls.
 */
import { randomUUID } from 'node:crypto';

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  setDefaultTimeout,
} from 'bun:test';
import postgres from 'postgres';

import {
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDbUrl,
} from '../../../services/__tests__/fixtures/real-db.js';
import { resetCircuitBreakersForTests } from '../../../utils/circuit-breaker.js';

if (hasRealDb) {
  process.env.DATABASE_URL ??= process.env.TEST_DATABASE_URL;
  process.env.CORS_ORIGIN ??= 'http://localhost:5173';
  process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
  process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';
  process.env.PORT ??= '8888';
  process.env.OPENROUTER_API_KEY = 'test-openrouter-key';
  process.env.OPENROUTER_TEXT_MODEL = 'test/first';
  process.env.OPENROUTER_FALLBACK_MODELS = 'test/second';
  process.env.GOOGLE_GEMINI_API_KEY = 'test-google-key';
  for (const bucket of ['LLM', 'IMAGES'])
    for (const scope of ['IP', 'USER']) process.env[`RATE_LIMIT_${bucket}_${scope}_FREE`] = '10000';
}

// A slow runner must not cut a test in the middle: its late calls would land in the next one.
setDefaultTimeout(30_000);

mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => {
    const userId = request.headers.get('x-who');
    return userId
      ? { user: { userId, email: `${userId}@example.test`, plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' };
  },
}));

const envelope = (extra: Record<string, unknown> = {}): string =>
  JSON.stringify({
    text: 'The road goes on.',
    narration_segments: [],
    roll_requests: [],
    options: [],
    combat_actions: [],
    combatants: [],
    map_actions: [],
    handout_actions: [],
    combat_transition: 'none',
    ...extra,
  });
const PICTURE = 'data:image/png;base64,iVBORw0KGgo=';

let providerStatus = 200;
let content = envelope();
let modelCalls = 0;
/** Holds the provider's answer back, for a player who leaves before it. */
let providerGate: (() => Promise<void>) | null = null;
const embedded: string[] = [];
const realFetch = globalThis.fetch;
const providers = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes('embedContent')) {
    embedded.push(JSON.parse(String(init?.body)).content.parts[0].text);
    return Response.json({ embedding: { values: Array.from({ length: 768 }, () => 0.01) } });
  }
  modelCalls += 1;
  if (providerGate) await providerGate();
  if (providerStatus !== 200) return new Response('provider error', { status: providerStatus });
  return Response.json({
    choices: [{ message: { content } }],
    usage: { prompt_tokens: 1, completion_tokens: 1 },
  });
};

const app = await importWithRealDb(async () => {
  const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
  const { llmRoutes } = await import('../llm.js');
  const { imageRoutes } = await import('../images.js');
  const { memoryRoutes } = await import('../memories.js');
  const { handoutRoutes } = await import('../handouts.js');
  const { tacticalMapRoutes } = await import('../tactical-maps.js');
  return createRequestPipelineApp()
    .use(llmRoutes)
    .use(imageRoutes)
    .use(memoryRoutes)
    .use(handoutRoutes)
    .use(tacticalMapRoutes);
});

const { FAILED_PICTURES_PER_DAY } = await importWithRealDb(
  () => import('../../../services/ai-usage-service.js'),
);

const run = randomUUID().slice(0, 8);
let users = 0;

describeWithDb('paid calls are counted before they start', () => {
  let sql: ReturnType<typeof postgres>;
  let user: string;

  const post = (path: string, body: unknown): Promise<Response> =>
    app.handle(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-who': user },
        body: JSON.stringify(body),
      }),
    );
  const used = async (type: string): Promise<number> =>
    Number(
      (
        await sql`SELECT COALESCE(SUM(units), 0) AS n FROM ai_usage
                  WHERE user_id = ${user} AND type = ${type}`
      )[0]!.n,
    );
  const session = async (): Promise<string> => {
    const [campaign] = await sql`
      INSERT INTO campaigns (user_id, name) VALUES (${user}, 'Paid calls') RETURNING id`;
    const [row] = await sql`
      INSERT INTO game_sessions (campaign_id, status) VALUES (${campaign!.id}, 'active')
      RETURNING id`;
    return row!.id as string;
  };

  beforeAll(() => {
    sql = postgres(realDbUrl, { max: 2, onnotice: () => {} });
    globalThis.fetch = providers as typeof fetch;
  });
  beforeEach(() => {
    user = `paid-${run}-${(users += 1)}`;
    providerStatus = 200;
    providerGate = null;
    content = envelope();
    modelCalls = 0;
    embedded.length = 0;
    resetCircuitBreakersForTests();
  });
  afterAll(async () => {
    globalThis.fetch = realFetch;
    const mine = `paid-${run}-%`;
    await sql`DELETE FROM game_sessions WHERE campaign_id IN (
      SELECT id FROM campaigns WHERE user_id LIKE ${mine})`;
    await sql`DELETE FROM campaigns WHERE user_id LIKE ${mine}`;
    await sql`DELETE FROM ai_usage WHERE user_id LIKE ${mine}`;
    await sql.end({ timeout: 5 });
  });

  describe('pictures', () => {
    const draw = () => post('/v1/images/generate', { prompt: 'A lantern in the woods' });

    it('makes one picture for one unit, also for requests at the same time', async () => {
      content = PICTURE;
      const answers = await Promise.all(Array.from({ length: 8 }, draw));
      expect(answers.map((r) => r.status).sort()).toEqual([200, ...Array(7).fill(402)]);
      expect(modelCalls).toBe(1);
      expect(await used('image')).toBe(1);
    });

    // #2373: this case used to expect the sixth failure to use up the picture of the day. A picture
    // that did not come is never counted; the calls stop after ten.
    it('never counts an answer without a picture, and stops calling after ten in a day', async () => {
      content = 'I cannot draw that.';
      for (let i = 0; i < FAILED_PICTURES_PER_DAY; i += 1) {
        const answer = await draw();
        expect([answer.status, await answer.json()]).toEqual([
          502,
          { error: 'No image data in provider response', counted: false },
        ]);
      }
      expect(modelCalls).toBe(FAILED_PICTURES_PER_DAY);
      expect(await used('image')).toBe(0);

      const stopped = await draw();
      expect([stopped.status, await stopped.json()]).toEqual([
        429,
        { error: 'Too many pictures failed today', counted: false },
      ]);
      expect(modelCalls).toBe(FAILED_PICTURES_PER_DAY);
      expect(await used('image')).toBe(0);

      // It is one player and one day.
      const tired = user;
      user = `paid-${run}-${(users += 1)}`;
      content = PICTURE;
      expect((await draw()).status).toBe(200);
      user = tired;
      await sql`UPDATE ai_usage SET period_start = period_start - 1 WHERE user_id = ${tired}`;
      expect((await draw()).status).toBe(200);
      expect(await used('image')).toBe(1);
    });

    it('failures at the same time cannot pass the limit by more than the pictures left', async () => {
      content = 'I cannot draw that.';
      for (let round = 0; round < 15; round += 1)
        await Promise.all(Array.from({ length: 4 }, draw));
      expect(modelCalls).toBe(FAILED_PICTURES_PER_DAY);
      expect(await used('image')).toBe(0);
    });

    it('a refusal at the daily limit says that this press is not counted', async () => {
      content = PICTURE;
      await draw();
      const refused = await draw();
      expect(refused.status).toBe(402);
      expect(await refused.json()).toMatchObject({ remaining: 0, counted: false });
    });

    it('a picture counts when the player closes the page before it comes', async () => {
      content = PICTURE;
      let called = () => {};
      const atProvider = new Promise<void>((resolve) => (called = resolve));
      let finish = () => {};
      providerGate = () => {
        called();
        return new Promise<void>((resolve) => (finish = resolve));
      };
      const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (r) => app.handle(r) });
      const page = new AbortController();
      const lost = realFetch(`http://127.0.0.1:${server.port}/v1/images/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-who': user },
        body: JSON.stringify({ prompt: 'A lantern in the woods' }),
        signal: page.signal,
      }).catch((error: Error) => error.name);
      await atProvider;
      page.abort();
      expect(await lost).toBe('AbortError');
      providerGate = null;
      finish();
      await Bun.sleep(200);
      await server.stop(true);
      expect(await used('image')).toBe(1);
      expect((await draw()).status).toBe(402);
    });

    it('a provider error leaves the picture of the day to the player', async () => {
      providerStatus = 500;
      expect((await draw()).status).toBe(502);
      providerStatus = 200;
      content = PICTURE;
      expect((await draw()).status).toBe(200);
      expect(await used('image')).toBe(1);
    });

    it('failed pictures do not use up the refunds of failed messages', async () => {
      providerStatus = 500;
      for (let i = 0; i < 6; i += 1) {
        resetCircuitBreakersForTests();
        await draw();
      }
      resetCircuitBreakersForTests();
      providerStatus = 400;
      const turn = await post('/v1/llm/generate', { prompt: 'Go on.' });
      expect(((await turn.json()) as { reason: string }).reason).toBe('llm_generate_unavailable');
      expect(await used('llm')).toBe(0);
    });
  });

  describe('corrections of a DM reply', () => {
    it('makes one counted call for each reply and kind', async () => {
      const id = await session();
      content = envelope({
        handout_actions: [
          { mode: 'authored', key: 'nope', title: 'Letter', body: null, giver: 'Bram' },
        ],
      });
      const turn = await post('/v1/llm/generate', {
        prompt: 'Go on.',
        player_input: 'I look around.',
        sessionId: id,
        dmReply: { messageId: randomUUID() },
      });
      const reply = (await turn.json()) as { dmReplyMessageId: string };
      modelCalls = 0;
      content = 'no correction';
      const correct = () =>
        post(`/v1/sessions/${id}/handout-actions`, {
          actions: [{ mode: 'authored', key: 'nope', title: 'Letter', body: null, giver: 'Bram' }],
          dmReplyId: reply.dmReplyMessageId,
        });
      const answers = await Promise.all(Array.from({ length: 6 }, correct));
      expect(answers.map((r) => r.status)).toEqual(Array(6).fill(200));
      expect(modelCalls).toBeGreaterThan(0);
      const first = modelCalls;
      expect(await used('llm_system')).toBe(1);
      await correct();
      expect(modelCalls).toBe(first);
      expect(await used('llm_system')).toBe(1);
    });
  });

  describe('recall', () => {
    it('embeds no more than the start of a long query, and goes on without it past the day cap', async () => {
      const id = await session();
      const { RECALL_EMBED_MAX_CHARS, RECALL_PER_DAY, resetRecallRateLimit, takeRecallSlot } =
        await import('../../../services/memory-recall.js');
      resetRecallRateLimit();
      const recall = () =>
        post('/v1/memories/recall', { session_id: id, query: 'word '.repeat(1_500) });
      expect((await recall()).status).toBe(200);
      expect(embedded.map((text) => text.length)).toEqual([RECALL_EMBED_MAX_CHARS]);

      // The rest of the day's recalls, at the pace the minute limit allows.
      const start = Date.now() - 23 * 60 * 60_000;
      resetRecallRateLimit();
      for (let i = 0; i < RECALL_PER_DAY; i += 1)
        expect(takeRecallSlot(user, start + Math.floor(i / 30) * 60_000)).toBe(true);
      expect((await recall()).status).toBe(200);
      expect(embedded).toHaveLength(1);
      resetRecallRateLimit();
    });
  });

  describe('one DM turn', () => {
    it('runs the model list once when every reply cannot be used', async () => {
      // Valid JSON that is not a DM reply: each model gets its second try, then the next model.
      content = '{"text": 42}';
      const turn = await post('/v1/llm/generate', { prompt: 'Go on.' });
      expect(((await turn.json()) as { degraded: boolean }).degraded).toBe(true);
      expect(modelCalls).toBe(4);
    });

    it('still runs it again when the provider did not answer', async () => {
      providerStatus = 503;
      await post('/v1/llm/generate', { prompt: 'Go on.' });
      expect(modelCalls).toBe(8);
    });

    it('refuses a text far above any turn, in one field or in all of them, and counts nothing', async () => {
      const part = 'x'.repeat(300_000);
      for (const body of [
        { prompt: 'x'.repeat(800_001) },
        { prompt: 'x', systemPrompt: 'x'.repeat(800_001) },
        { prompt: part, systemPrompt: part, history: [{ role: 'user', content: part }] },
      ])
        expect((await post('/v1/llm/generate', body)).status).toBe(422);
      expect(modelCalls).toBe(0);
      expect(await used('llm')).toBe(0);
    });

    it('takes a turn with every part at its limit', async () => {
      const turn = await post('/v1/llm/generate', {
        prompt: 'x'.repeat(110_000),
        systemPrompt: 'x'.repeat(42_000),
        player_input: 'word '.repeat(4_000),
      });
      expect(turn.status).toBe(200);
      expect(await used('llm')).toBe(1);
    });
  });
});
