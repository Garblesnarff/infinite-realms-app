/**
 * #2336: "End session" and then "Start new session" goes on with the same story. The real session,
 * message, combat and fact routes on a real database; only the sign-in is stubbed.
 */
import { afterAll, beforeAll, expect, it, mock, spyOn } from 'bun:test';
import { and, eq, isNull, like } from 'drizzle-orm';
import { Elysia } from 'elysia';

import {
  campaigns,
  characters,
  characterStats,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  dialogueHistory,
  gameSessions,
  narrativeFacts,
  sessionChronicles,
  sessionTrackers,
} from '../../../../../db/schema/index';
import { previouslyOnWireBody } from '../../../../../shared/test-fixtures/continuation-session-init-save';
import {
  LAST_SCENE,
  RECAP,
  STORY_BEFORE_NO_RECAP,
  STORY_BEFORE_WITH_RECAP,
  TOLD,
} from '../../../../../shared/test-fixtures/next-session-2336';
import {
  closeRealDb,
  describeWithDb,
  grantLegendPlan,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

import type * as NextSession from '../../../services/session/next-session.js';

process.env.CORS_ORIGIN ??= 'http://localhost:5173';
process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';
process.env.PORT ??= '8888';

mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => ({
    user: {
      userId: request.headers.get('authorization')?.replace('Bearer ', ''),
      email: 'test@example.test',
      plan: 'free',
    },
    error: null,
  }),
}));
mock.module('../../../middleware/rate-limit.js', () => ({
  planRateLimit: () => new Elysia({ name: 'test-plan-rate-limit' }),
}));

let nextSession: typeof NextSession;
const pipeline = await importWithRealDb(async () => {
  const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
  const { sessionsRoutes } = await import('../sessions.js');
  const { narrativeFactRoutes } = await import('../narrative-facts.js');
  const { sessionMessageRoutes } = await import('../session-messages.js');
  nextSession = await import('../../../services/session/next-session.js');
  return createRequestPipelineApp()
    .use(sessionsRoutes)
    .use(sessionMessageRoutes)
    .use(narrativeFactRoutes);
});

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describeWithDb('#2336 the next session goes on with the story', () => {
  const owner = testId('next-2336');
  const stranger = testId('next-2336-other');
  let db: ReturnType<typeof realDb>;

  const call = async (method: string, path: string, body?: unknown, userId = owner) => {
    const response = await pipeline.handle(
      new Request(`http://localhost/v1${path}`, {
        method,
        headers: { authorization: `Bearer ${userId}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    return { status: response.status, json: (await response.json()) as Json };
  };

  const newCampaign = async (campaignLength = 'campaign'): Promise<string> =>
    (
      await db
        .insert(campaigns)
        .values({ userId: owner, name: testId('camp'), campaignLength })
        .returning({ id: campaigns.id })
    )[0].id;
  const newHero = async (campaignId: string): Promise<string> => {
    const [{ id }] = await db
      .insert(characters)
      .values({ userId: owner, campaignId, name: testId('hero'), class: 'Fighter', level: 1 })
      .returning({ id: characters.id });
    await db
      .insert(characterStats)
      .values({ characterId: id, maxHitPoints: 12, currentHitPoints: 12 });
    return id;
  };
  /** The body of the client: number 1 for a start from the beginning, one more to continue. */
  const start = async (campaignId: string, heroId: string, number: number): Promise<Json> => {
    const { status, json } = await call('POST', '/sessions', {
      session_number: number,
      status: 'active',
      campaign_id: campaignId,
      character_id: heroId,
      turn_count: 0,
      current_scene_description:
        number === 1 ? 'The adventure begins...' : 'Continuing your adventure...',
      session_notes: number === 1 ? '' : `Continuing from Session ${number - 1}`,
      starter_campaign_id: null,
    });
    expect([200, 201]).toContain(status);
    return json;
  };
  const end = (id: string) => call('POST', `/sessions/${id}/complete`, {});
  const storyBefore = async (id: string) =>
    (await call('GET', `/sessions/${id}/story-before`)).json.story;
  const tell = (sessionId: string, lines: ReadonlyArray<{ speaker: string; text: string }>) =>
    db.insert(dialogueHistory).values(
      lines.map((line, place) => ({
        sessionId,
        speakerType: line.speaker,
        message: line.text,
        sequenceNumber: place + 1,
        createdAt: new Date(Date.now() + place),
      })),
    );
  const fact = (sessionId: string, subject: string, state: string) =>
    call('POST', '/narrative-facts', {
      session_id: sessionId,
      subject_type: 'npc',
      subject_name: subject,
      predicate: 'status',
      value: { state },
    });
  const facts = async (sessionId: string) =>
    (
      await db
        .select()
        .from(narrativeFacts)
        .where(and(eq(narrativeFacts.sessionId, sessionId), isNull(narrativeFacts.invalidatedAt)))
    )
      .map((row) => `${row.subjectName}: ${(row.value as { state: string }).state}`)
      .sort();
  const clocks = async (sessionId: string) =>
    (await db.select().from(sessionTrackers).where(eq(sessionTrackers.sessionId, sessionId))).map(
      ({ name, value, limit }) => ({ name, value, limit }),
    );
  const phaseOf = async (sessionId: string) =>
    (
      (await db.select().from(gameSessions).where(eq(gameSessions.id, sessionId)))[0]
        .sessionState as Json
    ).tracker;

  /** A session that was played: lines, a dead man, a clock at 5 of 6, a climax. */
  const played = async (campaignId: string, heroId: string, number = 1): Promise<string> => {
    const { id } = await start(campaignId, heroId, number);
    await tell(id, TOLD);
    await db.insert(narrativeFacts).values([
      {
        sessionId: id,
        campaignId,
        subjectType: 'npc',
        subjectName: 'captain hale',
        predicate: 'status',
        value: { state: 'alive' },
        source: 'engine',
        invalidatedAt: new Date(),
      },
      {
        sessionId: id,
        campaignId,
        subjectType: 'npc',
        subjectName: 'captain hale',
        predicate: 'status',
        value: { state: 'dead' },
        source: 'engine',
      },
    ]);
    await db
      .insert(sessionTrackers)
      .values({ sessionId: id, name: 'Midnight', value: 5, limit: 6 });
    await db
      .update(gameSessions)
      .set({
        currentSceneDescription: LAST_SCENE,
        sessionState: {
          tracker: {
            phase: 'climax',
            clock: 'Midnight',
            climaxTurns: 2,
            endingRequired: false,
            lastMessageId: 'old-message',
          },
        },
      })
      .where(eq(gameSessions.id, id));
    return id;
  };

  beforeAll(async () => {
    db = realDb();
    await grantLegendPlan(owner);
  });
  afterAll(async () => {
    await db.delete(campaigns).where(like(campaigns.userId, `${owner}%`));
    await db.delete(characters).where(eq(characters.userId, owner));
    await closeRealDb();
  });

  it('the next session has the dead, the clock, the climax, the scene and the last lines', async () => {
    const campaignId = await newCampaign();
    const heroId = await newHero(campaignId);
    const first = await played(campaignId, heroId);
    expect(await storyBefore(first)).toBeNull();
    await end(first);

    const next = await start(campaignId, heroId, 2);
    expect(next.id).not.toBe(first);
    expect(next.current_scene_description).toBe(LAST_SCENE);
    expect(await facts(next.id)).toEqual(['captain hale: dead']);
    expect(await clocks(next.id)).toEqual([{ name: 'Midnight', value: 5, limit: 6 }]);
    expect(await phaseOf(next.id)).toEqual({
      phase: 'climax',
      clock: 'Midnight',
      climaxTurns: 2,
      endingRequired: false,
      lastMessageId: null,
    });
    const scene = await call('GET', `/narrative-facts/scene-state?session_id=${next.id}`);
    expect(scene.json.scene_state).toContain('dead');
    expect(await storyBefore(next.id)).toEqual(STORY_BEFORE_NO_RECAP);
    // The old session keeps its own.
    expect(await facts(first)).toEqual(['captain hale: dead']);
    expect(
      (await call('GET', `/sessions/${next.id}/story-before`, undefined, stranger)).status,
    ).toBe(404);
  });

  it('with a recap the last 6 lines, else 12; engine lines and the old recap are never lines', async () => {
    const campaignId = await newCampaign();
    const heroId = await newHero(campaignId);
    const first = await played(campaignId, heroId);
    await db
      .insert(dialogueHistory)
      .values([
        { sessionId: first, speakerType: 'system', message: 'Mara hits.', sequenceNumber: 90 },
      ]);
    // The recap as the client saves it: its save queue is tested to send exactly this body.
    const recap = previouslyOnWireBody(crypto.randomUUID());
    expect((await call('POST', `/sessions/${first}/messages`, recap)).status).toBeLessThan(300);
    await end(first);
    const next = await start(campaignId, heroId, 2);
    expect(await storyBefore(next.id)).toEqual(STORY_BEFORE_NO_RECAP);
    const [chronicle] = await db
      .insert(sessionChronicles)
      .values({ sessionId: first, userId: owner, status: 'generating', previouslyOn: RECAP })
      .returning();
    expect(await storyBefore(next.id)).toEqual(STORY_BEFORE_NO_RECAP);
    await db
      .update(sessionChronicles)
      .set({ status: 'ready' })
      .where(eq(sessionChronicles.id, chronicle.id));
    expect(await storyBefore(next.id)).toEqual(STORY_BEFORE_WITH_RECAP);
  });

  it('a fight that was open at the end: its dead are dead in the next session', async () => {
    const campaignId = await newCampaign();
    const heroId = await newHero(campaignId);
    const first = await played(campaignId, heroId);
    const [encounter] = await db
      .insert(combatEncounters)
      .values({ sessionId: first, status: 'active' })
      .returning();
    const [bandit] = await db
      .insert(combatParticipants)
      .values({
        encounterId: encounter.id,
        name: 'Red Bandit',
        participantType: 'enemy',
        initiative: 5,
        turnOrder: 0,
      })
      .returning();
    await db
      .insert(combatParticipantStatus)
      .values({ participantId: bandit.id, maxHp: 7, currentHp: 0, isConscious: false });
    await end(first);
    const next = await start(campaignId, heroId, 2);
    expect(await facts(next.id)).toEqual(await facts(first));
    expect((await facts(next.id)).join()).toContain('red bandit: dead');
  });

  it('nothing comes along for a start over, another hero, another campaign or a finished one-shot', async () => {
    const campaignId = await newCampaign();
    const heroId = await newHero(campaignId);
    await end(await played(campaignId, heroId));

    const other = await start(campaignId, await newHero(campaignId), 2);
    const elsewhere = await start(await newCampaign(), heroId, 2);
    const again = await start(campaignId, heroId, 1);

    const oneShot = await newCampaign('one-shot');
    const finisher = await newHero(oneShot);
    const last = await played(oneShot, finisher);
    await db
      .update(gameSessions)
      .set({ status: 'completed', endTime: new Date(), summary: 'The mill is safe.' })
      .where(eq(gameSessions.id, last));
    const after = await start(oneShot, finisher, 2);

    for (const session of [other, elsewhere, again, after]) {
      expect([await facts(session.id), await clocks(session.id)]).toEqual([[], []]);
      expect(await phaseOf(session.id)).toBeUndefined();
      expect(await storyBefore(session.id)).toBeNull();
    }
    expect(again.current_scene_description).toBe('The adventure begins...');
  });

  it('after a start over, the next session goes on with the new story only', async () => {
    const campaignId = await newCampaign();
    const heroId = await newHero(campaignId);
    await end(await played(campaignId, heroId));
    const again = await start(campaignId, heroId, 1);
    // It ended before its opening came: the first story is over all the same.
    await end(again.id);
    const unopened = await start(campaignId, heroId, 2);
    expect([await facts(unopened.id), await storyBefore(unopened.id)]).toEqual([[], null]);
    await tell(unopened.id, TOLD.slice(0, 2));
    await fact(unopened.id, 'Mara', 'friend');
    await end(unopened.id);
    const next = await start(campaignId, heroId, 3);
    expect((await storyBefore(next.id)).lines).toEqual(TOLD.slice(0, 2));
    expect((await facts(next.id)).join()).not.toContain('hale');
  });

  it('three sessions: the third has all of the first two, and a session with no line is passed over', async () => {
    const campaignId = await newCampaign();
    const heroId = await newHero(campaignId);
    await end(await played(campaignId, heroId));
    const second = await start(campaignId, heroId, 2);
    await tell(second.id, TOLD.slice(0, 4));
    await db.insert(narrativeFacts).values({
      sessionId: second.id,
      campaignId,
      subjectType: 'npc',
      subjectName: 'mara',
      predicate: 'status',
      value: { state: 'missing' },
      source: 'dm_delta',
    });
    await end(second.id);
    const untold = await start(campaignId, heroId, 3);
    await end(untold.id);
    const next = await start(campaignId, heroId, 4);
    expect(await facts(next.id)).toEqual(['captain hale: dead', 'mara: missing']);
    expect((await storyBefore(next.id)).lines).toEqual(TOLD.slice(0, 4));
  });

  it('an old session that was resumed and ended last is the one that goes on', async () => {
    const campaignId = await newCampaign();
    const heroId = await newHero(campaignId);
    const first = await played(campaignId, heroId);
    await end(first);
    const second = await start(campaignId, heroId, 2);
    await tell(second.id, TOLD.slice(0, 2));
    await end(second.id);
    expect((await call('POST', `/sessions/${first}/resume`)).status).toBe(200);
    await end(first);
    const next = await start(campaignId, heroId, 3);
    expect(await storyBefore(next.id)).toEqual(STORY_BEFORE_NO_RECAP);
  });

  it.each(['a second start', 'the opening'])('a copy that failed is made by %s', async (next) => {
    const campaignId = await newCampaign();
    const heroId = await newHero(campaignId);
    await end(await played(campaignId, heroId));
    const broken = spyOn(nextSession, 'carryStoryForward').mockRejectedValueOnce(new Error('lost'));
    const { id } = await start(campaignId, heroId, 2);
    broken.mockRestore();
    expect(await facts(id)).toEqual([]);

    if (next === 'the opening') expect(await storyBefore(id)).toEqual(STORY_BEFORE_NO_RECAP);
    else expect((await start(campaignId, heroId, 2)).current_scene_description).toBe(LAST_SCENE);
    expect([await facts(id), await clocks(id)]).toEqual([
      ['captain hale: dead'],
      [{ name: 'Midnight', value: 5, limit: 6 }],
    ]);

    // A story that has begun gets no copy: what the player changed since stays.
    await tell(id, TOLD.slice(0, 2));
    await db.delete(narrativeFacts).where(eq(narrativeFacts.sessionId, id));
    await storyBefore(id);
    await start(campaignId, heroId, 2);
    expect(await facts(id)).toEqual([]);
  });

  it('two tabs and a repeated start: one session, one copy', async () => {
    const campaignId = await newCampaign();
    const heroId = await newHero(campaignId);
    await end(await played(campaignId, heroId));
    const starts = await Promise.all([2, 2, 2, 2].map((n) => start(campaignId, heroId, n)));
    const again = await start(campaignId, heroId, 2);
    expect(new Set([...starts, again].map((session) => session.id)).size).toBe(1);
    expect(await facts(again.id)).toEqual(['captain hale: dead']);
    expect(await clocks(again.id)).toHaveLength(1);
    const all = await db
      .select()
      .from(gameSessions)
      .where(and(eq(gameSessions.campaignId, campaignId), eq(gameSessions.characterId, heroId)));
    expect(all).toHaveLength(2);
  });
});
