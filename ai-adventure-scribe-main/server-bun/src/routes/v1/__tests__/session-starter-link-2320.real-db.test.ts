/**
 * #2320 item 9: "Start new session" on the Sessions tab sends no `starter_campaign_id`. The real
 * sessions route keeps the hero's link to the starter campaign, on the real database.
 */
import { afterAll, beforeAll, expect, it, mock } from 'bun:test';
import { eq } from 'drizzle-orm';

import { campaigns, characters, gameSessions } from '../../../../../db/schema/index';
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

const ownerId = testId('2320-owner');
const strangerId = testId('2320-stranger');
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => {
    const userId = { owner: ownerId, stranger: strangerId }[request.headers.get('x-who') ?? ''];
    return userId
      ? { user: { userId, email: 'x@example.test', plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' };
  },
}));

const app = await importWithRealDb(async () => {
  const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
  const { sessionsRoutes } = await import('../sessions.js');
  return createRequestPipelineApp().use(sessionsRoutes);
});

describeWithDb('a later session keeps the starter campaign (#2320)', () => {
  let db: ReturnType<typeof realDb>;
  const madeCampaigns: string[] = [];

  /** The body of `continueOrResumeSession`: the client's real keys, with no starter link. */
  const create = async (
    campaignId: string,
    characterId: string,
    extra: Record<string, unknown> = {},
    who = 'owner',
  ): Promise<{ status: number; body: Record<string, unknown> }> => {
    const response = await app.handle(
      new Request('http://localhost/v1/sessions', {
        method: 'POST',
        headers: { 'x-who': who, 'content-type': 'application/json' },
        body: JSON.stringify({
          campaign_id: campaignId,
          character_id: characterId,
          status: 'active',
          session_number: 2,
          current_scene_description: 'The greenhouse door.',
          session_notes: null,
          turn_count: 0,
          ...extra,
        }),
      }),
    );
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };

  const adventure = async (
    links: Array<string | null>,
  ): Promise<{ campaignId: string; characterId: string }> => {
    const [campaign] = await db
      .insert(campaigns)
      .values({ userId: ownerId, name: testId('2320-camp') })
      .returning({ id: campaigns.id });
    madeCampaigns.push(campaign!.id);
    const characterId = await hero(campaign!.id);
    for (const [index, starterCampaignId] of links.entries()) {
      await db.insert(gameSessions).values({
        campaignId: campaign!.id,
        characterId,
        status: 'completed',
        sessionNumber: index + 1,
        starterCampaignId,
        createdAt: new Date(Date.now() - (links.length - index) * 60_000),
      });
    }
    return { campaignId: campaign!.id, characterId };
  };

  const hero = async (campaignId: string): Promise<string> => {
    const [row] = await db
      .insert(characters)
      .values({
        userId: ownerId,
        campaignId,
        name: testId('2320-hero'),
        class: 'Fighter',
        level: 1,
      })
      .returning({ id: characters.id });
    return row!.id;
  };

  beforeAll(() => {
    db = realDb();
  });
  afterAll(async () => {
    for (const id of madeCampaigns) {
      await db.delete(gameSessions).where(eq(gameSessions.campaignId, id));
      await db.delete(characters).where(eq(characters.campaignId, id));
      await db.delete(campaigns).where(eq(campaigns.id, id));
    }
    await closeRealDb();
  });

  it.each([
    ['the body has no link', {}],
    ['the body says null', { starter_campaign_id: null }],
  ])('copies the link of the old session when %s', async (_name, extra) => {
    const { campaignId, characterId } = await adventure(['the-gardeners-heir']);
    const { status, body } = await create(campaignId, characterId, extra);
    expect(status).toBe(201);
    expect(body.starter_campaign_id).toBe('the-gardeners-heir');
  });

  it('looks past a later session that lost its link', async () => {
    const { campaignId, characterId } = await adventure(['the-gardeners-heir', null]);
    const { body } = await create(campaignId, characterId);
    expect(body.starter_campaign_id).toBe('the-gardeners-heir');
  });

  // #2326: the campaign says which adventure it is, not the caller.
  it('keeps the link of the campaign when the caller sends another one', async () => {
    const { campaignId, characterId } = await adventure(['old-starter']);
    const { body } = await create(campaignId, characterId, { starter_campaign_id: 'new-starter' });
    expect(body.starter_campaign_id).toBe('old-starter');
  });

  it('gives no link to a campaign that never had one, and gives it to another hero (#2326)', async () => {
    const own = await adventure([null]);
    expect((await create(own.campaignId, own.characterId)).body.starter_campaign_id).toBeNull();

    const starter = await adventure(['the-gardeners-heir']);
    const second = await hero(starter.campaignId);
    expect((await create(starter.campaignId, second)).body.starter_campaign_id).toBe(
      'the-gardeners-heir',
    );
  });

  it('a stranger gets 404 and no session', async () => {
    const { campaignId, characterId } = await adventure(['the-gardeners-heir']);
    expect((await create(campaignId, characterId, {}, 'stranger')).status).toBe(404);
  });
});
