/**
 * The DM route and the memory routes work only on a session of the caller. Real routes and a real
 * database with two users; the token check and the providers are stand-ins that count their calls.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import postgres from 'postgres';

import {
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDbUrl,
} from '../../../services/__tests__/fixtures/real-db.js';

if (hasRealDb) {
  process.env.DATABASE_URL ??= process.env.TEST_DATABASE_URL;
  process.env.CORS_ORIGIN ??= 'http://localhost:5173';
  process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
  process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';
  process.env.PORT ??= '8888';
  process.env.OPENROUTER_API_KEY = 'test-openrouter-key';
  process.env.GOOGLE_GEMINI_API_KEY = 'test-google-key';
  process.env.RATE_LIMIT_LLM_IP_FREE = '10000';
  process.env.RATE_LIMIT_LLM_USER_FREE = '10000';
}

const run = randomUUID().slice(0, 8);
const ANNA = `owner-anna-${run}`;
const BERT = `owner-bert-${run}`;

mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => {
    const userId = request.headers.get('x-who');
    return userId
      ? { user: { userId, email: `${userId}@example.test`, plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' };
  },
}));

const calls = { model: 0, embed: 0 };
const realFetch = globalThis.fetch;
const providers = async (input: string | URL | Request): Promise<Response> => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes('embedContent')) {
    calls.embed += 1;
    return Response.json({ embedding: { values: Array.from({ length: 768 }, () => 0.01) } });
  }
  calls.model += 1;
  const content = JSON.stringify({
    text: 'The road goes on.',
    narration_segments: [],
    roll_requests: [],
    options: [],
    combat_actions: [],
    combatants: [],
    map_actions: [],
    handout_actions: [],
    scene_spec: null,
    combat_transition: 'none',
  });
  return Response.json({
    choices: [{ message: { content } }],
    usage: { prompt_tokens: 1, completion_tokens: 1 },
  });
};

const app = await importWithRealDb(async () => {
  const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
  const { llmRoutes } = await import('../llm.js');
  const { memoryRoutes } = await import('../memories.js');
  const { narrativeFactRoutes } = await import('../narrative-facts.js');
  return createRequestPipelineApp().use(llmRoutes).use(memoryRoutes).use(narrativeFactRoutes);
});

describeWithDb('a session belongs to its owner', () => {
  let sql: ReturnType<typeof postgres>;
  type Story = { campaign: string; hero: string; session: string };
  let anna: Story;
  let bert: Story;

  const post = (who: string, path: string, body: unknown): Promise<Response> =>
    app.handle(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-who': who },
        body: JSON.stringify(body),
      }),
    );
  const get = (who: string, path: string): Promise<Response> =>
    app.handle(new Request(`http://localhost${path}`, { headers: { 'x-who': who } }));

  const story = async (userId: string): Promise<Story> => {
    const [campaign] = await sql`
      INSERT INTO campaigns (user_id, name) VALUES (${userId}, 'Owner test') RETURNING id`;
    const [hero] = await sql`
      INSERT INTO characters (user_id, name, class, race)
      VALUES (${userId}, 'Hero', 'Fighter', 'Human') RETURNING id`;
    const [session] = await sql`
      INSERT INTO game_sessions (campaign_id, character_id, status)
      VALUES (${campaign!.id}, ${hero!.id}, 'active') RETURNING id`;
    return { campaign: campaign!.id, hero: hero!.id, session: session!.id };
  };
  /** The stored rows of a playthrough, as one text. */
  const rowsOf = async (s: Story): Promise<string> => {
    const [row] = await sql`
      SELECT (SELECT g::text FROM game_sessions g WHERE g.id = ${s.session}) AS session,
             (SELECT string_agg(d::text, '|') FROM dialogue_history d
               WHERE d.session_id = ${s.session}) AS messages,
             (SELECT string_agg(m::text, '|') FROM memories m
               WHERE m.session_id = ${s.session}) AS memories`;
    return JSON.stringify(row);
  };
  const unitsOf = async (userId: string): Promise<Record<string, number>> =>
    Object.fromEntries(
      (
        await sql`SELECT type, SUM(units)::int AS n FROM ai_usage WHERE user_id = ${userId}
                  GROUP BY type`
      ).map((row) => [row.type as string, row.n as number]),
    );
  const until = async (done: () => boolean | Promise<boolean>): Promise<void> => {
    for (let i = 0; i < 100 && !(await done()); i += 1) await Bun.sleep(20);
  };

  beforeAll(async () => {
    sql = postgres(realDbUrl, { max: 2, onnotice: () => {} });
    globalThis.fetch = providers as typeof fetch;
    anna = await story(ANNA);
    bert = await story(BERT);
  });
  beforeEach(async () => {
    calls.model = 0;
    calls.embed = 0;
    await sql`DELETE FROM ai_usage WHERE user_id IN (${ANNA}, ${BERT})`;
  });
  afterAll(async () => {
    globalThis.fetch = realFetch;
    for (const [userId, s] of [
      [ANNA, anna],
      [BERT, bert],
    ] as const) {
      await sql`DELETE FROM ai_usage WHERE user_id = ${userId}`;
      await sql`DELETE FROM narrative_facts WHERE session_id = ${s.session}`;
      await sql`DELETE FROM memories WHERE session_id = ${s.session}`;
      await sql`DELETE FROM game_sessions WHERE id = ${s.session}`;
      await sql`DELETE FROM campaigns WHERE id = ${s.campaign}`;
      await sql`DELETE FROM characters WHERE id = ${s.hero}`;
    }
    await sql.end({ timeout: 5 });
  });

  const player = { name: 'Hero', initiativeModifier: 2 };
  const turn = (extra: Record<string, unknown>) => ({ prompt: 'Go on.', ...extra });

  describe('POST /v1/llm/generate', () => {
    const named: Array<[string, (id: string) => Record<string, unknown>]> = [
      ['sessionId', (id) => ({ sessionId: id })],
      ['combatEntry.sessionId', (id) => ({ combatEntry: { sessionId: id, player } })],
      ['both', (id) => ({ sessionId: id, combatEntry: { sessionId: id, player } })],
      [
        'both, with the player text of a turn',
        (id) => ({
          sessionId: id,
          combatEntry: { sessionId: id, player },
          player_input: 'I look around.',
          dmReply: { messageId: randomUUID() },
        }),
      ],
    ];
    for (const stream of [false, true]) {
      for (const [where, body] of named) {
        it(`answers 404 for a session that is not the caller's: ${where}, stream ${stream}`, async () => {
          const before = await rowsOf(anna);
          for (const id of [anna.session, randomUUID(), 'not-a-session-id']) {
            const response = await post(
              BERT,
              '/v1/llm/generate',
              turn({ ...body(id), ...(stream ? { stream } : {}) }),
            );
            expect(response.status).toBe(404);
            expect(await response.json()).toEqual({ error: 'Session not found' });
          }
          expect(calls.model).toBe(0);
          expect(await unitsOf(BERT)).toEqual({});
          expect(await rowsOf(anna)).toBe(before);
        });
      }
    }

    it('refuses a request that names two sessions, before any count', async () => {
      const response = await post(
        BERT,
        '/v1/llm/generate',
        turn({ sessionId: bert.session, combatEntry: { sessionId: anna.session, player } }),
      );
      expect(response.status).toBe(400);
      expect(calls.model).toBe(0);
      expect(await unitsOf(BERT)).toEqual({});
    });

    it('runs the turn of the owner, and a call without a session', async () => {
      for (const body of [named[2]![1](bert.session), named[3]![1](bert.session), {}]) {
        const response = await post(BERT, '/v1/llm/generate', turn(body));
        expect(response.status).toBe(200);
        expect(((await response.json()) as { text: string }).text).toContain('The road goes on.');
      }
      expect(await unitsOf(BERT)).toEqual({ llm: 3 });
    });
  });

  describe('POST /v1/memories', () => {
    const memory = (content: string, extra: Record<string, unknown> = {}) => ({
      session_id: bert.session,
      type: 'event',
      content,
      ...extra,
    });
    const vectors = async (ids: string[]): Promise<number> =>
      Number(
        (await sql`SELECT COUNT(embedding)::int AS n FROM memories WHERE id IN ${sql(ids)}`)[0]!.n,
      );
    const idsOf = async (response: Response): Promise<string[]> =>
      ((await response.json()) as Array<{ id: string }>).map((row) => row.id);

    it('counts one background unit for each embedding', async () => {
      const response = await post(BERT, '/v1/memories/', [memory('One.'), memory('Two.')]);
      expect(response.status).toBe(200);
      const ids = await idsOf(response);
      await until(async () => (await vectors(ids)) === 2);
      expect(await vectors(ids)).toBe(2);
      expect(calls.embed).toBe(2);
      expect(await unitsOf(BERT)).toEqual({ llm_system: 2 });
    });

    it('saves the memory without an embedding when the units of the day are spent', async () => {
      await sql`INSERT INTO ai_usage (user_id, plan, type, units, period_start)
                VALUES (${BERT}, 'free', 'llm_system', 499, (now() AT TIME ZONE 'utc')::date)`;
      const response = await post(BERT, '/v1/memories/', [
        memory('Three.'),
        memory('Four.'),
        memory('Five.'),
      ]);
      expect(response.status).toBe(200);
      const ids = await idsOf(response);
      expect(ids).toHaveLength(3);
      await until(async () => (await vectors(ids)) === 1);
      await Bun.sleep(100);
      expect(await vectors(ids)).toBe(1);
      expect(calls.embed).toBe(1);
      expect(await unitsOf(BERT)).toEqual({ llm_system: 500 });
    });

    it('refuses more than 10 memories, or a text longer than any message', async () => {
      const many = Array.from({ length: 11 }, (_unused, i) => memory(`Memory ${i}.`));
      expect((await post(BERT, '/v1/memories/', many)).status).toBe(422);
      expect((await post(BERT, '/v1/memories/', memory('x'.repeat(100_001)))).status).toBe(422);
      expect(calls.embed).toBe(0);
    });

    it('stores the campaign of the session, not the campaign of the request', async () => {
      const response = await post(
        BERT,
        '/v1/memories/',
        memory('Six.', { campaign_id: anna.campaign }),
      );
      expect(((await response.json()) as Array<{ campaign_id: string }>)[0]!.campaign_id).toBe(
        bert.campaign,
      );
      const fact = await post(BERT, '/v1/narrative-facts/', {
        session_id: bert.session,
        campaign_id: anna.campaign,
        subject_type: 'npc',
        subject_name: 'Bram',
        predicate: 'status',
        value: 'alive',
      });
      expect(((await fact.json()) as { fact: { campaign_id: string } }).fact.campaign_id).toBe(
        bert.campaign,
      );
    });

    it("answers the same for another user's memory and for one that does not exist", async () => {
      const [id] = await idsOf(await post(BERT, '/v1/memories/', memory('Seven.')));
      const answer = async (memoryId: string) => {
        const response = await get(ANNA, `/v1/memories/${memoryId}`);
        return [response.status, (await response.text()).replaceAll(memoryId, 'ID')];
      };
      const foreign = await answer(id!);
      expect(foreign[0]).toBe(404);
      expect(foreign).toEqual(await answer(randomUUID()));
      expect((await get(BERT, `/v1/memories/${id}`)).status).toBe(200);
    });

    it('holds back a user who writes more than 60 times in a minute', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 61; i += 1) {
        // Another user of this file, so the count starts at zero; the write itself is refused.
        const response = await post(`${ANNA}-many`, '/v1/memories/', memory('Eight.'));
        statuses.push(response.status);
      }
      expect(statuses.at(-1)).toBe(429);
      expect((await get(ANNA, `/v1/memories/?session_id=${anna.session}`)).status).toBe(200);
    });
  });
});
