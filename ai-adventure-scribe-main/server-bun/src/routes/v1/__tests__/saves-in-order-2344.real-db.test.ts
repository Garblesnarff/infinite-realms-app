/**
 * #2344: the saves that the page now always sends, through the real route on a real database: the
 * first save after the session was read from the list, and one that carries refused saves.
 */
import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import { eq } from 'drizzle-orm';

import { campaigns, characters, gameSessions } from '../../../../../db/schema/index';
import {
  SAVE_AFTER_REFUSED_SAVES,
  turnSaveOfSession,
} from '../../../../../shared/test-fixtures/saves-in-order-2344';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

if (hasRealDb) {
  process.env.DATABASE_URL ??= process.env.TEST_DATABASE_URL;
  process.env.CORS_ORIGIN ??= 'http://localhost:5173';
  process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
  process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';
  process.env.PORT ??= '8888';
}

const userId = testId('2344-saves');
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId, email: 'x@example.test', plan: 'free' },
    error: null,
  }),
}));

const app = await importWithRealDb(async () => {
  const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
  const { sessionsRoutes } = await import('../sessions.js');
  return createRequestPipelineApp().use(sessionsRoutes);
});

describeWithDb('the saves of the page (#2344)', () => {
  let campaignId: string;
  let characterId: string;
  let sessionId: string;

  const call = async (method: string, path: string, body?: unknown) => {
    const response = await app.handle(
      new Request(`http://localhost/v1/sessions${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
    return { status: response.status, json: await response.json() };
  };

  beforeAll(async () => {
    const db = realDb();
    const [campaign] = await db
      .insert(campaigns)
      .values({ userId, name: testId('The Mill Road') })
      .returning();
    campaignId = campaign.id;
    const [hero] = await db
      .insert(characters)
      .values({ userId, campaignId, name: 'Ilse', race: 'Human', class: 'Cleric', level: 1 })
      .returning();
    characterId = hero.id;
    const [session] = await db
      .insert(gameSessions)
      .values({
        campaignId,
        characterId,
        status: 'active',
        startTime: new Date(),
        turnCount: 3,
        currentSceneDescription: 'The kitchen.',
        sessionNotes: 'Old notes.',
      })
      .returning();
    sessionId = session.id;
  });

  afterAll(async () => {
    const db = realDb();
    await db.delete(gameSessions).where(eq(gameSessions.id, sessionId));
    await db.delete(characters).where(eq(characters.id, characterId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  test('takes the first save, made from a row of the session list', async () => {
    const list = await call(
      'GET',
      `?campaign_id=${campaignId}&character_id=${characterId}&limit=5`,
    );
    const saved = await call('PATCH', `/${sessionId}`, turnSaveOfSession(list.json[0]));
    expect(saved.status).toBe(200);
    expect(saved.json).toMatchObject({
      turn_count: 4,
      session_notes: 'Old notes.',
      status: 'active',
    });
  });

  test('takes a save that carries refused saves', async () => {
    const saved = await call('PATCH', `/${sessionId}`, SAVE_AFTER_REFUSED_SAVES);
    expect(saved.status).toBe(200);
    const [row] = await realDb().select().from(gameSessions).where(eq(gameSessions.id, sessionId));
    expect(row).toMatchObject({
      turnCount: 5,
      currentSceneDescription: 'The yard.',
      sessionNotes: 'New notes.',
      status: 'active',
    });
  });
});
