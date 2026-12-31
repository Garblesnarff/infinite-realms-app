/**
 * #2321: the game screen says how many story turns the player has left today. It reads that from
 * `GET /v1/llm/quota`. This suite holds the body the client tests feed to the screen
 * (`shared/test-fixtures/story-turns-left-2321.ts`) to the real route and the real `ai_usage`
 * table, and proves what the line says: a turn with a roll takes two, a failed turn gives its unit
 * back, and in a fight Attack, Move and End turn work with no story turn left.
 *
 * Faked: authentication and the model. No provider is called.
 */
import { afterAll, beforeAll, expect, mock, spyOn, test } from 'bun:test';
import { eq, sql } from 'drizzle-orm';
import { Elysia } from 'elysia';

import {
  campaigns,
  characterStats,
  characters,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  gameSessions,
  tacticalMaps,
} from '../../../../../db/schema/index';
import { combatIntentMoveBody } from '../../../../../shared/test-fixtures/combat-intent-move';
import {
  dailyStoryTurns,
  quotaStatusBody,
  type QuotaFixturePlan,
} from '../../../../../shared/test-fixtures/story-turns-left-2321';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

process.env.NODE_ENV ??= 'test';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';
process.env.CORS_ORIGIN ??= 'http://localhost:8891';
process.env.PORT ??= '8894';

const USER_PREFIX = `turns-left-2321-${process.pid}`;

/** Token format: `<prefix>-<plan>-<id>`. The route reads the plan again from the `users` row. */
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => {
    const userId = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
    if (!userId.startsWith(USER_PREFIX)) return { user: null, error: 'Unauthorized' };
    const plan = userId.slice(USER_PREFIX.length + 1).split('-')[0];
    return { user: { userId, email: `${userId}@fixture.test`, plan }, error: null };
  },
}));

const { createRequestPipelineApp } = await importWithRealDb(
  () => import('../../../http-pipeline.js'),
);
const { llmRoutes } = await importWithRealDb(() => import('../llm.js'));
const { intentRoutes } = await importWithRealDb(() => import('../combat/intents.js'));
const { LLMProviderService } = await importWithRealDb(
  () => import('../../../services/llm-provider-service.js'),
);

const app = hasRealDb
  ? createRequestPipelineApp()
      .use(llmRoutes)
      .use(new Elysia({ prefix: '/v1/combat' }).use(intentRoutes))
  : null;

if (!hasRealDb) console.warn('[turns-left] SKIPPED: set TEST_DATABASE_URL to run this suite.');

const users: string[] = [];

async function newUser(plan: QuotaFixturePlan, remaining: number): Promise<string> {
  const userId = `${USER_PREFIX}-${plan}-${testId('user')}`;
  users.push(userId);
  const today = new Date().toISOString().slice(0, 10);
  await realDb().execute(
    sql`INSERT INTO users (id, email, plan) VALUES (${userId}, ${`${userId}@fixture.test`}, ${plan})`,
  );
  await realDb().execute(sql`
    INSERT INTO ai_usage (user_id, plan, type, units, period_start)
    VALUES (${userId}, ${plan}, 'llm', ${dailyStoryTurns(plan) - remaining}, ${today})`);
  return userId;
}

const call = async (
  userId: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> => {
  const response = await app!.handle(
    new Request(`http://localhost${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${userId}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  );
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
};
const left = async (userId: string): Promise<unknown> =>
  (await call(userId, '/v1/llm/quota')).json.remaining;
/** The body `LlmApiClient.generateText` sends for a DM turn (as in llm-generate-quota-402). */
const storyTurn = (
  userId: string,
  playerInput: string,
): Promise<{ status: number; json: Record<string, unknown> }> =>
  call(userId, '/v1/llm/generate', {
    prompt: `The party stands at the door.\n${playerInput}`,
    player_input: playerInput,
    maxTokens: 8192,
    temperature: 0.9,
    provider: 'openrouter',
    requestType: 'user',
  });

describeWithDb('the story turns left today (#2321)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  let model: ReturnType<typeof spyOn>;

  beforeAll(() => {
    model = spyOn(LLMProviderService, 'generate').mockResolvedValue({
      text: JSON.stringify({ text: 'The door opens.' }),
      provider: 'openrouter',
      model: 'test/model',
    } as never);
  });

  afterAll(async () => {
    model.mockRestore();
    for (const userId of users) {
      await db.execute(sql`DELETE FROM ai_usage WHERE user_id = ${userId}`);
      await db.execute(sql`DELETE FROM users WHERE id = ${userId}`);
    }
    await closeRealDb();
  });

  test.each([
    ['free', 3],
    ['free', 1],
    ['free', 0],
    ['pro', 3],
    ['tester', 1],
  ] as const)('the route answers the body of the client tests: %s with %i', async (plan, count) => {
    const now = new Date();
    const answer = await call(await newUser(plan, count), '/v1/llm/quota');
    expect(answer).toEqual({
      status: 200,
      json: quotaStatusBody(plan, count, {
        daily: new Date(
          Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
        ).toISOString(),
        monthly: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString(),
      }),
    });
  });

  test('with 1 left, the action is told and the result of its roll is refused', async () => {
    const userId = await newUser('free', 1);
    expect((await storyTurn(userId, 'I listen at the door')).status).toBe(200);
    expect(await left(userId)).toBe(0);
    expect((await storyTurn(userId, 'Perception check: 15 (nat 13+2)')).status).toBe(402);
    expect(await left(userId)).toBe(0);
  });

  test('a turn that no storyteller answered is in the count again', async () => {
    const userId = await newUser('free', 3);
    model.mockResolvedValueOnce({
      text: '',
      error: 'stubbed upstream failure',
      // Not a status that the route tries again.
      status: 400,
      provider: 'openrouter',
      model: 'test/model',
    } as never);
    const failed = await storyTurn(userId, 'I open the door');
    expect(failed.json.degraded).toBe(true);
    expect(await left(userId)).toBe(3);
  });

  test('with 0 left, Move, Attack and End turn still work in a fight', async () => {
    const userId = await newUser('free', 0);
    const [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('2321-campaign') })
      .returning({ id: campaigns.id });
    const [{ id: characterId }] = await db
      .insert(characters)
      .values({
        userId,
        ownerId: userId,
        campaignId,
        name: testId('2321-hero'),
        class: 'Fighter',
        level: 1,
        classLevels: [{ className: 'Fighter', level: 1 }],
      })
      .returning({ id: characters.id });
    await db.insert(characterStats).values({
      characterId,
      strength: 16,
      constitution: 14,
      maxHitPoints: 40,
      currentHitPoints: 40,
      speed: 30,
      armorClass: 15,
    });
    const [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    const [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    try {
      const rows = await db
        .insert(combatParticipants)
        .values([
          {
            encounterId,
            characterId,
            name: 'The Veteran',
            participantType: 'player',
            turnOrder: 0,
            initiative: 20,
            armorClass: 15,
            maxHp: 40,
            speed: 30,
          },
          {
            encounterId,
            name: 'Training Golem',
            participantType: 'monster',
            turnOrder: 1,
            initiative: 10,
            armorClass: 1,
            maxHp: 200,
            speed: 30,
          },
        ])
        .returning({ id: combatParticipants.id, turnOrder: combatParticipants.turnOrder });
      const heroId = rows.find((row) => row.turnOrder === 0)!.id;
      const foeId = rows.find((row) => row.turnOrder === 1)!.id;
      await db.insert(combatParticipantStatus).values([
        { participantId: heroId, currentHp: 40, maxHp: 40, isConscious: true },
        { participantId: foeId, currentHp: 200, maxHp: 200, isConscious: true },
      ]);
      const token = { size: 'medium', speedFeet: 30, movementRemaining: 30 };
      await db.insert(tacticalMaps).values({
        sessionId,
        state: {
          id: testId('2321-map'),
          sessionId,
          width: 3,
          height: 3,
          cells: Array.from({ length: 3 }, () =>
            Array.from({ length: 3 }, () => ({
              terrain: 'floor',
              blocksMovement: false,
              blocksSight: false,
              cover: 0,
              elevation: 0,
            })),
          ),
          entities: [
            { id: heroId, name: 'The Veteran', type: 'pc', x: 0, y: 0, ...token },
            { id: foeId, name: 'Training Golem', type: 'monster', x: 2, y: 2, ...token },
          ],
          round: 1,
          sceneDescription: '2321 fixture',
        },
        active: true,
      });

      expect((await storyTurn(userId, 'I swing at the golem')).status).toBe(402);

      const intent = (body: unknown): ReturnType<typeof call> =>
        call(userId, `/v1/combat/${encounterId}/intent`, body);
      expect((await intent(combatIntentMoveBody(heroId, 1, 1))).status).toBe(200);
      const offered = await call(userId, `/v1/combat/${encounterId}/legal-actions`);
      const attack = (
        offered.json.actions as Array<{ type: string; weaponId?: string; targetIds?: string[] }>
      ).find((action) => action.type === 'attack');
      expect(attack?.targetIds).toContain(foeId);
      const struck = await intent({
        source: 'dm',
        intent: {
          type: 'attack',
          actorId: heroId,
          targetId: foeId,
          weaponId: attack!.weaponId,
          actionId: crypto.randomUUID(),
        },
      });
      expect(struck).toMatchObject({ status: 200 });
      const ended = await intent({
        source: 'player',
        intent: { type: 'end_turn', actorId: heroId, actionId: crypto.randomUUID() },
      });
      expect(ended).toMatchObject({ status: 200 });
      expect(await left(userId)).toBe(0);
    } finally {
      await db.delete(tacticalMaps).where(eq(tacticalMaps.sessionId, sessionId));
      await db.delete(combatParticipants).where(eq(combatParticipants.encounterId, encounterId));
      await db.delete(combatEncounters).where(eq(combatEncounters.id, encounterId));
      await db.delete(gameSessions).where(eq(gameSessions.id, sessionId));
      await db.delete(characters).where(eq(characters.id, characterId));
      await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    }
  });
});
