/**
 * #1619 / #1885: what happens to an open fight when the player ends the session. End session
 * leaves it active (Resume restores it through /v1/combat/sessions/:id/active); "Start new
 * session" (POST /v1/sessions) ends it as abandoned. Runs the real sessions, combat and
 * characters routes (lay-on-hands is the sheet's "in combat" check) in one pipeline, against the
 * real database.
 * Runs only in the real-DB CI job (TEST_DATABASE_URL); never against a shared database.
 */
import { afterAll, beforeAll, beforeEach, expect, it, mock } from 'bun:test';
import { and, eq } from 'drizzle-orm';

import {
  campaigns,
  characterFeatures,
  characterStats,
  characters,
  classFeaturesLibrary,
  combatEncounters,
  combatParticipants,
  dialogueHistory,
  featureUsageLog,
  gameSessions,
  sessionChronicles,
} from '../../../../../db/schema/index';
import { LAY_ON_HANDS_SHEET_HEAL_BODY } from '../../../../../shared/test-fixtures/lay-on-hands-intent';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

if (hasRealDb && !process.env.DATABASE_URL && process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
}
if (hasRealDb) {
  process.env.CORS_ORIGIN ??= 'http://localhost:5173';
  process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
  process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';
  process.env.PORT ??= '8888';
}

const endUserId = testId('1619-user');
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) =>
    request.headers.get('authorization') === 'Bearer 1619-test-token'
      ? {
          user: { userId: endUserId, email: 'test@example.test', plan: 'free' },
          error: null,
        }
      : { user: null, error: 'Unauthorized' },
}));

const pipeline = await importWithRealDb(async () => {
  const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
  const { charactersRoutes } = await import('../characters.js');
  const { sessionsRoutes } = await import('../sessions.js');
  const { combatRoutes } = await import('../combat/index.js');
  return createRequestPipelineApp().use(sessionsRoutes).use(combatRoutes).use(charactersRoutes);
});

describeWithDb('End session keeps the open fight; start new abandons it (#1885)', () => {
  let db: ReturnType<typeof realDb>;
  const userId = endUserId;
  let campaignId: string;
  let paladinId: string;
  let featureId: string;

  const auth = { authorization: 'Bearer 1619-test-token', 'content-type': 'application/json' };

  const endSession = (sessionId: string): Promise<Response> =>
    pipeline.handle(
      new Request(`http://localhost/v1/sessions/${sessionId}/complete`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({}),
      }),
    );

  const startNewSession = (): Promise<Response> =>
    pipeline.handle(
      new Request('http://localhost/v1/sessions', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ campaign_id: campaignId, character_id: paladinId }),
      }),
    );

  const readActive = (sessionId: string): Promise<Response> =>
    pipeline.handle(
      new Request(`http://localhost/v1/combat/sessions/${sessionId}/active`, { headers: auth }),
    );

  const layOnHandsHeal = (): Promise<Response> =>
    pipeline.handle(
      new Request(`http://localhost/v1/characters/${paladinId}/lay-on-hands`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify(LAY_ON_HANDS_SHEET_HEAL_BODY),
      }),
    );

  const hpNow = async (): Promise<number> =>
    (
      await db
        .select({ currentHitPoints: characterStats.currentHitPoints })
        .from(characterStats)
        .where(eq(characterStats.characterId, paladinId))
    )[0].currentHitPoints;

  const setHp = async (currentHitPoints: number): Promise<void> => {
    await db
      .update(characterStats)
      .set({ currentHitPoints })
      .where(eq(characterStats.characterId, paladinId));
  };

  beforeAll(async () => {
    if (!hasRealDb) return;
    db = realDb();
    const [existing] = await db
      .select({ id: classFeaturesLibrary.id })
      .from(classFeaturesLibrary)
      .where(
        and(
          eq(classFeaturesLibrary.className, 'Paladin'),
          eq(classFeaturesLibrary.featureName, 'Lay on Hands'),
        ),
      )
      .limit(1);
    featureId =
      existing?.id ??
      (
        await db
          .insert(classFeaturesLibrary)
          .values({
            className: 'Paladin',
            featureName: 'Lay on Hands',
            levelAcquired: 1,
            description: 'test',
            usageType: 'action',
            usesPerRest: 'long_rest',
            usesCount: null,
          })
          .returning({ id: classFeaturesLibrary.id })
      )[0].id;
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('1619-camp') })
      .returning({ id: campaigns.id });
    [{ id: paladinId }] = await db
      .insert(characters)
      .values({ userId, campaignId, name: testId('1619-paladin'), class: 'Paladin', level: 1 })
      .returning({ id: characters.id });
    await db.insert(characterStats).values({
      characterId: paladinId,
      charisma: 8,
      maxHitPoints: 12,
      currentHitPoints: 7,
      temporaryHitPoints: 0,
      isConscious: true,
      vitalState: 'standing',
    });
  });

  beforeEach(async () => {
    if (!hasRealDb) return;
    // A level-1 paladin: the pool is 5. Each test starts from the same state.
    await db.delete(featureUsageLog).where(eq(featureUsageLog.featureId, featureId));
    await db
      .delete(characterFeatures)
      .where(
        and(
          eq(characterFeatures.characterId, paladinId),
          eq(characterFeatures.featureId, featureId),
        ),
      );
    await setHp(7);
  });

  afterAll(async () => {
    await closeRealDb();
  });

  it('End session leaves the fight active and Resume reads it back; start new abandons it', async () => {
    const [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId: paladinId, sessionNumber: 3, status: 'active' })
      .returning({ id: gameSessions.id });
    const [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 2, currentTurnOrder: 1, version: 1 })
      .returning({ id: combatEncounters.id });
    const [{ id: participantId }] = await db
      .insert(combatParticipants)
      .values({
        encounterId,
        characterId: paladinId,
        name: 'Test Paladin',
        participantType: 'player',
        turnOrder: 0,
        initiative: 10,
        maxHp: 12,
      })
      .returning({ id: combatParticipants.id });
    let newSessionId: string | undefined;
    const encounterRow = async () =>
      (
        await db
          .select({
            status: combatEncounters.status,
            endedReason: combatEncounters.endedReason,
            currentRound: combatEncounters.currentRound,
            currentTurnOrder: combatEncounters.currentTurnOrder,
          })
          .from(combatEncounters)
          .where(eq(combatEncounters.id, encounterId))
      )[0];
    try {
      const ended = await endSession(sessionId);
      expect(ended.status, await ended.clone().text()).toBe(200);

      // The fight is still active, at the same round and turn.
      expect(await encounterRow()).toMatchObject({
        status: 'active',
        endedReason: null,
        currentRound: 2,
        currentTurnOrder: 1,
      });
      // Resume reads it through the real active route.
      const active = await readActive(sessionId);
      expect(active.status, await active.clone().text()).toBe(200);
      const body = (await active.json()) as {
        combat: {
          encounter: { id: string; currentRound: number; currentTurnOrder: number };
        } | null;
      };
      expect(body.combat?.encounter.id).toBe(encounterId);
      expect(body.combat?.encounter.currentRound).toBe(2);
      expect(body.combat?.encounter.currentTurnOrder).toBe(1);
      // The sheet still refuses the heal: the fight is live.
      expect((await layOnHandsHeal()).status).toBe(422);

      // Start new session ends the open fight as abandoned, with one engine line.
      const created = await startNewSession();
      expect(created.status, await created.clone().text()).toBe(201);
      newSessionId = ((await created.json()) as { id: string }).id;
      expect(await encounterRow()).toMatchObject({ status: 'completed', endedReason: 'abandoned' });
      const lines = await db
        .select({ message: dialogueHistory.message })
        .from(dialogueHistory)
        .where(
          and(eq(dialogueHistory.sessionId, sessionId), eq(dialogueHistory.speakerType, 'system')),
        );
      expect(lines.filter((l) => l.message.startsWith('The fight was abandoned'))).toHaveLength(1);

      const healed = await layOnHandsHeal();
      expect(healed.status, await healed.clone().text()).toBe(200);
      expect(await hpNow()).toBe(12);
    } finally {
      await db.delete(dialogueHistory).where(eq(dialogueHistory.sessionId, sessionId));
      await db.delete(combatParticipants).where(eq(combatParticipants.id, participantId));
      await db.delete(combatEncounters).where(eq(combatEncounters.id, encounterId));
      await db.delete(sessionChronicles).where(eq(sessionChronicles.sessionId, sessionId));
      await db.delete(gameSessions).where(eq(gameSessions.id, sessionId));
      if (newSessionId) await db.delete(gameSessions).where(eq(gameSessions.id, newSessionId));
    }
  });
});
