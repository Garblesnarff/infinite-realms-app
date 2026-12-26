/**
 * #2344: after a fight the panel "The Table" showed the hero's hit points of that fight, also after
 * a long rest and in the next adventure. Real routes and real database; only the sign-in is
 * replaced.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, test } from 'bun:test';
import { eq } from 'drizzle-orm';

import {
  campaigns,
  characterStats,
  characters,
  combatEncounters,
  combatParticipantStatus,
  combatParticipants,
  gameSessions,
} from '../../../../../../db/schema/index';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../../services/__tests__/fixtures/real-db.js';

if (hasRealDb) process.env.DATABASE_URL ??= process.env.TEST_DATABASE_URL;
process.env.PORT ??= '8896';
process.env.CORS_ORIGIN ??= 'http://localhost:8891';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';

const ownerId = testId('2344-owner');
const strangerId = testId('2344-stranger');
mock.module('../../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => ({
    user: {
      userId: request.headers.get('x-who') === 'stranger' ? strangerId : ownerId,
      email: 'x@example.test',
      plan: 'free',
    },
    error: null,
  }),
}));

const app = await importWithRealDb(async () => {
  const { createRequestPipelineApp } = await import('../../../../http-pipeline.js');
  const { combatRoutes } = await import('../index.js');
  const { restRoutes } = await import('../../rest.js');
  return createRequestPipelineApp().use(combatRoutes).use(restRoutes);
});

describeWithDb('combat status is about the fight that runs now (#2344)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  let campaignId: string;
  let characterId: string;
  let sessionId: string;

  const call = async (method: string, path: string, who = 'owner') => {
    const response = await app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: { 'x-who': who, 'content-type': 'application/json' },
        ...(method === 'POST' ? { body: '{}' } : {}),
      }),
    );
    // As the client reads it (`request` in src/services/user-data-api.ts): the page must be able
    // to tell "no fight" from a failed read.
    return { status: response.status, body: (await response.json()) as unknown };
  };
  const combatStatus = (who?: string) =>
    call('GET', `/v1/combat/characters/${characterId}/combat-status`, who);

  const fight = async (
    status: string,
    currentHp: number,
    options: { at?: Date; isActive?: boolean } = {},
  ): Promise<void> => {
    const [encounter] = await db
      .insert(combatEncounters)
      .values({ sessionId, status, currentRound: 1, currentTurnOrder: 0 })
      .returning({ id: combatEncounters.id });
    const [participant] = await db
      .insert(combatParticipants)
      .values({
        encounterId: encounter!.id,
        participantType: 'player',
        characterId,
        name: 'Marek',
        initiative: 10,
        turnOrder: 0,
        maxHp: 28,
        armorClass: 16,
        isActive: options.isActive ?? true,
        createdAt: options.at ?? new Date(),
      })
      .returning({ id: combatParticipants.id });
    await db.insert(combatParticipantStatus).values({
      participantId: participant!.id,
      currentHp,
      maxHp: 28,
      tempHp: 0,
      isConscious: currentHp > 0,
    });
  };

  beforeAll(async () => {
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId: ownerId, name: testId('2344-camp') })
      .returning({ id: campaigns.id });
    [{ id: characterId }] = await db
      .insert(characters)
      .values({ userId: ownerId, campaignId, name: 'Marek', class: 'Fighter', level: 3 })
      .returning({ id: characters.id });
    await db
      .insert(characterStats)
      .values({ characterId, maxHitPoints: 28, currentHitPoints: 9, vitalState: 'standing' });
  });
  beforeEach(async () => {
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
  });
  afterEach(async () => {
    await db.delete(gameSessions).where(eq(gameSessions.id, sessionId));
  });
  afterAll(async () => {
    if (!hasRealDb) return;
    await db.delete(characters).where(eq(characters.id, characterId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  test('after the fight there is no combat status, and a long rest shows on the sheet', async () => {
    await fight('active', 9);
    expect((await combatStatus()).body).toMatchObject({ current_hp: 9, max_hp: 28 });

    await db
      .update(combatEncounters)
      .set({ status: 'completed' })
      .where(eq(combatEncounters.sessionId, sessionId));
    expect(await combatStatus()).toEqual({ status: 200, body: null });

    expect((await call('POST', `/v1/rest/characters/${characterId}/long`)).status).toBe(200);
    const [stats] = await db
      .select({ hp: characterStats.currentHitPoints })
      .from(characterStats)
      .where(eq(characterStats.characterId, characterId));
    expect(stats!.hp).toBe(28);
    expect(await combatStatus()).toEqual({ status: 200, body: null });
  });

  test('a fight that runs counts, although a finished one is newer', async () => {
    await fight('active', 14, { at: new Date(Date.now() - 60_000) });
    await fight('completed', 3);
    expect((await combatStatus()).body).toMatchObject({ current_hp: 14 });
  });

  test('a hero at 0 in a running fight is shown so, and one who left the fight is not', async () => {
    await fight('active', 0);
    expect((await combatStatus()).body).toMatchObject({ current_hp: 0, is_conscious: false });
    await db
      .update(combatParticipants)
      .set({ isActive: false })
      .where(eq(combatParticipants.characterId, characterId));
    expect((await combatStatus()).body).toBeNull();
  });

  test('another player gets 404', async () => {
    await fight('active', 9);
    expect((await combatStatus('stranger')).status).toBe(404);
  });
});
