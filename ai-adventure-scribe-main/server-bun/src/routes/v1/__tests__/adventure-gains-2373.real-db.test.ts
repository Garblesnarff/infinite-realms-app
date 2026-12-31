/**
 * #2373: what the adventure gave, for the end screen, on the real route and a real database. The XP
 * and item rows are written as `awardCombatVictoryXp`, `awardStoryXp` and `applyStoryItems` do.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL — see fixtures/real-db.ts.
 */
import { afterAll, beforeAll, expect, it, mock } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';

import {
  campaigns,
  characters,
  experienceEvents,
  gameSessions,
  storyItemEvents,
} from '../../../../../db/schema/index';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.ts';

let userId = '';

mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId, email: 'user@example.test', plan: 'free' },
    error: null,
  }),
}));

if (hasRealDb) {
  process.env.CORS_ORIGIN ??= 'http://localhost:5173';
  process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
  process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';
  process.env.PORT ??= '8888';
}

describeWithDb('GET /v1/progression/sessions/:sessionId/gains (#2373)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const owner = testId('gains-owner');
  const stranger = testId('gains-stranger');
  let gains: (sessionId: string) => Promise<Response>;
  let heroId = '';
  let otherHeroId = '';
  let campaignIds: string[] = [];
  let first = '';
  let last = '';
  let elsewhere = '';
  let quiet = '';

  const newSession = async (characterId: string, campaignId: string | null): Promise<string> => {
    const [row] = await db
      .insert(gameSessions)
      .values({ characterId, campaignId, status: 'completed' })
      .returning({ id: gameSessions.id });
    return row.id;
  };
  const xp = (characterId: string, sessionId: string | null, xpGained: number) =>
    db
      .insert(experienceEvents)
      .values({ characterId, sessionId, xpGained, source: 'combat', description: 'test' });
  let minute = 0;
  const item = (
    sessionId: string,
    itemName: string,
    change: 'gain' | 'lose',
    quantity: number,
    characterId = heroId,
  ) => {
    const at = new Date(Date.UTC(2026, 0, 1, 0, (minute += 1)));
    return db.insert(storyItemEvents).values({
      characterId,
      sessionId,
      itemName,
      change,
      quantity,
      playerMessageAt: at,
      createdAt: at,
    });
  };

  beforeAll(async () => {
    userId = owner;
    const app = await importWithRealDb(async () => {
      const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
      const { progressionRoutes } = await import('../progression.js');
      return createRequestPipelineApp().use(progressionRoutes);
    });
    gains = (sessionId) =>
      app.handle(
        new Request(`http://localhost/v1/progression/sessions/${sessionId}/gains`, {
          headers: { authorization: 'Bearer test' },
        }),
      );

    const heroes = await db
      .insert(characters)
      .values([
        { userId: owner, name: 'Ilse', level: 5, experiencePoints: 6950, goldPieces: 90 },
        { userId: owner, name: 'Bram', level: 1 },
      ])
      .returning({ id: characters.id });
    [heroId, otherHeroId] = heroes.map((hero) => hero.id);
    const rows = await db
      .insert(campaigns)
      .values([
        { userId: owner, name: testId('gains-a') },
        { userId: owner, name: testId('gains-b') },
      ])
      .returning({ id: campaigns.id });
    campaignIds = rows.map((row) => row.id);
    first = await newSession(heroId, campaignIds[0]);
    last = await newSession(heroId, campaignIds[0]);
    elsewhere = await newSession(heroId, campaignIds[1]);
    quiet = await newSession(otherHeroId, campaignIds[1]);

    await xp(heroId, first, 300);
    await xp(heroId, last, 150);
    await xp(heroId, elsewhere, 6500);
    await xp(heroId, null, 0);
    await xp(otherHeroId, last, 70);

    await item(first, 'Torch', 'lose', 2);
    await item(first, 'Torch', 'gain', 3);
    await item(first, 'torch', 'lose', 1);
    await item(first, 'Black Key', 'gain', 1);
    await item(last, 'Black Key', 'lose', 1);
    await item(last, 'Silver Watch', 'gain', 1);
    await item(last, 'gold_pieces', 'gain', 25);
    await item(last, 'gold_pieces', 'lose', 40);
    await item(last, 'gold_pieces_refused', 'lose', 900);
    await item(elsewhere, 'gold_pieces_capped', 'gain', 10_000);
    await item(elsewhere, 'Crown', 'gain', 1);
  });

  afterAll(async () => {
    await db.delete(characters).where(inArray(characters.id, [heroId, otherHeroId]));
    await db.delete(gameSessions).where(inArray(gameSessions.campaignId, campaignIds));
    await db.delete(campaigns).where(inArray(campaigns.id, campaignIds));
    await closeRealDb();
  });

  it('sums every session of this adventure, and nothing of another one or another hero', async () => {
    userId = owner;
    const response = await gains(last);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      xp: 450,
      gold: 25,
      items: [
        { name: 'Torch', quantity: 2 },
        { name: 'Silver Watch', quantity: 1 },
      ],
    });
    expect(await (await gains(elsewhere)).json()).toEqual({
      xp: 6500,
      gold: 10_000,
      items: [{ name: 'Crown', quantity: 1 }],
    });
  });

  it('is empty, not an error, when nothing was won', async () => {
    userId = owner;
    expect(await (await gains(quiet)).json()).toEqual({ xp: 0, gold: 0, items: [] });
  });

  it('reads a session without a campaign alone', async () => {
    userId = owner;
    const alone = await newSession(heroId, null);
    await xp(heroId, alone, 11);
    expect(await (await gains(alone)).json()).toMatchObject({ xp: 11, gold: 0 });
    await db.delete(gameSessions).where(eq(gameSessions.id, alone));
  });

  it('gives another player nothing, and refuses a broken id', async () => {
    userId = stranger;
    expect((await gains(last)).status).toBe(404);
    userId = owner;
    expect((await gains(crypto.randomUUID())).status).toBe(404);
    expect((await gains('not-an-id')).status).toBe(422);
  });
});
