/**
 * #2383: a typed attack fights the creature that the player named, also after one "no". The real
 * generate, declared-attack and pending routes against a real database; only sign-in, the usage
 * count and the DM's words are stand-ins.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL — see services/__tests__/fixtures/real-db.ts.
 */
import { afterAll, beforeAll, beforeEach, expect, mock, test } from 'bun:test';
import { asc, eq, sql } from 'drizzle-orm';

import {
  campaignChunks,
  campaigns,
  characters,
  dialogueHistory,
  gameSessions,
  starterCampaigns,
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

const userId = testId('typed-attack-user');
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

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describeWithDb('a typed attack fights the creature that the player named (#2383)', () => {
  const app = hasRealDb
    ? createRequestPipelineApp().use(llmRoutes).use(combatRoutes)
    : (null as never);
  const starterId = testId('typed-attack-story');
  let campaignId = '';
  let characterId = '';
  let sessionId = '';
  const player = () => ({ characterId, name: 'Adda', initiativeModifier: 2 });

  const send = async (path: string, method: string, body?: unknown): Promise<Json> => {
    const response = await app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
    const json = (await response.json()) as Json;
    expect(response.ok, `${response.status} ${JSON.stringify(json)}`).toBe(true);
    return json;
  };

  /** The fight that the DM's reply offers for this message, with who stands in it. */
  const dmAnswers = async (playerInput: string, foe: string | null) => {
    dmReply = {
      text: 'The air goes still.',
      narration_segments: [],
      roll_requests: [],
      combat_transition: foe ? 'start' : 'none',
      scene_spec: null,
      map_actions: [],
      handout_actions: [],
      combatants: foe ? [{ name: foe, count: 1 }] : [],
      combat_actions: [],
    };
    const { text } = await send('/v1/llm/generate', 'POST', {
      prompt: 'Continue the scene.',
      player_input: playerInput,
      sessionId,
      combatEntry: { sessionId, player: player() },
    });
    const pending = (JSON.parse(text) as Json).combat_entry_pending;
    return pending
      ? {
          target: pending.declaredAttack?.actorName ?? null,
          foes: pending.combatants.map((combatant: Json) => combatant.name),
        }
      : null;
  };

  /** The fight that opens from the player's own words, before the DM is asked. */
  const declares = async (
    playerInput: string,
    recentNarration = 'The wind blows.',
  ): Promise<string | null> => {
    const { pending } = await send(`/v1/combat/sessions/${sessionId}/declared-attack`, 'POST', {
      playerInput,
      player: player(),
      recentNarration,
    });
    return pending?.declaredAttack.actorName ?? null;
  };

  const saysNo = () => send(`/v1/combat/sessions/${sessionId}/pending`, 'DELETE');

  const engineLines = async (): Promise<string[]> => {
    const rows = await realDb()
      .select({ message: dialogueHistory.message, speaker: dialogueHistory.speakerType })
      .from(dialogueHistory)
      .where(eq(dialogueHistory.sessionId, sessionId))
      .orderBy(asc(dialogueHistory.createdAt));
    return rows.flatMap((row) => (row.speaker === 'system' && row.message ? [row.message] : []));
  };

  beforeAll(async () => {
    if (!hasRealDb) return;
    const db = realDb();
    await db.insert(starterCampaigns).values({
      id: starterId,
      slug: starterId,
      title: 'Typed attacks',
      genre: ['fantasy'],
      tone: ['dark'],
      difficulty: 'easy',
      premise: 'A test story.',
      overview: 'A test story.',
    } as never);
    // Plain SQL: a scratch database without pgvector has no embedding column.
    for (const [name, type] of [
      ['The Glass Prophet', 'npc_tier1'],
      ['Glass Prowler', 'monster'],
    ])
      await db.execute(sql`INSERT INTO campaign_chunks (campaign_id, chunk_type, entity_name, content, source_file)
        VALUES (${starterId}, ${type}, ${name}, ${name}, 'campaign-bible.md')`);
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('typed-attack-camp') })
      .returning({ id: campaigns.id });
    [{ id: characterId }] = await db
      .insert(characters)
      .values({ userId, campaignId, name: 'Adda', class: 'Fighter', level: 3 })
      .returning({ id: characters.id });
  });

  beforeEach(async () => {
    await resetPendingCombatEntries();
    [{ id: sessionId }] = await realDb()
      .insert(gameSessions)
      .values({
        campaignId,
        characterId,
        starterCampaignId: starterId,
        sessionNumber: 1,
        status: 'active',
      })
      .returning({ id: gameSessions.id });
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    const db = realDb();
    await db.delete(gameSessions).where(eq(gameSessions.campaignId, campaignId));
    await db.delete(characters).where(eq(characters.id, characterId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await db.delete(campaignChunks).where(eq(campaignChunks.campaignId, starterId));
    await db.delete(starterCampaigns).where(eq(starterCampaigns.id, starterId));
    await closeRealDb();
  });

  test("the adventure's own monster is the foe, not the person with the same word", async () => {
    expect(await declares('I attack the Glass Prowler with my longbow!')).toBe('Glass Prowler');
    expect(await declares('I attack the prowler', 'A Glass Prowler crouches ahead.')).toBe(
      'Glass Prowler',
    );
    expect(await declares('I attack the prowler')).toBeNull();
    expect(await declares('I attack the prophet')).toBe('The Glass Prophet');
    expect(await declares('I attack the glass window')).toBeNull();
    // The way without the first question: the DM answers, and brings no fight.
    expect(await dmAnswers('I attack the glass window', null)).toBeNull();
  });

  test("a creature that only the DM's reply knows is the foe when the player named it", async () => {
    expect(await dmAnswers('I attack the Glass Stalker!', 'Glass Stalker')).toEqual({
      target: 'Glass Stalker',
      foes: ['Glass Stalker'],
    });
  });

  test.each([
    ['Goblin', 'I attack the goblin with my longsword!', 'the Goblin'],
    ['Glass Prowler', 'I attack the prowler', 'the Glass Prowler'],
  ])('after a "no" to %s the line says how, and it works', async (foe, attack, words) => {
    expect(await dmAnswers('I look around.', foe)).toMatchObject({ foes: [foe] });
    await saysNo();
    const line = `You declined this fight. Type "I attack ${words}" to start it.`;
    expect(await engineLines()).toEqual([line]);
    // #2179: the DM asks again. No fight is offered, and the line is not repeated.
    expect(await dmAnswers('I walk on.', foe)).toBeNull();
    expect(await engineLines()).toEqual([line]);

    expect(await declares(`I attack ${words}`)).toBe(foe);
    // "Do something else" on that card: the DM answers the same words, and the "no" was lifted. The
    // line still stands in the story, so it must still work, each time.
    await dmAnswers(`I attack ${words}`, null);
    await saysNo();
    expect(await declares(attack)).toBe(foe);
    await dmAnswers('I walk on.', foe);
    await saysNo();
    // One line for each "no".
    expect(await engineLines()).toEqual([line, line, line]);
    expect(await declares(`I attack ${words}`)).toBe(foe);
    expect(await declares(`I attack ${words}`)).toBe(foe);
  });
});
