/**
 * #318: the Journal lists what the DM memory holds for a playthrough, through the real route.
 *
 * The rows are written the way the extraction job writes them: the real `parseExtractionText`
 * maps a model reply (quote taken from the #353 exchange) and `MemoryService.insert` stores the
 * rows. Only the model call is absent. Session 2 reads session 1's facts; another character in
 * the same campaign does not.
 */
process.env.PORT ??= '8895';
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
import { PLANTED_DM_TEXT } from '../../../../shared/test-fixtures/planted-fact-memories.js';

const USER_ID = testId('jf-user');
const USER = { userId: USER_ID, email: 'journal-facts@example.test', plan: 'free' };

mock.module('../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => {
    const token = request.headers.get('authorization')?.replace(/^Bearer /, '');
    return token === USER_ID ? { user: USER, error: null } : { user: null, error: 'Unauthorized' };
  },
}));

const { createRequestPipelineApp } = await importWithRealDb(() => import('../../http-pipeline.js'));
const { memoryRoutes } = await importWithRealDb(() => import('../../routes/v1/memories.js'));
const { parseExtractionText } = await importWithRealDb(() => import('../memory-extraction-job.js'));
const { MemoryService } = await importWithRealDb(() => import('../memory-service.js'));
const schema = await importWithRealDb(() => import('../../../../db/schema/index.js'));
const { campaigns, characters, gameSessions, memories } = schema;

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describeWithDb('journal facts route (#318)', () => {
  const database = hasRealDb ? realDb() : (null as unknown as ReturnType<typeof realDb>);
  const EMBEDDING_ENV = ['GOOGLE_GEMINI_API_KEY', 'GOOGLE_API_KEY', 'SLACK_ALERT_WEBHOOK_URL'];
  const savedEnv = new Map<string, string | undefined>();
  const app = hasRealDb ? createRequestPipelineApp().use(memoryRoutes) : null;
  let campaignId = '';
  let aliceId = '';
  let bobId = '';

  const factsOf = async (sessionId: string): Promise<Json[]> => {
    const response = await app!.handle(
      new Request(`http://localhost/v1/memories/journal?session_id=${sessionId}`, {
        headers: { authorization: `Bearer ${USER_ID}` },
      }),
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as Json).facts as Json[];
  };

  const session = async (characterId: string, sessionNumber: number): Promise<string> => {
    const [row] = await database
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber, status: 'active' })
      .returning({ id: gameSessions.id });
    return row.id;
  };

  /** A competent model reply for the planted exchange, mapped and stored as the job does. */
  const extract = async (sessionId: string, characterId: string): Promise<void> => {
    const quote = (phrase: string): string => {
      expect(PLANTED_DM_TEXT).toContain(phrase);
      return phrase;
    };
    const reply = JSON.stringify({
      memories: [
        {
          type: 'npc',
          content: 'Quillon Varr-Hesk, a cook, gave the hero a brass thimble.',
          importance: 7,
          quote: quote('Quillon Varr-Hesk presses a brass thimble'),
        },
        {
          type: 'item',
          content: 'A brass thimble etched with a heron.',
          importance: 6,
          quote: quote('It is etched with a heron'),
        },
        {
          type: 'quest',
          content: 'Promised to take a sealed letter to the cellar steward by tomorrow dawn.',
          importance: 8,
          quote: quote('Take this sealed letter to the cellar steward by tomorrow dawn'),
        },
        {
          type: 'atmosphere',
          content: 'A hushed kitchen.',
          importance: 3,
          quote: quote('he whispers'),
        },
      ],
    });
    const prompt = `CONVERSATION:\nPlayer: I nod.\nDM: ${PLANTED_DM_TEXT}`;
    const rows = parseExtractionText(
      reply,
      { sessionId, campaignId, characterId, kind: 'memories', prompt },
      'job-journal-facts',
    );
    expect(rows).toHaveLength(4);
    await MemoryService.insert(rows, USER_ID);
  };

  beforeAll(async () => {
    if (!hasRealDb) return;
    for (const key of EMBEDDING_ENV) {
      savedEnv.set(key, process.env[key]);
      delete process.env[key];
    }
    const [campaign] = await database
      .insert(campaigns)
      .values({ userId: USER_ID, name: testId('jf-campaign') })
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
      if (hasRealDb) {
        if (campaignId) {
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
      }
    } finally {
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await closeRealDb();
    }
  });

  test('session 2 lists the people, items and promises from session 1, never the atmosphere, never another character', async () => {
    const aliceFirst = await session(aliceId, 1);
    await extract(aliceFirst, aliceId);
    const bobFirst = await session(bobId, 1);
    const aliceSecond = await session(aliceId, 2);

    const facts = await factsOf(aliceSecond);
    expect(facts.map((fact) => fact.type).sort()).toEqual(['item', 'npc', 'quest']);
    expect(facts.map((fact) => fact.content)).toContain(
      'Promised to take a sealed letter to the cellar steward by tomorrow dawn.',
    );
    expect(await factsOf(bobFirst)).toEqual([]);
  });
});
