/**
 * #2100 (c), against a real database: a place the DM sends on a reply that asks for a roll is
 * kept, and the reply that answers that roll moves the hero there under the same reach rules.
 * Real routes (`createRequestPipelineApp().use(...)`): the generate route, the session-messages
 * route the client saves its rows through, and the story-map route. The real Curse of the Jersey
 * Devil map built by the real ingest. The roll reply is the run 11 shape (shared fixture
 * `dm-roll-reply-saves.ts`: its `roll_requests` and the DM row the client saves), the check the
 * player posts is the #1477 save body shape (`ability-check-saves.ts`), and the DM is stubbed at
 * `LLMProviderService.generate`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, expect, it, mock, spyOn } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';

import {
  campaigns,
  characters,
  dialogueHistory,
  gameSessions,
  starterCampaigns,
  storyMapEdges,
  storyMapPlaces,
} from '../../../../../db/schema/index';
import { storyMapPath } from '../../../../../shared/story-map-path';
import { ABILITY_CHECK_SAVE_BODY } from '../../../../../shared/test-fixtures/ability-check-saves';
import { buildOpeningSceneGenerateBody } from '../../../../../shared/test-fixtures/dm-opening-scene';
import { RUN_11_INSIGHT } from '../../../../../shared/test-fixtures/dm-roll-reply-saves';
import {
  STORY_SAVE_ROLL,
  storySaveAnswerBody,
} from '../../../../../shared/test-fixtures/story-rolls';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.ts';

const stub = (): Record<string, unknown> => ({
  info: mock(() => {}),
  warn: mock(() => {}),
  error: mock(() => {}),
  debug: mock(() => {}),
  child: () => stub(),
});

let authUserId = '';
/** The route logger's `info`, read for the reason a kept place was dropped. */
const routeInfo = mock((..._args: unknown[]) => {});

mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId: authUserId, email: 'user@example.test', plan: 'free' },
    error: null,
  }),
}));
mock.module('../../../lib/logger.js', () => ({
  logger: { ...stub(), info: routeInfo },
  combatLogger: stub(),
  spellLogger: stub(),
  progressionLogger: stub(),
  errorLogSerializers: {},
  default: stub(),
}));

// Eight games of four or five generate calls each, in one process, from one test IP: the
// per-minute route limit (free: 20 per IP) would refuse the later ones (429).
process.env.RATE_LIMIT_LLM_IP_FREE = '10000';
process.env.RATE_LIMIT_LLM_USER_FREE = '10000';

if (hasRealDb && !process.env.DATABASE_URL && process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
}
if (hasRealDb) {
  process.env.CORS_ORIGIN ??= 'http://localhost:5173';
  process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
  process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';
  process.env.PORT ??= '8888';
}

/** The run 11 check (Insight, DC 15) as the player's roll line: a total of 17 or of 9. */
const SUCCESS_LINE = 'Insight check: 17 (nat 11+6) success';
const FAIL_LINE = 'Insight check: 9 (nat 3+6) fail';

describeWithDb('#2100 a place sent with a roll moves the hero when the roll resolves', () => {
  let llmApp: { handle: (request: Request) => Promise<Response> };
  let mapApp: { handle: (request: Request) => Promise<Response> };
  let messagesApp: { handle: (request: Request) => Promise<Response> };
  let provider: { generate: (...args: never[]) => unknown };
  let persistence: { scheduleDmReplyWatchdog: (...args: never[]) => unknown };
  let sessions: {
    updateSession: (id: string, user: string, updates: { sessionState: unknown }) => unknown;
  };
  const starterId = testId('starter-2100c');
  // One player per game: each game makes several generate calls, and one player's free daily
  // quota would refuse the later ones (402).
  let owner = '';
  let campaignId = '';
  const campaignIds: string[] = [];
  const heroIds: string[] = [];

  beforeAll(async () => {
    const modules = await importWithRealDb(async () => ({
      ...(await import('../../../http-pipeline.ts')),
      ...(await import('../story-map.ts')),
      ...(await import('../session-messages.ts')),
      ...(await import('../llm.ts')),
      provider: (await import('../../../services/llm-provider-service.ts')).LLMProviderService,
      persistence: await import('../../../services/dm/dm-reply-persistence.js'),
      sessions: (await import('../../../services/session-service.ts')).SessionService,
      ingest: await import('../../../../../tools/lore-keeper-ingest/src/chunker.js'),
      builder: await import('../../../../../tools/lore-keeper-ingest/src/story-map.js'),
    }));
    llmApp = modules.createRequestPipelineApp().use(modules.llmRoutes);
    mapApp = modules.createRequestPipelineApp().use(modules.storyMapRoutes);
    messagesApp = modules.createRequestPipelineApp().use(modules.sessionMessageRoutes);
    provider = modules.provider as never;
    persistence = modules.persistence as never;
    sessions = modules.sessions as never;

    const bible = readFileSync(
      join(
        import.meta.dir,
        '../../../../../tools/lore-keeper-ingest/src/__fixtures__/curse-of-the-jersey-devil-locations-routes.md',
      ),
      'utf-8',
    );
    const { chunks, routes } = modules.ingest.chunkCampaignFiles(starterId, {
      campaignBible: bible,
    });
    const map = modules.builder.buildStoryMap(starterId, chunks, routes, null);
    expect(map.places).toHaveLength(25);

    const db = realDb();
    await db.insert(starterCampaigns).values({
      id: starterId,
      slug: starterId,
      title: 'Curse of the Jersey Devil',
      genre: ['horror'],
      tone: ['grim'],
      difficulty: 'medium',
      premise: 'A fixture.',
    });
    await db
      .insert(storyMapPlaces)
      .values(map.places.map((place) => ({ ...place, campaignId: starterId })));
    await db
      .insert(storyMapEdges)
      .values(map.edges.map((edge) => ({ ...edge, campaignId: starterId })));
  });

  afterAll(async () => {
    const db = realDb();
    if (campaignIds.length) await db.delete(campaigns).where(inArray(campaigns.id, campaignIds));
    if (heroIds.length) await db.delete(characters).where(inArray(characters.id, heroIds));
    await db.delete(storyMapEdges).where(eq(storyMapEdges.campaignId, starterId));
    await db.delete(storyMapPlaces).where(eq(storyMapPlaces.campaignId, starterId));
    await db.delete(starterCampaigns).where(eq(starterCampaigns.id, starterId));
    await closeRealDb();
  });

  /** A new game: a new player, campaign and hero, and its first session of the campaign. */
  const newGame = async (): Promise<{ heroId: string; sessionId: string }> => {
    routeInfo.mockClear();
    const db = realDb();
    owner = testId('user-2100c');
    const [campaign] = await db
      .insert(campaigns)
      .values({ userId: owner, name: 'Jersey Devil playthrough' })
      .returning({ id: campaigns.id });
    campaignId = campaign.id;
    campaignIds.push(campaignId);
    const [hero] = await db
      .insert(characters)
      .values({ userId: owner, campaignId, name: 'Premade hero' })
      .returning({ id: characters.id });
    heroIds.push(hero.id);
    const [session] = await db
      .insert(gameSessions)
      .values({
        campaignId,
        characterId: hero.id,
        starterCampaignId: starterId,
        sessionNumber: 1,
        status: 'active',
      })
      .returning({ id: gameSessions.id });
    return { heroId: hero.id, sessionId: session.id };
  };

  /** One generate call through the real route; the stubbed DM answers with `reply`. */
  const generate = async (
    body: Record<string, unknown>,
    reply: { text: string; place?: string; rollRequests?: unknown[] },
  ): Promise<{ envelope: Record<string, unknown>; dmReplyMessageId?: string }> => {
    authUserId = owner;
    const model = spyOn(provider, 'generate').mockImplementation((async () => ({
      text: JSON.stringify({
        text: reply.text,
        combat_transition: 'none',
        scene_spec: null,
        map_actions: [],
        handout_actions: [],
        combatants: [],
        combat_actions: [],
        narration_segments: [],
        options: [],
        roll_requests: reply.rollRequests ?? [],
        ...(reply.place === undefined ? {} : { place: reply.place }),
      }),
      provider: 'openrouter',
      model: 't/m',
      usage: { inputTokens: 100, outputTokens: 40 },
    })) as never);
    const watchdog = spyOn(persistence, 'scheduleDmReplyWatchdog').mockResolvedValue(
      undefined as never,
    );
    try {
      const response = await llmApp.handle(
        new Request('http://localhost/v1/llm/generate', {
          method: 'POST',
          headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
      const parsed = (await response.json()) as {
        text?: string;
        error?: unknown;
        dmReplyMessageId?: string;
      };
      expect(response.status).toBe(200);
      expect(parsed.error ?? null).toBeNull();
      return {
        envelope: JSON.parse(parsed.text ?? '{}') as Record<string, unknown>,
        dmReplyMessageId: parsed.dmReplyMessageId,
      };
    } finally {
      model.mockRestore();
      watchdog.mockRestore();
    }
  };

  /** A row saved through the real `POST /v1/sessions/:id/messages`, as the client saves it. */
  const saveRow = async (sessionId: string, body: Record<string, unknown>): Promise<void> => {
    authUserId = owner;
    const response = await messagesApp.handle(
      new Request(`http://localhost/v1/sessions/${sessionId}/messages`, {
        method: 'POST',
        headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    expect(response.status).toBeLessThan(300);
  };

  const opening = async (sessionId: string): Promise<void> => {
    await generate(
      buildOpeningSceneGenerateBody(sessionId, {
        prompt: 'Begin the adventure. Generate the opening scene for this campaign.',
        metrics: { total: 120 },
      }),
      { text: 'Rain beads on the shutters of the Old Leeds Manor.', place: 'the-old-leeds-manor' },
    );
  };

  /**
   * The run 11 roll reply: the player's line is saved first, the DM answers with the run 11
   * `roll_requests` and `place`, then the client saves the DM row (the fixture's wire body under
   * the id the route returned). Returns that row's `rollRequestId` for roll 0.
   */
  const rollReply = async (
    sessionId: string,
    place: string,
    rollRequests: unknown[] = RUN_11_INSIGHT.rollRequests,
  ): Promise<{ envelope: Record<string, unknown>; rollRequestId: string }> => {
    await realDb()
      .insert(dialogueHistory)
      .values({ sessionId, speakerType: 'player', message: RUN_11_INSIGHT.playerInput });
    const messageId = crypto.randomUUID();
    const { envelope, dmReplyMessageId } = await generate(
      {
        prompt: 'The hero studies Remy.',
        sessionId,
        player_input: RUN_11_INSIGHT.playerInput,
        temperature: 0.9,
        maxTokens: 8192,
        requestType: 'user',
        dmReply: { messageId, inCombat: false },
      },
      { text: RUN_11_INSIGHT.reply.text, place, rollRequests },
    );
    const rowId = dmReplyMessageId ?? messageId;
    const wire = RUN_11_INSIGHT.wireBody as { context: { rollRequests: unknown[] } };
    await saveRow(sessionId, {
      ...RUN_11_INSIGHT.wireBody,
      id: rowId,
      timestamp: new Date().toISOString(),
      context: {
        ...wire.context,
        rollRequests: rollRequests.map((request, index) => ({
          ...(request as Record<string, unknown>),
          rollRequestId: `${rowId}:roll:${index}`,
        })),
      },
    });
    return { envelope, rollRequestId: `${rowId}:roll:0` };
  };

  /** The player's roll line (the #1477 save body), then the reply that answers the roll. */
  const resolve = async (
    sessionId: string,
    rollRequestId: string,
    line: string,
    reply: { text: string; place?: string; rollRequests?: unknown[] },
    options: { rollBody?: Record<string, unknown>; inCombat?: boolean } = {},
  ): Promise<Record<string, unknown>> => {
    await saveRow(
      sessionId,
      options.rollBody ?? {
        ...ABILITY_CHECK_SAVE_BODY,
        id: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        message: line,
        context: { ...ABILITY_CHECK_SAVE_BODY.context, rollRequestId },
      },
    );
    const { envelope } = await generate(
      {
        prompt: `Remy waits.\n\n<player_input>${line}</player_input>`,
        sessionId,
        player_input: line,
        temperature: 0.9,
        maxTokens: 8192,
        requestType: 'user',
        dmReply: {
          messageId: crypto.randomUUID(),
          inCombat: options.inCombat === true,
          rollRequestId,
        },
      },
      reply,
    );
    return envelope;
  };

  const currentPlace = async (heroId: string): Promise<string | null> => {
    authUserId = owner;
    const response = await mapApp.handle(
      new Request(`http://localhost${storyMapPath(campaignId, heroId)}`),
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as { currentPlaceKey: string | null }).currentPlaceKey;
  };

  /** The place still kept for this session, or undefined. */
  const keptPlace = async (sessionId: string): Promise<unknown> => {
    const [row] = await realDb()
      .select({ state: gameSessions.sessionState })
      .from(gameSessions)
      .where(eq(gameSessions.id, sessionId));
    return (row?.state as Record<string, unknown> | null)?.storyMapRollPlace;
  };

  /** The reasons logged for a kept place that was dropped, in this game. */
  const keptDropReasons = (): unknown[] =>
    routeInfo.mock.calls
      .map(([line]) => line as { msg?: string; kept?: boolean; reason?: unknown })
      .filter((line) => line.msg === 'DM_STORY_MAP_PLACE_DROPPED' && line.kept === true)
      .map((line) => line.reason);

  it('a place sent with a roll waits, and a passed roll moves the hero there', async () => {
    const { heroId, sessionId } = await newGame();
    await opening(sessionId);
    const asked = await rollReply(sessionId, 'the-sawyer-inn');
    expect(asked.envelope.place ?? null).toBeNull();
    expect(await currentPlace(heroId)).toBe('the-old-leeds-manor');

    const answered = await resolve(sessionId, asked.rollRequestId, SUCCESS_LINE, {
      text: 'Remy looks away. You leave for the inn.',
    });
    expect(answered.place).toBe('the-sawyer-inn');
    expect(await currentPlace(heroId)).toBe('the-sawyer-inn');
  });

  it('a failed check does not move the hero', async () => {
    const { heroId, sessionId } = await newGame();
    await opening(sessionId);
    const asked = await rollReply(sessionId, 'the-sawyer-inn');
    const answered = await resolve(sessionId, asked.rollRequestId, FAIL_LINE, {
      text: 'Remy gives nothing away.',
    });
    expect(answered.place ?? null).toBeNull();
    expect(await currentPlace(heroId)).toBe('the-old-leeds-manor');
    expect(keptDropReasons()).toEqual(['roll_failed']);
    expect(await keptPlace(sessionId)).toBeUndefined();
  });

  it('a roll with no server verdict (a save) does not move the hero, and the place is dropped', async () => {
    const { heroId, sessionId } = await newGame();
    await opening(sessionId);
    const asked = await rollReply(sessionId, 'the-sawyer-inn', STORY_SAVE_ROLL.rollRequests);
    const save = storySaveAnswerBody(crypto.randomUUID(), new Date().toISOString());
    const answered = await resolve(
      sessionId,
      asked.rollRequestId,
      save.message,
      { text: 'The charm slides off you. You leave for the inn.' },
      { rollBody: { ...save, context: { ...save.context, rollRequestId: asked.rollRequestId } } },
    );
    expect(answered.place ?? null).toBeNull();
    expect(await currentPlace(heroId)).toBe('the-old-leeds-manor');
    expect(keptDropReasons()).toEqual(['roll_outcome_unknown']);
    expect(await keptPlace(sessionId)).toBeUndefined();
  });

  it('a fight on the result turn drops the kept place', async () => {
    const { heroId, sessionId } = await newGame();
    await opening(sessionId);
    const asked = await rollReply(sessionId, 'the-sawyer-inn');
    const answered = await resolve(
      sessionId,
      asked.rollRequestId,
      SUCCESS_LINE,
      { text: 'Remy draws a knife.' },
      { inCombat: true },
    );
    expect(answered.place ?? null).toBeNull();
    expect(await currentPlace(heroId)).toBe('the-old-leeds-manor');
    expect(keptDropReasons()).toEqual(['combat_started']);
    expect(await keptPlace(sessionId)).toBeUndefined();
  });

  it("the resolution's own place wins, and the kept place is used once only", async () => {
    const { heroId, sessionId } = await newGame();
    await opening(sessionId);
    const asked = await rollReply(sessionId, 'the-sawyer-inn');
    const answered = await resolve(sessionId, asked.rollRequestId, SUCCESS_LINE, {
      text: 'You stay in the manor hall.',
      place: 'the-old-leeds-manor',
    });
    expect(answered.place).toBe('the-old-leeds-manor');
    expect(await currentPlace(heroId)).toBe('the-old-leeds-manor');
    expect(keptDropReasons()).toEqual(['result_sent_place']);
    // The answer took the kept place: nothing is left for a second answer to that roll.
    expect(await keptPlace(sessionId)).toBeUndefined();
  });

  it('a kept place out of reach is refused like any place', async () => {
    const { heroId, sessionId } = await newGame();
    await opening(sessionId);
    const asked = await rollReply(sessionId, 'the-furnace-ruins');
    const answered = await resolve(sessionId, asked.rollRequestId, SUCCESS_LINE, {
      text: 'Remy shrugs.',
    });
    expect(answered.place ?? null).toBeNull();
    expect(await currentPlace(heroId)).toBe('the-old-leeds-manor');
  });

  it('a client session_state write between the roll and its answer keeps the place', async () => {
    const { heroId, sessionId } = await newGame();
    await opening(sessionId);
    const asked = await rollReply(sessionId, 'the-sawyer-inn');
    await sessions.updateSession(sessionId, owner, { sessionState: { clientSnapshot: true } });
    const answered = await resolve(sessionId, asked.rollRequestId, SUCCESS_LINE, {
      text: 'You leave for the inn.',
    });
    expect(answered.place).toBe('the-sawyer-inn');
    expect(await currentPlace(heroId)).toBe('the-sawyer-inn');
  });

  it('a resolution that asks for another roll carries the place to that roll', async () => {
    const { heroId, sessionId } = await newGame();
    await opening(sessionId);
    const first = await rollReply(sessionId, 'the-sawyer-inn');
    // The answer asks for a second check and sends no place: the client saves its DM row too.
    await saveRow(sessionId, {
      ...ABILITY_CHECK_SAVE_BODY,
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      message: SUCCESS_LINE,
      context: { ...ABILITY_CHECK_SAVE_BODY.context, rollRequestId: first.rollRequestId },
    });
    const secondId = crypto.randomUUID();
    const { envelope, dmReplyMessageId } = await generate(
      {
        prompt: `Remy waits.\n\n<player_input>${SUCCESS_LINE}</player_input>`,
        sessionId,
        player_input: SUCCESS_LINE,
        temperature: 0.9,
        maxTokens: 8192,
        requestType: 'user',
        dmReply: { messageId: secondId, inCombat: false, rollRequestId: first.rollRequestId },
      },
      { text: 'Read him once more.', rollRequests: RUN_11_INSIGHT.rollRequests },
    );
    expect(envelope.place ?? null).toBeNull();
    expect(await currentPlace(heroId)).toBe('the-old-leeds-manor');
    const rowId = dmReplyMessageId ?? secondId;
    await saveRow(sessionId, {
      ...RUN_11_INSIGHT.wireBody,
      id: rowId,
      timestamp: new Date().toISOString(),
      context: {
        ...(RUN_11_INSIGHT.wireBody as { context: Record<string, unknown> }).context,
        rollRequests: RUN_11_INSIGHT.rollRequests.map((request, index) => ({
          ...request,
          rollRequestId: `${rowId}:roll:${index}`,
        })),
      },
    });
    const answered = await resolve(sessionId, `${rowId}:roll:0`, SUCCESS_LINE, {
      text: 'You leave for the inn.',
    });
    expect(answered.place).toBe('the-sawyer-inn');
    expect(await currentPlace(heroId)).toBe('the-sawyer-inn');
  });
});
