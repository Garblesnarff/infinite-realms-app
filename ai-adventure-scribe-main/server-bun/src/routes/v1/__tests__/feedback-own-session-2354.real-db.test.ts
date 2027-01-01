/**
 * #2354: a report keeps its session id only when the session belongs to the player who sends it.
 * The body is the one the client sends (`feedbackWireBody`); route, query and table are real.
 */
import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';

import {
  campaigns,
  characters,
  feedback,
  gameSessions,
  starterCampaigns,
} from '../../../../../db/schema/index';
import { feedbackWireBody } from '../../../../../shared/test-fixtures/feedback-wire-body';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

const OWNER = testId('feedback-owner');
const STRANGER = testId('feedback-stranger');

mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => ({
    user: { userId: request.headers.get('authorization'), plan: 'free' },
    error: null,
  }),
}));

const { createRequestPipelineApp } = await importWithRealDb(
  () => import('../../../http-pipeline.js'),
);
const { feedbackRoutes } = await importWithRealDb(() => import('../feedback.js'));

describeWithDb('a report names only the sender’s own session (#2354)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const starterId = testId('feedback-starter');
  let campaignId = '';
  let characterId = '';
  let sessionId = '';

  beforeAll(async () => {
    await db.insert(starterCampaigns).values({
      id: starterId,
      slug: `${starterId}-slug`,
      title: 'Feedback adventure',
      genre: ['horror'],
      tone: ['grim'],
      difficulty: 'medium',
      premise: 'A test.',
    });
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId: OWNER, name: testId('feedback-campaign') })
      .returning({ id: campaigns.id });
    [{ id: characterId }] = await db
      .insert(characters)
      .values({ userId: OWNER, campaignId, name: 'Rook', class: 'Fighter', level: 1 })
      .returning({ id: characters.id });
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({
        campaignId,
        characterId,
        sessionNumber: 1,
        status: 'active',
        starterCampaignId: starterId,
      })
      .returning({ id: gameSessions.id });
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    await db.delete(feedback).where(inArray(feedback.userId, [OWNER, STRANGER]));
    await db.delete(gameSessions).where(eq(gameSessions.id, sessionId));
    await db.delete(characters).where(eq(characters.id, characterId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await db.delete(starterCampaigns).where(eq(starterCampaigns.id, starterId));
    await closeRealDb();
  });

  const report = async (userId: string, body: Record<string, unknown>) => {
    await db.delete(feedback).where(eq(feedback.userId, userId));
    const response = await createRequestPipelineApp()
      .use(feedbackRoutes)
      .handle(
        new Request('http://localhost/v1/feedback', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: userId },
          body: JSON.stringify({ ...feedbackWireBody, ...body }),
        }),
      );
    expect(response.status).toBe(201);
    const [row] = await db
      .select({ sessionId: feedback.sessionId, campaignSlug: feedback.campaignSlug })
      .from(feedback)
      .where(eq(feedback.userId, userId));
    return row;
  };

  test('his own session is stored, with the slug of its adventure', async () => {
    expect(await report(OWNER, { sessionId, campaignSlug: starterId })).toEqual({
      sessionId,
      campaignSlug: `${starterId}-slug`,
    });
  });

  test('the session of another player is not stored; the message is', async () => {
    expect(await report(STRANGER, { sessionId })).toEqual({
      sessionId: null,
      campaignSlug: feedbackWireBody.campaignSlug,
    });
  });

  test('a session id that is no session is not stored', async () => {
    expect((await report(OWNER, { sessionId: 'not-a-uuid' })).sessionId).toBeNull();
    expect(
      (await report(OWNER, { sessionId: '00000000-0000-4000-8000-00000000dead' })).sessionId,
    ).toBeNull();
  });
});
