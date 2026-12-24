/**
 * #2100 (a), count only, against a real database: a narrative story turn that was sent the
 * <story_map> block and gave no `place` writes one `DM_STORY_MAP_PLACE_MISSING` line, with
 * `namesOtherPlace` when the narration names a listed place other than the current one. Real route
 * (`createRequestPipelineApp().use(llmRoutes)`), the real Curse of the Jersey Devil map built by
 * the real ingest, the client's opening body (shared fixture) and a story-turn body with
 * `dmReply`, and the DM stubbed at `LLMProviderService.generate` with the envelope it returns.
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
import { buildOpeningSceneGenerateBody } from '../../../../../shared/test-fixtures/dm-opening-scene';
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
/** The route logger's `info`, read for the count line. */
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

if (hasRealDb && !process.env.DATABASE_URL && process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
}
if (hasRealDb) {
  process.env.CORS_ORIGIN ??= 'http://localhost:5173';
  process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
  process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';
  process.env.PORT ??= '8888';
}

describeWithDb('#2100 a story turn with no place is counted', () => {
  let llmApp: { handle: (request: Request) => Promise<Response> };
  let mapApp: { handle: (request: Request) => Promise<Response> };
  let provider: { generate: (...args: never[]) => unknown };
  let persistence: { scheduleDmReplyWatchdog: (...args: never[]) => unknown };
  const starterId = testId('starter-2100a');
  const owner = testId('user-2100a');
  let campaignId = '';
  const heroIds: string[] = [];
  const prompts: string[] = [];

  beforeAll(async () => {
    const modules = await importWithRealDb(async () => ({
      ...(await import('../../../http-pipeline.ts')),
      ...(await import('../story-map.ts')),
      ...(await import('../llm.ts')),
      provider: (await import('../../../services/llm-provider-service.ts')).LLMProviderService,
      persistence: await import('../../../services/dm/dm-reply-persistence.js'),
      ingest: await import('../../../../../tools/lore-keeper-ingest/src/chunker.js'),
      builder: await import('../../../../../tools/lore-keeper-ingest/src/story-map.js'),
    }));
    llmApp = modules.createRequestPipelineApp().use(modules.llmRoutes);
    mapApp = modules.createRequestPipelineApp().use(modules.storyMapRoutes);
    provider = modules.provider as never;
    persistence = modules.persistence as never;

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
    const [campaign] = await db
      .insert(campaigns)
      .values({ userId: owner, name: 'Jersey Devil playthrough' })
      .returning({ id: campaigns.id });
    campaignId = campaign.id;
  });

  afterAll(async () => {
    const db = realDb();
    if (campaignId) await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    if (heroIds.length) await db.delete(characters).where(inArray(characters.id, heroIds));
    await db.delete(storyMapEdges).where(eq(storyMapEdges.campaignId, starterId));
    await db.delete(storyMapPlaces).where(eq(storyMapPlaces.campaignId, starterId));
    await db.delete(starterCampaigns).where(eq(starterCampaigns.id, starterId));
    await closeRealDb();
  });

  /** A new game: a new hero and its first session of the campaign. */
  const newGame = async (): Promise<{ heroId: string; sessionId: string }> => {
    const db = realDb();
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

  /** One generate call through the real route; the stubbed DM answers `text` and `place`. */
  const generate = async (
    body: Record<string, unknown>,
    text: string,
    place: string | undefined,
  ): Promise<Record<string, unknown>> => {
    authUserId = owner;
    const model = spyOn(provider, 'generate').mockImplementation((async (request: {
      prompt: string;
    }) => {
      prompts.push(request.prompt);
      return {
        text: JSON.stringify({
          text,
          combat_transition: 'none',
          scene_spec: null,
          map_actions: [],
          handout_actions: [],
          combatants: [],
          combat_actions: [],
          narration_segments: [],
          options: [],
          roll_requests: [],
          ...(place === undefined ? {} : { place }),
        }),
        provider: 'openrouter',
        model: 't/m',
        usage: { inputTokens: 100, outputTokens: 40 },
      };
    }) as never);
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
      const parsed = (await response.json()) as { text?: string; error?: unknown };
      expect(response.status).toBe(200);
      expect(parsed.error ?? null).toBeNull();
      return JSON.parse(parsed.text ?? '{}') as Record<string, unknown>;
    } finally {
      model.mockRestore();
      watchdog.mockRestore();
    }
  };

  /** The opening, at the start place the prompt names (#2092). */
  const opening = (sessionId: string): Promise<Record<string, unknown>> =>
    generate(
      buildOpeningSceneGenerateBody(sessionId, {
        prompt: 'Begin the adventure. Generate the opening scene for this campaign.',
        metrics: { total: 120 },
      }),
      'Rain beads on the shutters of the Old Leeds Manor.',
      'the-old-leeds-manor',
    );

  /** A story turn: the player's line is saved first, as the client does, then the DM answers. */
  const storyTurn = async (
    sessionId: string,
    text: string,
    place: string | undefined,
  ): Promise<Record<string, unknown>> => {
    const playerInput = 'I walk down the lane to the inn.';
    await realDb()
      .insert(dialogueHistory)
      .values({ sessionId, speakerType: 'player', message: playerInput });
    return generate(
      {
        prompt: 'The hero walks on.',
        sessionId,
        player_input: playerInput,
        temperature: 0.9,
        maxTokens: 8192,
        requestType: 'user',
        dmReply: { messageId: crypto.randomUUID(), inCombat: false },
      },
      text,
      place,
    );
  };

  const currentPlace = async (heroId: string): Promise<string | null> => {
    authUserId = owner;
    const response = await mapApp.handle(
      new Request(`http://localhost${storyMapPath(campaignId, heroId)}`),
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as { currentPlaceKey: string | null }).currentPlaceKey;
  };

  /** The count lines the route wrote since the last call. */
  const missingLines = (): Array<Record<string, unknown>> => {
    const lines = routeInfo.mock.calls
      .map(([line]) => line as Record<string, unknown>)
      .filter((line) => line.msg === 'DM_STORY_MAP_PLACE_MISSING');
    routeInfo.mockClear();
    return lines;
  };

  it('no place, and the narration names a listed place: one line with namesOtherPlace', async () => {
    const { sessionId } = await newGame();
    await opening(sessionId);
    expect(missingLines()).toEqual([]);
    const reply = await storyTurn(
      sessionId,
      "You walk down the lane. The lamps of the Sawyer's Inn glow ahead.",
      undefined,
    );
    expect(reply.place ?? null).toBeNull();
    expect(missingLines()).toEqual([
      {
        msg: 'DM_STORY_MAP_PLACE_MISSING',
        sessionId,
        rollRequested: false,
        namesOtherPlace: true,
        namesUnlistedPlace: false,
      },
    ]);
  });

  it('no place, and the narration names only the current place: namesOtherPlace is false', async () => {
    const { heroId, sessionId } = await newGame();
    await opening(sessionId);
    missingLines();
    await storyTurn(sessionId, 'Rain drums on the roof of the Old Leeds Manor.', undefined);
    expect(missingLines()).toEqual([
      {
        msg: 'DM_STORY_MAP_PLACE_MISSING',
        sessionId,
        rollRequested: false,
        namesOtherPlace: false,
        namesUnlistedPlace: false,
      },
    ]);
    expect(await currentPlace(heroId)).toBe('the-old-leeds-manor');
  });

  it('part of a name is not a name: namesOtherPlace is false', async () => {
    const { sessionId } = await newGame();
    await opening(sessionId);
    missingLines();
    await storyTurn(sessionId, 'You think of an inn, and of a sawyer you once knew.', undefined);
    expect(missingLines()).toEqual([
      {
        msg: 'DM_STORY_MAP_PLACE_MISSING',
        sessionId,
        rollRequested: false,
        namesOtherPlace: false,
        namesUnlistedPlace: false,
      },
    ]);
  });

  it('a map place the block did not list: namesUnlistedPlace is true', async () => {
    const { sessionId } = await newGame();
    await opening(sessionId);
    // The block a story turn is sent, from the same hero at the same place.
    await storyTurn(sessionId, 'You wait.', undefined);
    missingLines();
    const block = prompts[prompts.length - 1];
    const unlisted = (
      await realDb()
        .select({ name: storyMapPlaces.name })
        .from(storyMapPlaces)
        .where(eq(storyMapPlaces.campaignId, starterId))
    ).find(({ name }) => !block.includes(`(${name})`));
    expect(unlisted).toBeDefined();
    await storyTurn(sessionId, `Far off stands ${unlisted?.name}.`, undefined);
    expect(missingLines()).toMatchObject([{ namesUnlistedPlace: true }]);
  });

  it('a count line that fails to write does not fail the turn', async () => {
    const { heroId, sessionId } = await newGame();
    await opening(sessionId);
    missingLines();
    let threw = 0;
    routeInfo.mockImplementation((line) => {
      if ((line as { msg?: string }).msg !== 'DM_STORY_MAP_PLACE_MISSING') return;
      threw += 1;
      throw new Error('log write failed');
    });
    try {
      const text = "The lamps of the Sawyer's Inn glow ahead.";
      const reply = await storyTurn(sessionId, text, undefined);
      expect(threw).toBe(1);
      expect(reply.text).toBe(text);
      expect(await currentPlace(heroId)).toBe('the-old-leeds-manor');
    } finally {
      routeInfo.mockImplementation(() => {});
      routeInfo.mockClear();
    }
  });

  it('a turn that sends a place, and the opening, write no count line', async () => {
    const { heroId, sessionId } = await newGame();
    await generate(
      buildOpeningSceneGenerateBody(sessionId, {
        prompt: 'Begin the adventure. Generate the opening scene for this campaign.',
        metrics: { total: 120 },
      }),
      'Rain beads on the shutters.',
      undefined,
    );
    expect(missingLines()).toEqual([]);
    await storyTurn(sessionId, "You step onto the porch of the Sawyer's Inn.", 'the-sawyer-inn');
    expect(missingLines()).toEqual([]);
    expect(await currentPlace(heroId)).toBe('the-sawyer-inn');
  });
});
