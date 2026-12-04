/**
 * #318: the similarity half of recall spans a character's earlier sessions.
 *
 * `match_memories` (supabase/migrations/20261203_match_memories_playthrough.sql) is called
 * through the real route `POST /v1/memories/match`, the body the client sends (session_id,
 * embedding string, limit, threshold). Rows are stored by the real `MemoryService.insert` and
 * given a known vector, so the cosine scores are exact: 1 for the same direction, 0 for another.
 * No model call is made.
 */
process.env.PORT ??= '8896';
process.env.CORS_ORIGIN ??= 'http://localhost:3000';
process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';

import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import { eq } from 'drizzle-orm';

import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from './fixtures/real-db.js';
import { initialMemoryWireBodies } from '../../../../shared/test-fixtures/continuation-session-init-save.js';
import { plantedMemoryWireBodies } from '../../../../shared/test-fixtures/planted-fact-memories.js';

const USER_ID = testId('mm-user');
const USER = { userId: USER_ID, email: 'match-memories@example.test', plan: 'free' };

mock.module('../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => {
    const token = request.headers.get('authorization')?.replace(/^Bearer /, '');
    return token === USER_ID ? { user: USER, error: null } : { user: null, error: 'Unauthorized' };
  },
}));

const { createRequestPipelineApp } = await importWithRealDb(() => import('../../http-pipeline.js'));
const { memoryRoutes } = await importWithRealDb(() => import('../../routes/v1/memories.js'));
const { MemoryService } = await importWithRealDb(() => import('../memory-service.js'));
const schema = await importWithRealDb(() => import('../../../../db/schema/index.js'));
const { campaigns, characters, gameSessions, memories } = schema;

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const DIM = 768;
/** Unit vector along one axis: two different axes have cosine 0, the same axis cosine 1. */
const axis = (index: number): number[] =>
  Array.from({ length: DIM }, (_, i) => (i === index ? 1 : 0));

describeWithDb('match_memories spans a playthrough (#318)', () => {
  const database = hasRealDb ? realDb() : (null as unknown as ReturnType<typeof realDb>);
  const EMBEDDING_ENV = ['GOOGLE_GEMINI_API_KEY', 'GOOGLE_API_KEY', 'SLACK_ALERT_WEBHOOK_URL'];
  const savedEnv = new Map<string, string | undefined>();
  const app = hasRealDb ? createRequestPipelineApp().use(memoryRoutes) : null;
  let campaignId = '';
  let aliceId = '';
  let bobId = '';

  const session = async (
    characterId: string | null,
    sessionNumber: number,
    withCampaign = true,
  ) => {
    const [row] = await database
      .insert(gameSessions)
      .values({
        campaignId: withCampaign ? campaignId : null,
        characterId,
        sessionNumber,
        status: 'active',
      })
      .returning({ id: gameSessions.id });
    return row.id;
  };

  /** Stores the wire bodies through the real service, then sets the known vector on each row. */
  const store = async (
    bodies: Array<Record<string, unknown>>,
    vector: number[],
  ): Promise<string[]> => {
    const rows = await MemoryService.insert(
      bodies.map((body) => ({
        sessionId: body.session_id as string,
        campaignId,
        type: body.type as string,
        content: body.content as string,
        importance: body.importance as number,
        metadata: body.metadata as Record<string, unknown>,
      })),
      USER_ID,
    );
    for (const row of rows) {
      await database.update(memories).set({ embedding: vector }).where(eq(memories.id, row.id));
    }
    return rows.map((row) => row.content);
  };

  const matchContents = async (sessionId: string, vector: number[]): Promise<string[]> => {
    const response = await app!.handle(
      new Request('http://localhost/v1/memories/match', {
        method: 'POST',
        headers: { authorization: `Bearer ${USER_ID}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          session_id: sessionId,
          embedding: `[${vector.join(',')}]`,
          limit: 20,
          threshold: 0.5,
        }),
      }),
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as Json[]).map((row) => row.content as string);
  };

  beforeAll(async () => {
    if (!hasRealDb) return;
    for (const key of EMBEDDING_ENV) {
      savedEnv.set(key, process.env[key]);
      delete process.env[key];
    }
    const [campaign] = await database
      .insert(campaigns)
      .values({ userId: USER_ID, name: testId('mm-campaign') })
      .returning({ id: campaigns.id });
    campaignId = campaign.id;
    const [alice] = await database
      .insert(characters)
      .values({ userId: USER_ID, campaignId, name: 'Alice', class: 'Fighter', level: 1 })
      .returning({ id: characters.id });
    const [bob] = await database
      .insert(characters)
      .values({ userId: USER_ID, campaignId, name: 'Bob', class: 'Rogue', level: 1 })
      .returning({ id: characters.id });
    aliceId = alice.id;
    bobId = bob.id;
  });

  afterAll(async () => {
    try {
      if (hasRealDb && campaignId) {
        await database
          .delete(memories)
          .where(eq(memories.campaignId, campaignId))
          .catch(() => {});
        await database
          .delete(gameSessions)
          .where(eq(gameSessions.campaignId, campaignId))
          .catch(() => {});
        await database
          .delete(characters)
          .where(eq(characters.campaignId, campaignId))
          .catch(() => {});
        await database
          .delete(campaigns)
          .where(eq(campaigns.id, campaignId))
          .catch(() => {});
      }
    } finally {
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await closeRealDb();
    }
  });

  test('session 2 matches session 1 facts by similarity; not another character, not an opening set, not another direction', async () => {
    const aliceFirst = await session(aliceId, 1);
    const bobFirst = await session(bobId, 1);
    const aliceSecond = await session(aliceId, 2);

    const planted = await store(plantedMemoryWireBodies(aliceFirst), axis(0));
    await store(initialMemoryWireBodies(aliceFirst), axis(0));
    const bobs = await store(
      plantedMemoryWireBodies(bobFirst).map((b) => ({ ...b, content: `Bob: ${b.content}` })),
      axis(0),
    );
    const elsewhere = await store(
      [
        {
          session_id: aliceFirst,
          type: 'npc',
          content: 'An unrelated tavern keeper.',
          importance: 5,
          metadata: {},
        },
      ],
      axis(1),
    );

    const matched = await matchContents(aliceSecond, axis(0));
    expect(matched.sort()).toEqual([...planted].sort());
    expect(matched).not.toContain(elsewhere[0]);
    expect(matched.some((content) => bobs.includes(content))).toBe(false);
    // The first session still matches its own rows, including its opening set.
    expect((await matchContents(aliceFirst, axis(0))).length).toBe(planted.length + 4);
  });

  test('a session with no character matches only its own rows', async () => {
    const loneA = await session(null, 1);
    const loneB = await session(null, 2);
    const own = await store(
      [
        {
          session_id: loneA,
          type: 'npc',
          content: 'Lone session fact.',
          importance: 5,
          metadata: {},
        },
      ],
      axis(2),
    );
    expect(await matchContents(loneA, axis(2))).toEqual(own);
    expect(await matchContents(loneB, axis(2))).toEqual([]);
  });
});
