/* eslint-disable max-lines */
/**
 * #2373: a finished story gets its chronicle by itself, and only one.
 *
 * Real: the ending applier, the death of a hero in a fight, the End session route, the chronicles
 * router, the generator, its quota, and the tables. Stand-in: the model's answer (counted) and the
 * picture (no FAL key in this process).
 */
import { afterAll, beforeAll, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { and, eq } from 'drizzle-orm';

process.env.PORT ??= '3001';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';
process.env.CORS_ORIGIN ??= 'http://localhost:8891';
delete process.env.FAL_API_KEY;

import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

const LEGEND = testId('finished-chronicle-legend');
const FREE = testId('finished-chronicle-free');

mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => {
    const token = request.headers.get('authorization')?.split(' ').at(-1) ?? '';
    return token === LEGEND || token === FREE
      ? { user: { userId: token, plan: token === LEGEND ? 'pro' : 'free' }, error: null }
      : { user: null, error: 'Unauthorized' };
  },
}));

const {
  campaigns,
  characterStats,
  characters,
  combatEncounters,
  dialogueHistory,
  gameSessions,
  sessionChronicles,
  users,
} = await importWithRealDb(() => import('../../../../../db/schema/index.js'));
const { applyStoryEnding, placeEndingLineAfterReply } = await importWithRealDb(
  () => import('../../../services/dm/story-ending.js'),
);
const { SessionService } = await importWithRealDb(
  () => import('../../../services/session-service.js'),
);
const { concludeEncounter } = await importWithRealDb(
  () => import('../../../services/combat/combat-ending.js'),
);
const { chroniclesRouter } = await importWithRealDb(
  () => import('../../../trpc/routers/chronicles.js'),
);
const { LLMProviderService } = await importWithRealDb(
  () => import('../../../services/llm-provider-service.js'),
);
const { createRequestPipelineApp } = await importWithRealDb(
  () => import('../../../http-pipeline.js'),
);
const { sessionsRoutes } = await importWithRealDb(() => import('../sessions.js'));

const SUMMARY = 'The bell fell silent and the town woke.';

describeWithDb('#2373 the chronicle of a finished story', () => {
  const database = hasRealDb ? realDb() : (null as never);
  const app = hasRealDb ? createRequestPipelineApp().use(sessionsRoutes) : null;
  const prompts: string[] = [];
  /** The model answers when this resolves; it throws when `modelFails` is set. */
  let modelGate: Promise<void> = Promise.resolve();
  let modelFails = false;
  let modelTitle = 'The Last Bell';

  beforeAll(async () => {
    for (const [id, plan] of [
      [LEGEND, 'pro'],
      [FREE, 'free'],
    ] as const) {
      await database.insert(users).values({ id, email: `${id}@example.test`, plan });
    }
    spyOn(LLMProviderService, 'generate').mockImplementation(async (options) => {
      prompts.push(String(options.prompt));
      await modelGate;
      if (modelFails) return { text: '', error: 'provider down' } as never;
      return {
        text: JSON.stringify({
          chapterTitle: modelTitle,
          chronicleText: 'The hero stopped the bell.',
          previouslyOn: 'Previously, the bell rang.',
          illustrationPrompt: 'a silent bell',
        }),
      } as never;
    });
  });

  beforeEach(() => {
    prompts.length = 0;
    modelGate = Promise.resolve();
    modelFails = false;
    modelTitle = 'The Last Bell';
  });

  afterAll(async () => {
    try {
      if (!hasRealDb) return;
      for (const id of [LEGEND, FREE]) {
        const own = await database
          .select({ id: characters.id })
          .from(characters)
          .where(eq(characters.userId, id));
        for (const hero of own) {
          await database.delete(gameSessions).where(eq(gameSessions.characterId, hero.id));
        }
        await database.delete(characters).where(eq(characters.userId, id));
        await database.delete(campaigns).where(eq(campaigns.userId, id));
        const { sql } = await import('../../../lib/db.js');
        await sql`DELETE FROM ai_usage WHERE user_id = ${id}`;
        await database.delete(users).where(eq(users.id, id));
      }
    } finally {
      await closeRealDb();
    }
  });

  const oneShot = async (
    userId: string,
    campaignLength = 'one-shot',
  ): Promise<{ sessionId: string; characterId: string }> => {
    const [campaign] = await database
      .insert(campaigns)
      .values({ userId, name: 'Twelve Bells', campaignLength })
      .returning({ id: campaigns.id });
    const [hero] = await database
      .insert(characters)
      .values({ userId, campaignId: campaign.id, name: 'Ilse', class: 'Wizard', level: 1 })
      .returning({ id: characters.id });
    await database
      .insert(characterStats)
      .values({ characterId: hero.id, currentHitPoints: 8, maxHitPoints: 8 });
    const [session] = await database
      .insert(gameSessions)
      .values({
        campaignId: campaign.id,
        characterId: hero.id,
        sessionNumber: 1,
        status: 'active',
        turnCount: 1,
      })
      .returning({ id: gameSessions.id });
    await database.insert(dialogueHistory).values({
      sessionId: session.id,
      speakerType: 'player',
      message: 'I cut the rope of the bell.',
      sequenceNumber: 1,
    });
    return { sessionId: session.id, characterId: hero.id };
  };

  /** What /v1/llm/generate does on the ending turn: the ending, the stored reply, the reorder. */
  const endStory = async (sessionId: string, userId: string): Promise<void> => {
    const result = await applyStoryEnding({ userId, sessionId, ending: { summary: SUMMARY } });
    expect(result.outcome).toMatch(/applied/);
    const reply = 'The rope parts. The last bell never rings.';
    const [stored] = await database
      .select({ id: dialogueHistory.id })
      .from(dialogueHistory)
      .where(and(eq(dialogueHistory.sessionId, sessionId), eq(dialogueHistory.message, reply)));
    if (!stored) {
      await database
        .insert(dialogueHistory)
        .values({ sessionId, speakerType: 'dm', message: reply, sequenceNumber: 50 });
    }
    await placeEndingLineAfterReply({ sessionId, userId });
  };

  const rowsOf = (sessionId: string): Promise<(typeof sessionChronicles.$inferSelect)[]> =>
    database.select().from(sessionChronicles).where(eq(sessionChronicles.sessionId, sessionId));

  const until = async (check: () => Promise<boolean> | boolean): Promise<void> => {
    for (let tries = 0; tries < 200; tries += 1) {
      if (await check()) return;
      await Bun.sleep(10);
    }
    throw new Error('it never came');
  };
  const settled = (sessionId: string): Promise<void> =>
    until(async () => {
      const rows = await rowsOf(sessionId);
      return rows.length > 0 && rows.every((row) => row.status !== 'generating');
    });
  /** Long enough for a chronicle that must not start. */
  const quiet = (): Promise<void> => Bun.sleep(150);

  const router = (userId: string): ReturnType<typeof chroniclesRouter.createCaller> =>
    chroniclesRouter.createCaller({ user: { userId, plan: 'pro' }, db: database } as never);

  const post = (path: string, userId: string): Promise<Response> =>
    (app as unknown as { handle: (request: Request) => Promise<Response> }).handle(
      new Request(`http://localhost/v1/sessions/${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${userId}`, 'content-type': 'application/json' },
        body: '{}',
      }),
    );
  const pressEndSession = (sessionId: string, userId: string): Promise<Response> =>
    post(`${sessionId}/complete`, userId);

  test('a Legend gets it at the ending, with the last page and how it ended', async () => {
    const { sessionId } = await oneShot(LEGEND);
    await endStory(sessionId, LEGEND);
    await settled(sessionId);

    const rows = await rowsOf(sessionId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: 'ready',
      chapterTitle: 'The Last Bell',
      userId: LEGEND,
      shareEnabled: false,
    });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('DM: The rope parts. The last bell never rings.');
    expect(prompts[0]).toContain(`- Ending: ${SUMMARY}`);
    // The same count as "End session": one background unit.
    const { sql } = await import('../../../lib/db.js');
    const [used] = await sql`
      SELECT COALESCE(SUM(units), 0) AS units FROM ai_usage
      WHERE user_id = ${LEGEND} AND type = 'llm_system'`;
    expect(Number(used.units)).toBe(1);
  });

  test('a free player gets none by itself, and can still ask for the short one', async () => {
    const { sessionId } = await oneShot(FREE);
    await endStory(sessionId, FREE);
    await quiet();
    expect(await rowsOf(sessionId)).toHaveLength(0);
    expect(prompts).toHaveLength(0);

    await router(FREE).generate({ sessionId });
    await settled(sessionId);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('~100 words');
  });

  test('a repeated ending turn, a second tab and End session on the last page write no second one', async () => {
    const { sessionId } = await oneShot(LEGEND);
    let open = (): void => {};
    modelGate = new Promise((resolve) => {
      open = resolve;
    });
    await endStory(sessionId, LEGEND);
    await endStory(sessionId, LEGEND);
    await until(() => prompts.length === 1);
    // While it is written: the button in another tab, and "End session".
    const pressed = await router(LEGEND).generate({ sessionId });
    expect(pressed).toMatchObject({ generating: true });
    expect((await pressEndSession(sessionId, LEGEND)).status).toBe(200);
    open();
    await settled(sessionId);
    // And after it: once more each. (The row that "End session" makes is refused a moment later.)
    await quiet();
    await settled(sessionId);
    expect(await router(LEGEND).generate({ sessionId })).toMatchObject({ alreadyExists: true });
    expect((await pressEndSession(sessionId, LEGEND)).status).toBe(200);
    await endStory(sessionId, LEGEND);
    await quiet();
    await settled(sessionId);

    expect(prompts).toHaveLength(1);
    const shown = await router(LEGEND).getBySessionId({ sessionId });
    expect(shown).toMatchObject({ status: 'ready', chapterTitle: 'The Last Bell' });
  });

  test('two tabs that press "Write the chronicle" at once write one', async () => {
    const { sessionId } = await oneShot(LEGEND);
    await Promise.all([1, 2, 3].map(() => router(LEGEND).generate({ sessionId })));
    await settled(sessionId);
    expect(await rowsOf(sessionId)).toHaveLength(1);
    expect(prompts).toHaveLength(1);
  });

  // #2393: the end screen has the button "Write the full chronicle" under a short one.
  test('the short one of a player who was on Free becomes the full one with one paid call', async () => {
    const { sessionId } = await oneShot(LEGEND);
    await endStory(sessionId, LEGEND);
    await settled(sessionId);
    // The row as the short one leaves it: text, and no title.
    await database
      .update(sessionChronicles)
      .set({ chapterTitle: null, chronicleText: 'The bell was quiet.' })
      .where(eq(sessionChronicles.sessionId, sessionId));
    prompts.length = 0;

    await Promise.all([1, 2, 3].map(() => router(LEGEND).generate({ sessionId })));
    await settled(sessionId);
    expect(await router(LEGEND).generate({ sessionId })).toMatchObject({ alreadyExists: true });
    await quiet();
    expect(prompts).toHaveLength(1);
    expect(await router(LEGEND).getBySessionId({ sessionId })).toMatchObject({
      status: 'ready',
      chapterTitle: 'The Last Bell',
      chronicleText: 'The hero stopped the bell.',
    });
  });

  test('a failed one says so, is not tried again by itself, and works on the next press', async () => {
    const { sessionId } = await oneShot(LEGEND);
    modelFails = true;
    await endStory(sessionId, LEGEND);
    await settled(sessionId);
    expect(await router(LEGEND).getBySessionId({ sessionId })).toMatchObject({ status: 'failed' });

    modelFails = false;
    await endStory(sessionId, LEGEND);
    await quiet();
    expect(prompts).toHaveLength(1);

    await Promise.all([1, 2].map(() => router(LEGEND).generate({ sessionId })));
    await settled(sessionId);
    expect(prompts).toHaveLength(2);
    const rows = await rowsOf(sessionId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'ready', errorMessage: null });
  });

  test('one that was in work when the server stopped can be tried again', async () => {
    const { sessionId } = await oneShot(LEGEND);
    await database.insert(sessionChronicles).values({
      sessionId,
      userId: LEGEND,
      status: 'generating',
      updatedAt: new Date(Date.now() - 11 * 60_000),
    });
    expect(await router(LEGEND).getBySessionId({ sessionId })).toMatchObject({ status: 'failed' });
    await router(LEGEND).generate({ sessionId });
    await until(async () => (await rowsOf(sessionId))[0]?.status === 'ready');
    expect(await rowsOf(sessionId)).toHaveLength(1);
  });

  test('a hero who dies in a fight gets it once, and it knows that he died', async () => {
    const { sessionId, characterId } = await oneShot(LEGEND, 'full');
    const [encounter] = await database
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 2, currentTurnOrder: 0 })
      .returning({ id: combatEncounters.id });
    await database
      .update(characterStats)
      .set({ vitalState: 'dead', currentHitPoints: 0, diedAt: new Date() })
      .where(eq(characterStats.characterId, characterId));
    await concludeEncounter(encounter.id, sessionId, LEGEND, 'party_defeated');
    await concludeEncounter(encounter.id, sessionId, LEGEND, 'party_defeated');
    await settled(sessionId);
    expect(await rowsOf(sessionId)).toHaveLength(1);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('- Ending: Ilse died. The story ends here.');
  });

  test('a hero who dies of his wounds outside a fight gets it too', async () => {
    const { sessionId, characterId } = await oneShot(LEGEND, 'full');
    let dead = false;
    for (let tries = 0; tries < 200 && !dead; tries += 1) {
      await database
        .update(characterStats)
        .set({
          vitalState: 'dying',
          currentHitPoints: 0,
          deathSavesFailures: 2,
          deathSavesSuccesses: 0,
        })
        .where(eq(characterStats.characterId, characterId));
      const rolled = await post(`${sessionId}/death-save`, LEGEND);
      dead = ((await rolled.json()) as { terminal: boolean }).terminal;
    }
    expect(dead).toBe(true);
    await settled(sessionId);
    expect(await rowsOf(sessionId)).toHaveLength(1);
    expect(prompts).toHaveLength(1);
  });

  /** "End session", its chronicle, and "Resume session". */
  const endByHandAndResume = async (sessionId: string): Promise<void> => {
    expect((await pressEndSession(sessionId, LEGEND)).status).toBe(200);
    await settled(sessionId);
    expect((await post(`${sessionId}/resume`, LEGEND)).status).toBe(200);
    prompts.length = 0;
  };
  const titles = ['The Road So Far', 'The Last Bell'];

  test('a story that was ended by hand, resumed and finished gets the chronicle of its ending', async () => {
    const { sessionId } = await oneShot(LEGEND);
    modelTitle = titles[0];
    await endByHandAndResume(sessionId);
    modelTitle = titles[1];

    // While it is written, after it, and after "End session" again: one more call, not two.
    await endStory(sessionId, LEGEND);
    await endStory(sessionId, LEGEND);
    await router(LEGEND).generate({ sessionId });
    await until(async () => (await rowsOf(sessionId)).length === 2);
    await settled(sessionId);
    expect((await pressEndSession(sessionId, LEGEND)).status).toBe(200);
    await quiet();
    await settled(sessionId);
    expect(await router(LEGEND).generate({ sessionId })).toMatchObject({ alreadyExists: true });

    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(`- Ending: ${SUMMARY}`);
    expect(await router(LEGEND).getBySessionId({ sessionId })).toMatchObject({
      chapterTitle: titles[1],
      olderThanEnd: null,
    });
  });

  test('when the chronicle of the ending fails, the old chapter does not take its place', async () => {
    const { sessionId } = await oneShot(LEGEND);
    modelTitle = titles[0];
    await endByHandAndResume(sessionId);
    modelFails = true;
    await endStory(sessionId, LEGEND);
    await until(async () => (await rowsOf(sessionId)).some((row) => row.status === 'failed'));
    expect(await router(LEGEND).getBySessionId({ sessionId })).toMatchObject({
      chapterTitle: titles[0],
      olderThanEnd: 'failed',
    });

    // "Try again", from two tabs; "End session" is a later try as well, but not a second one.
    modelFails = false;
    modelTitle = titles[1];
    await Promise.all([1, 2].map(() => router(LEGEND).generate({ sessionId })));
    await settled(sessionId);
    expect((await pressEndSession(sessionId, LEGEND)).status).toBe(200);
    await quiet();
    expect(prompts).toHaveLength(2);
    expect(await router(LEGEND).getBySessionId({ sessionId })).toMatchObject({
      status: 'ready',
      chapterTitle: titles[1],
      olderThanEnd: null,
    });
  });

  test('a death after "End session" and "Resume" gets its own chronicle, once', async () => {
    const { sessionId, characterId } = await oneShot(LEGEND, 'full');
    await endByHandAndResume(sessionId);
    const [encounter] = await database
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 2, currentTurnOrder: 0 })
      .returning({ id: combatEncounters.id });
    await database
      .update(characterStats)
      .set({ vitalState: 'dead', currentHitPoints: 0, diedAt: new Date() })
      .where(eq(characterStats.characterId, characterId));
    await concludeEncounter(encounter.id, sessionId, LEGEND, 'party_defeated');
    await until(async () => (await rowsOf(sessionId)).length === 2);
    await settled(sessionId);
    expect((await pressEndSession(sessionId, LEGEND)).status).toBe(200);
    await quiet();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('- Ending: Ilse died. The story ends here.');
  });

  test('the row of the end counts as its own, also when its time is before the end', async () => {
    const { sessionId, characterId } = await oneShot(LEGEND, 'full');
    const diedAt = new Date();
    await database
      .update(characterStats)
      .set({ vitalState: 'dead', currentHitPoints: 0, diedAt })
      .where(eq(characterStats.characterId, characterId));
    await router(LEGEND).generate({ sessionId });
    await settled(sessionId);
    // The two times come from two clocks: the end is 1 ms later than its own chronicle.
    await database
      .update(sessionChronicles)
      .set({ createdAt: new Date(diedAt.getTime() - 1) })
      .where(eq(sessionChronicles.sessionId, sessionId));

    expect(await router(LEGEND).getBySessionId({ sessionId })).toMatchObject({
      status: 'ready',
      olderThanEnd: null,
    });
    expect(await router(LEGEND).generate({ sessionId })).toMatchObject({ alreadyExists: true });
    expect((await pressEndSession(sessionId, LEGEND)).status).toBe(200);
    await quiet();
    expect(prompts).toHaveLength(1);
    expect((await rowsOf(sessionId)).filter((row) => row.status === 'ready')).toHaveLength(1);
  });

  test('an older session, in which he lived, does not say that he died', async () => {
    const { sessionId, characterId } = await oneShot(LEGEND, 'full');
    const [{ campaignId }] = await database
      .select({ campaignId: gameSessions.campaignId })
      .from(gameSessions)
      .where(eq(gameSessions.id, sessionId));
    await SessionService.completeSession(sessionId, LEGEND);
    const [later] = await database
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 2, status: 'active', turnCount: 1 })
      .returning({ id: gameSessions.id });
    await database.insert(dialogueHistory).values({
      sessionId: later.id,
      speakerType: 'player',
      message: 'I step onto the bridge.',
      sequenceNumber: 1,
    });
    await database
      .update(characterStats)
      .set({ vitalState: 'dead', currentHitPoints: 0, diedAt: new Date(Date.now() + 1000) })
      .where(eq(characterStats.characterId, characterId));

    await router(LEGEND).generate({ sessionId });
    await settled(sessionId);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).not.toContain('died');
    // The end time moves with each "End session"; the answer does not.
    expect((await pressEndSession(sessionId, LEGEND)).status).toBe(200);
    await until(() => prompts.length === 2);
    await settled(sessionId);
    expect(prompts[1]).not.toContain('died');

    await router(LEGEND).generate({ sessionId: later.id });
    await settled(later.id);
    expect(prompts[2]).toContain('- Ending: Ilse died. The story ends here.');
  });

  test('a finished one-shot keeps its ending when the hero dies in a later adventure', async () => {
    const { sessionId, characterId } = await oneShot(LEGEND);
    await endStory(sessionId, LEGEND);
    await settled(sessionId);
    await database
      .update(characterStats)
      .set({ vitalState: 'dead', currentHitPoints: 0, diedAt: new Date() })
      .where(eq(characterStats.characterId, characterId));
    expect(await router(LEGEND).generate({ sessionId })).toMatchObject({ alreadyExists: true });
    expect((await pressEndSession(sessionId, LEGEND)).status).toBe(200);
    await quiet();
    expect(prompts).toHaveLength(1);
  });

  test('a session that can go on is written again at each End session, as before', async () => {
    const { sessionId } = await oneShot(LEGEND, 'full');
    expect((await pressEndSession(sessionId, LEGEND)).status).toBe(200);
    await settled(sessionId);
    await database
      .update(gameSessions)
      .set({ status: 'active', endTime: null })
      .where(eq(gameSessions.id, sessionId));
    expect((await pressEndSession(sessionId, LEGEND)).status).toBe(200);
    await until(() => prompts.length === 2);
    await settled(sessionId);
    expect(prompts[1]).not.toContain('- Ending:');
  });
});
