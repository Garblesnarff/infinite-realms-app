/* eslint-disable max-lines -- one fixture: the seeded old session, the cut turn and the two reads. */
/**
 * #2048: a DM reply on a resumed old session showed only after a reload, and the Breath Clock
 * moved 1/6 to 0/6 across that reload.
 *
 * This is the server half of the fix. It seeds a session with October-shape history (29 turns),
 * plays one turn through the real `POST /v1/llm/generate` with streaming on, and cuts the stream
 * before `done`, as a proxy cut or a dropped connection does. Then it reads the session back
 * through the real routes the client's failed-turn read uses:
 *  - `GET /v1/sessions/:id/messages?offset=0&limit=SAVED_REPLY_WINDOW`, the newest rows: the reply is there,
 *    under the id the client reserved for the turn, in the shape the client test feeds;
 *  - `GET /v1/sessions/:id/trackers`: the server's clock after the turn.
 *
 * Only the sign-in and the model are replaced (spies restored after the turn). Nothing here calls
 * a live DM or a paid provider. Shared fixture: `shared/test-fixtures/dm-saved-reply-2048.ts`.
 */
import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { eq } from 'drizzle-orm';

import {
  BREATH_AFTER_TURN,
  BREATH_BEFORE_TURN,
  BREATH_TURN,
  OCTOBER_TURN_COUNT,
  SAVED_REPLY_ROW_KEYS,
  SAVED_REPLY_WINDOW,
  octoberHistory,
} from '../../../../../shared/test-fixtures/dm-saved-reply-2048';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  realDbUrl,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

if (hasRealDb) {
  const target = new URL(realDbUrl);
  if (target.hostname !== '127.0.0.1' || target.port !== '55432') {
    throw new Error(
      `[dm-saved-reply-2048] refusing real-DB fixtures against ${target.hostname}:${target.port}; use the dedicated Postgres at 127.0.0.1:55432`,
    );
  }
}

process.env.PORT ??= '8893';
process.env.CORS_ORIGIN ??= 'http://localhost:8891';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';
process.env.NODE_ENV ??= 'test';
process.env.OPENROUTER_API_KEY ??= 'test-openrouter-key';

const authModule = await importWithRealDb(() => import('../../../lib/auth.js'));
const { LLMProviderService } = await importWithRealDb(
  () => import('../../../services/llm-provider-service.js'),
);
const dmReplyPersistence = await importWithRealDb(
  () => import('../../../services/dm/dm-reply-persistence.js'),
);
const { createRequestPipelineApp } = await importWithRealDb(
  () => import('../../../http-pipeline.js'),
);
const { llmRoutes } = await importWithRealDb(() => import('../llm.js'));
const { sessionMessageRoutes } = await importWithRealDb(() => import('../session-messages.js'));
const { sessionsRoutes } = await importWithRealDb(() => import('../sessions.js'));
const {
  campaignRules,
  campaigns,
  characterStats,
  characters,
  dialogueHistory,
  gameSessions,
  sessionTrackers,
  starterCampaigns,
  users,
} = await importWithRealDb(() => import('../../../../../db/schema/index.js'));
const { sql } = await importWithRealDb(() => import('../../../lib/db.js'));

describeWithDb('#2048 a cut DM turn on an old session: the saved reply and clock', () => {
  let database = null as unknown as ReturnType<typeof realDb>;
  const userId = testId('saved-reply-2048-user');
  const starterId = testId('saved-reply-2048-starter');
  let campaignId = '';
  let characterId = '';
  let sessionId = '';

  beforeAll(async () => {
    if (!hasRealDb) return;
    database = realDb();
    await database
      .insert(users)
      .values({ id: userId, email: 'saved-reply-2048@example.test', plan: 'tester' })
      .onConflictDoUpdate({ target: users.id, set: { plan: 'tester' } });
    await database.insert(starterCampaigns).values({
      id: starterId,
      slug: starterId,
      title: 'The Breath Clock',
      genre: ['horror'],
      tone: ['dark'],
      difficulty: 'medium',
      levelRange: '3',
      estimatedSessions: 'One-shot — 1 session',
      premise: 'A one-shot paced by the Breath Clock.',
      isPublished: true,
    });
    await database.insert(campaignRules).values(
      [2, 4, 6].map((n) => ({
        campaignId: starterId,
        ruleType: 'causality' as const,
        condition: `the Breath Clock reaches ${n}`,
        effect: `The Breath Clock stands at ${n} of 6 segments.`,
        priority: 8,
        metadata: n === 6 ? { limit: 6, at_limit: 'climax' } : {},
      })),
    );
    [{ id: campaignId }] = await database
      .insert(campaigns)
      .values({ userId, name: testId('saved-reply-2048'), campaignLength: 'one-shot' })
      .returning({ id: campaigns.id });
    [{ id: characterId }] = await database
      .insert(characters)
      .values({ userId, campaignId, name: 'Isla Brennan', class: 'Rogue', level: 3 })
      .returning({ id: characters.id });
    await database.insert(characterStats).values({
      characterId,
      armorClass: 14,
      maxHitPoints: 21,
      currentHitPoints: 21,
      strength: 10,
      dexterity: 16,
      constitution: 12,
      intelligence: 12,
      wisdom: 13,
      charisma: 10,
    });
    [{ id: sessionId }] = await database
      .insert(gameSessions)
      .values({
        campaignId,
        characterId,
        sessionNumber: 1,
        status: 'active',
        turnCount: OCTOBER_TURN_COUNT,
        starterCampaignId: starterId,
        startTime: new Date('2026-10-14T18:55:00.000Z'),
      })
      .returning({ id: gameSessions.id });
    await database.insert(dialogueHistory).values(
      octoberHistory().map((row) => ({
        sessionId,
        speakerType: row.speakerType,
        message: row.message,
        timestamp: row.timestamp,
        createdAt: row.timestamp,
        context: row.context,
      })),
    );
    await database.insert(sessionTrackers).values({ sessionId, ...BREATH_BEFORE_TURN });
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    try {
      if (sessionId) {
        await database.delete(dialogueHistory).where(eq(dialogueHistory.sessionId, sessionId));
        await database.delete(gameSessions).where(eq(gameSessions.id, sessionId));
      }
      if (characterId) await database.delete(characters).where(eq(characters.id, characterId));
      if (campaignId) await database.delete(campaigns).where(eq(campaigns.id, campaignId));
      await database.delete(campaignRules).where(eq(campaignRules.campaignId, starterId));
      await database.delete(starterCampaigns).where(eq(starterCampaigns.id, starterId));
      await sql`DELETE FROM ai_usage WHERE user_id = ${userId}`.catch(() => {});
      await database.delete(users).where(eq(users.id, userId));
    } finally {
      await closeRealDb();
    }
  });

  const replyRowExists = async (id: string): Promise<boolean> =>
    (
      await database
        .select({ id: dialogueHistory.id })
        .from(dialogueHistory)
        .where(eq(dialogueHistory.id, id))
    ).length > 0;

  test('the stream is cut before done; the newest rows hold the reply under the reserved id, and the clock reads the server value', async () => {
    const auth = spyOn(authModule, 'authenticateRequest').mockResolvedValue({
      user: { userId, email: 'saved-reply-2048@example.test', plan: 'tester' },
      error: null,
    } as never);
    const model = spyOn(LLMProviderService, 'generate').mockResolvedValue({
      text: JSON.stringify(BREATH_TURN.reply),
      provider: 'openrouter',
      model: 't/m',
      usage: { inputTokens: 4200, outputTokens: 310 },
    } as never);
    const watchdog = spyOn(dmReplyPersistence, 'scheduleDmReplyWatchdog').mockResolvedValue(
      undefined as never,
    );
    const trustProxyHeaders = process.env.TRUST_PROXY_HEADERS;
    process.env.TRUST_PROXY_HEADERS = 'true';
    const replyId = crypto.randomUUID();
    let modelCalls = 0;
    try {
      // The player's row, saved by the client before the DM call.
      await database.insert(dialogueHistory).values({
        sessionId,
        speakerType: 'player',
        message: BREATH_TURN.playerInput,
      });
      const response = await createRequestPipelineApp()
        .use(llmRoutes)
        .handle(
          new Request('http://localhost/v1/llm/generate', {
            method: 'POST',
            headers: {
              authorization: 'Bearer t',
              'content-type': 'application/json',
              'x-forwarded-for': '198.51.100.48',
            },
            body: JSON.stringify({
              prompt: `<campaign>The Breath Clock</campaign>\n<player_input>\n${BREATH_TURN.playerInput}\n</player_input>`,
              sessionId,
              player_input: BREATH_TURN.playerInput,
              temperature: 0.9,
              maxTokens: 8192,
              requestType: 'user',
              stream: true,
              dmReply: { messageId: replyId, inCombat: false, narrationGated: false },
              combatEntry: {
                sessionId,
                player: { characterId, name: 'Isla Brennan', initiativeModifier: 3 },
              },
            }),
          }),
        );
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type') ?? '').toContain('text/event-stream');
      // The cut: the client goes away before any `done` event is read.
      if (!response.body) throw new Error('[dm-saved-reply-2048] the stream had no body');
      const reader = response.body.getReader();
      await reader.cancel();

      // The turn carries on server-side; wait (bounded) for its saved row.
      const deadline = Date.now() + 10_000;
      while (!(await replyRowExists(replyId)) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    } finally {
      modelCalls = model.mock.calls.length;
      if (trustProxyHeaders === undefined) delete process.env.TRUST_PROXY_HEADERS;
      else process.env.TRUST_PROXY_HEADERS = trustProxyHeaders;
      auth.mockRestore();
      model.mockRestore();
      watchdog.mockRestore();
    }
    expect(modelCalls).toBe(1);

    // The client's failed-turn read: offset 0 is the newest row (getRecentMessages orders by
    // timestamp descending), so this is the session's newest SAVED_REPLY_WINDOW rows.
    const read = async (path: string): Promise<Record<string, unknown>> => {
      const readAuth = spyOn(authModule, 'authenticateRequest').mockResolvedValue({
        user: { userId, email: 'saved-reply-2048@example.test', plan: 'tester' },
        error: null,
      } as never);
      try {
        const res = await createRequestPipelineApp()
          .use(sessionMessageRoutes)
          .use(sessionsRoutes)
          .handle(
            new Request(`http://localhost${path}`, { headers: { authorization: 'Bearer t' } }),
          );
        expect(res.status).toBe(200);
        return (await res.json()) as Record<string, unknown>;
      } finally {
        readAuth.mockRestore();
      }
    };
    const page = (await read(
      `/v1/sessions/${sessionId}/messages?offset=0&limit=${SAVED_REPLY_WINDOW}`,
    )) as { messages: Array<Record<string, unknown>>; total: number };
    expect(page.total).toBe(OCTOBER_TURN_COUNT * 2 + 2);
    const reply = page.messages.find((row) => row.id === replyId);
    if (!reply) throw new Error('[dm-saved-reply-2048] the reply is not in the newest rows');
    expect(Object.keys(reply).sort()).toEqual(SAVED_REPLY_ROW_KEYS);
    expect(reply.speaker_type).toBe('dm');
    expect(reply.message).toBe(BREATH_TURN.reply.text);
    expect(page.messages[page.messages.length - 1]?.id).toBe(replyId);

    const { trackers } = (await read(`/v1/sessions/${sessionId}/trackers`)) as {
      trackers: unknown;
    };
    expect(trackers).toEqual(BREATH_AFTER_TURN);
  });
});
