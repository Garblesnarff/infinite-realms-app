/**
 * #2402: the DM's words that bring a foe in stay in the story when the player takes the fight.
 * The reply starts a fight and asks for no roll. Real: the generate, enter and decline routes and
 * the database. Stand-ins: sign-in, the usage count and the DM's words.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL — see services/__tests__/fixtures/real-db.ts.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, expect, mock, test } from 'bun:test';
import { asc, eq, sql } from 'drizzle-orm';

import {
  campaigns,
  characters,
  characterStats,
  dialogueHistory,
  dmReplyRecords,
  gameSessions,
  tacticalMaps,
} from '../../../../../db/schema/index';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

process.env.PORT ??= '8894';
process.env.CORS_ORIGIN ??= 'http://localhost:8891';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';
process.env.NODE_ENV ??= 'test';
process.env.RATE_LIMIT_LLM_IP_FREE = '10000';
process.env.RATE_LIMIT_LLM_USER_FREE = '10000';

const userId = testId('fight-opening-user');
let dmReply: Record<string, unknown> = {};

mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId, email: 'player@example.test', plan: 'free' },
    error: null,
  }),
}));
mock.module('../../../services/ai-usage-service.js', () => ({
  AIUsageService: {
    checkQuotaAndConsume: async () => ({
      allowed: true,
      remaining: 99,
      resetAt: new Date(Date.now() + 60_000),
    }),
    recordProviderUsage: async () => {},
    deleteUsageRows: async () => ({ deleted: 0 }),
  },
}));
mock.module('../../../services/llm-provider-service.js', () => ({
  LLMProviderService: {
    generate: async () => ({
      text: JSON.stringify(dmReply),
      provider: 'openrouter',
      model: 'test/model',
    }),
  },
}));

const { createRequestPipelineApp } = await importWithRealDb(
  () => import('../../../http-pipeline.js'),
);
const { llmRoutes } = await importWithRealDb(() => import('../llm.js'));
const { combatRoutes } = await importWithRealDb(() => import('../combat/index.js'));
const { resetPendingCombatEntries } = await importWithRealDb(
  () => import('../../../services/combat/pending-combat-entry.js'),
);

const { SessionMessageService } = await importWithRealDb(
  () => import('../../../services/session/session-message-service.js'),
);

const WORDS =
  'The bank answers. Something low and long, made of green glass, slides into the water.';

describeWithDb('the words that open a fight stay in the story (#2402)', () => {
  const app = hasRealDb
    ? createRequestPipelineApp().use(llmRoutes).use(combatRoutes)
    : (null as never);
  let campaignId = '';
  let characterId = '';
  let sessionId = '';
  let offer: { combatants: Array<{ name: string; count: number }>; sceneSpec: unknown };
  // The foe wins initiative and acts at once, so its line must stand after the words too.
  const player = () => ({
    characterId,
    name: 'Adda',
    initiativeModifier: -30,
    hpCurrent: 30,
    hpMax: 30,
  });

  const request = async (method: string, path: string, body?: unknown): Promise<string> => {
    const response = await app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
    const text = await response.text();
    expect(response.ok, `${response.status} ${text}`).toBe(true);
    return text;
  };

  /** A turn whose reply offers a fight. Returns the id that the client reserved for the reply. */
  const dmOffersFight = async (text: string, rollRequests: unknown[] = []): Promise<string> => {
    dmReply = {
      text,
      narration_segments: [],
      roll_requests: rollRequests,
      combat_transition: 'start',
      scene_spec: { environment: 'ship_deck', size: 'medium', sceneDescription: 'A barge.' },
      map_actions: [],
      handout_actions: [],
      combatants: [{ name: 'Glass Prowler', count: 1 }],
      combat_actions: [],
    };
    const messageId = randomUUID();
    const answer = JSON.parse(
      await request('POST', '/v1/llm/generate', {
        prompt: 'Continue the scene.',
        player_input: 'I look at the bank.',
        sessionId,
        combatEntry: { sessionId, player: player() },
        dmReply: { messageId, inCombat: false, narrationGated: true },
      }),
    );
    expect(answer.dmReplyPersisted).toBe(false);
    offer = JSON.parse(answer.text).combat_entry_pending;
    expect(await rows()).toEqual([]);
    return messageId;
  };

  /** The body that the page posts (`enterPayload` in combat-entry-delivery.ts): its own offer. */
  const enter = (combatants = offer.combatants) =>
    request('POST', `/v1/combat/sessions/${sessionId}/enter`, {
      combatants,
      sceneSpec: offer.sceneSpec,
      player: player(),
      playerInitiativeRoll: 1,
    });

  const rows = async () =>
    (
      await realDb()
        .select()
        .from(dialogueHistory)
        .where(eq(dialogueHistory.sessionId, sessionId))
        .orderBy(asc(dialogueHistory.createdAt), asc(dialogueHistory.sequenceNumber))
    ).map(({ id, speakerType, message }) => ({ id, speakerType, message }));

  const recordState = async (id: string) =>
    (await realDb().select().from(dmReplyRecords).where(eq(dmReplyRecords.id, id)))[0]?.state;

  beforeAll(async () => {
    if (!hasRealDb) return;
    const db = realDb();
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('fight-opening-camp') })
      .returning({ id: campaigns.id });
    [{ id: characterId }] = await db
      .insert(characters)
      .values({ userId, campaignId, name: 'Adda', class: 'Fighter', level: 3 })
      .returning({ id: characters.id });
    await db.insert(characterStats).values({
      characterId,
      currentHitPoints: 30,
      maxHitPoints: 30,
      armorClass: 12,
      speed: 30,
    });
  });

  beforeEach(async () => {
    await resetPendingCombatEntries();
    [{ id: sessionId }] = await realDb()
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    const db = realDb();
    for (const { id } of await db
      .select({ id: gameSessions.id })
      .from(gameSessions)
      .where(eq(gameSessions.campaignId, campaignId))) {
      await db.delete(dmReplyRecords).where(eq(dmReplyRecords.sessionId, id));
      await db.delete(tacticalMaps).where(eq(tacticalMaps.sessionId, id));
      await db.delete(gameSessions).where(eq(gameSessions.id, id));
    }
    await db.delete(characters).where(eq(characters.id, characterId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  test('they are saved once, before the first line of the fight', async () => {
    const id = await dmOffersFight(WORDS);
    await enter();
    const saved = await rows();
    expect(saved[0]).toEqual({ id, speakerType: 'dm', message: WORDS });
    expect(saved.length).toBeGreaterThan(1);
    expect(saved.slice(1).every((row) => row.speakerType === 'system')).toBe(true);
    expect(await recordState(id)).toBe('persisted');
  });

  // #1390 saved these only for `fromPending`, which the page does not send.
  test('they are saved also when the reply asks for the initiative roll', async () => {
    const id = await dmOffersFight(WORDS, [
      {
        type: 'initiative',
        formula: '1d20+2',
        purpose: 'Initiative',
        dc: null,
        ac: null,
        advantage: false,
        disadvantage: false,
      },
    ]);
    await enter();
    expect((await rows())[0]).toEqual({ id, speakerType: 'dm', message: WORDS });
  });

  // An offer lives 90 seconds, and the card on the page stays longer.
  const waits = (seconds: number) =>
    realDb().execute(sql`
      UPDATE game_sessions SET session_state = jsonb_set(session_state,
        '{combatEntryPending,proposedAt}', to_jsonb(${Date.now() - seconds * 1000}::bigint))
      WHERE id = ${sessionId}`);

  test('a player who rolls after 100 seconds keeps them', async () => {
    const id = await dmOffersFight(WORDS);
    await waits(100);
    await enter();
    const saved = await rows();
    expect(saved[0]).toEqual({ id, speakerType: 'dm', message: WORDS });
    expect(saved.filter((row) => row.speakerType === 'dm')).toHaveLength(1);
    // The fight starts, so nothing says that its moment passed.
    expect(saved.some((row) => row.message.startsWith('The moment to start'))).toBe(false);
  });

  test('they are saved once when the page finds that the offer is over', async () => {
    const id = await dmOffersFight(WORDS);
    await waits(100);
    await request('GET', `/v1/combat/sessions/${sessionId}/active`);
    await enter();
    const saved = await rows();
    expect(saved[0]).toEqual({ id, speakerType: 'dm', message: WORDS });
    expect(saved[1]?.message).toStartWith('The moment to start the fight passed.');
    expect(saved.filter((row) => row.speakerType === 'dm')).toHaveLength(1);
  });

  // A page that was loaded again asks for the offer first (`GET /active`).
  const loadPage = async () =>
    JSON.parse(await request('GET', `/v1/combat/sessions/${sessionId}/active`));

  test('a page that is loaded again gets them with the offer, once', async () => {
    const id = await dmOffersFight(WORDS);
    const page = await loadPage();
    expect(page.combatEntryPending.combatants[0].name).toBe('Glass Prowler');
    expect(page.combatEntryWordsId).toBe(id);
    expect((await loadPage()).combatEntryWordsId).toBe(id);
    expect(await rows()).toEqual([{ id, speakerType: 'dm', message: WORDS }]);
    await enter();
    const saved = await rows();
    expect(saved[0]?.id).toBe(id);
    expect(saved.filter((row) => row.speakerType === 'dm')).toHaveLength(1);
  });

  test('a fight that is refused after a reload keeps them, before the line of the refusal', async () => {
    const id = await dmOffersFight(WORDS);
    await loadPage();
    await request('DELETE', `/v1/combat/sessions/${sessionId}/pending`);
    const saved = await rows();
    expect(saved).toHaveLength(2);
    expect(saved[0]).toEqual({ id, speakerType: 'dm', message: WORDS });
    expect(saved[1]?.speakerType).toBe('system');
  });

  test('the page that holds the reply saves over the same row after a refusal', async () => {
    const id = await dmOffersFight(WORDS);
    await loadPage();
    await request('DELETE', `/v1/combat/sessions/${sessionId}/pending`);
    await SessionMessageService.addMessages(
      [{ id, sessionId, speakerType: 'dm', message: `${WORDS} It waits.` }],
      userId,
    );
    const saved = await rows();
    expect(saved).toHaveLength(2);
    expect(saved[0]).toEqual({ id, speakerType: 'dm', message: `${WORDS} It waits.` });
  });

  test('words that claim a wound without a die are not shown after a reload', async () => {
    const id = await dmOffersFight(
      'The glass prowler rakes its claws across your chest and you take 7 damage.',
    );
    const page = await loadPage();
    expect(page.combatEntryPending).toBeTruthy();
    expect(page.combatEntryWordsId).toBeUndefined();
    expect(await rows()).toEqual([]);
    expect(await recordState(id)).toBe('cancelled');
  });

  test('they are not saved for a fight with another creature', async () => {
    const id = await dmOffersFight(WORDS);
    await enter([{ name: 'Hollow Warden', count: 1 }]);
    expect((await rows()).some((row) => row.id === id)).toBe(false);
    expect(await recordState(id)).toBe('held');
  });

  test('a refused fight does not save them behind the player: the page saves its own reply', async () => {
    const id = await dmOffersFight(WORDS);
    await request('DELETE', `/v1/combat/sessions/${sessionId}/pending`);
    expect((await rows()).some((row) => row.id === id)).toBe(false);
    expect(await recordState(id)).toBe('cancelled');
  });

  test('words that claim a wound without a die are not saved', async () => {
    const id = await dmOffersFight(
      'The glass prowler rakes its claws across your chest and you take 7 damage.',
    );
    await enter();
    expect((await rows()).some((row) => row.id === id)).toBe(false);
    expect(await recordState(id)).toBe('cancelled');
  });
});
