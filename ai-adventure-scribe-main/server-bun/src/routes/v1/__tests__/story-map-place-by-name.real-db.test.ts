/**
 * #2100 (b), against a real database: after the opening, a place the DM gives by its exact name
 * ("The Sawyer's Inn") moves the hero like its key, under the same reach rules. Real route
 * (`createRequestPipelineApp().use(llmRoutes)`), the real Curse of the Jersey Devil map built by
 * the real ingest, the client's opening body (shared fixture) and a story-turn body with
 * `dmReply`, and the DM stubbed at `LLMProviderService.generate` with the envelope it returns.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it, mock, spyOn } from 'bun:test';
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

const stub = () => ({
  info: mock(() => {}),
  warn: mock(() => {}),
  error: mock(() => {}),
  debug: mock(() => {}),
  child: () => stub(),
});

let authUserId = '';

mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId: authUserId, email: 'user@example.test', plan: 'free' },
    error: null,
  }),
}));
mock.module('../../../lib/logger.js', () => ({
  logger: stub(),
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

describeWithDb('#2100 a place given by its exact name moves the hero like its key', () => {
  let llmApp: { handle: (request: Request) => Promise<Response> };
  let mapApp: { handle: (request: Request) => Promise<Response> };
  let provider: { generate: (...args: never[]) => unknown };
  let persistence: { scheduleDmReplyWatchdog: (...args: never[]) => unknown };
  const starterId = testId('starter-2100');
  const owner = testId('user-2100');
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

  /** The whole GET /v1/story-map payload: places, states, routes and the current place. */
  const mapPayload = async (heroId: string): Promise<unknown> => {
    authUserId = owner;
    const response = await mapApp.handle(
      new Request(`http://localhost${storyMapPath(campaignId, heroId)}`),
    );
    return response.json();
  };

  const storyMapBlock = (prompt: string | undefined): string =>
    /<story_map>[\s\S]*?<\/story_map>/.exec(prompt ?? '')?.[0] ?? '';

  it('the Inn by its name moves the hero to the Inn, and the reply carries its key', async () => {
    const { heroId, sessionId } = await newGame();
    await opening(sessionId);
    expect(await currentPlace(heroId)).toBe('the-old-leeds-manor');
    const reply = await storyTurn(
      sessionId,
      "You step onto the porch of the Sawyer's Inn.",
      "The Sawyer's Inn",
    );
    expect(reply.place).toBe('the-sawyer-inn');
    expect(await currentPlace(heroId)).toBe('the-sawyer-inn');
  });

  it('a name and its key give the same map and the same next prompt', async () => {
    const byName = await newGame();
    const byKey = await newGame();
    for (const [game, place] of [
      [byName, "The Sawyer's Inn"],
      [byKey, 'the-sawyer-inn'],
    ] as const) {
      await opening(game.sessionId);
      await storyTurn(game.sessionId, "You step onto the porch of the Sawyer's Inn.", place);
      await storyTurn(game.sessionId, 'You wait by the fire.', undefined);
    }
    // prompts: [opening, turn 1, turn 2] for each game; turn 2 is built after the move.
    const [nameTurn2, keyTurn2] = [prompts.at(-4) ?? '', prompts.at(-1) ?? ''];
    expect(storyMapBlock(nameTurn2)).toContain("The hero is at the-sawyer-inn (The Sawyer's Inn).");
    // Outside the map block the prompts are equal byte for byte. Inside it every line is equal
    // except a "(same zone)" line, which names its target the same way but may start from either
    // visited place, in either order: the progress rows are read with no ORDER BY, on main too
    // (reported on #2100, not changed here). So those lines are compared by their target.
    const outside = (prompt: string): string =>
      prompt.replace(storyMapBlock(prompt), '<story_map/>');
    expect(outside(nameTurn2)).toBe(outside(keyTurn2));
    const lines = (prompt: string): string[] =>
      storyMapBlock(prompt)
        .split('\n')
        .map((line) =>
          line.endsWith('(same zone)') ? `same zone -> ${line.split(' -> ')[1]}` : line,
        )
        .sort();
    expect(lines(nameTurn2)).toEqual(lines(keyTurn2));
    expect(await currentPlace(byName.heroId)).toBe(await currentPlace(byKey.heroId));
    expect(await mapPayload(byName.heroId)).toEqual(await mapPayload(byKey.heroId));
  });

  it('a name out of reach is refused like its key, and the hero stays', async () => {
    const { heroId, sessionId } = await newGame();
    await opening(sessionId);
    const reply = await storyTurn(
      sessionId,
      'You think of the furnace ruins.',
      'The Furnace Ruins',
    );
    expect(reply.place ?? null).toBeNull();
    expect(await currentPlace(heroId)).toBe('the-old-leeds-manor');
  });

  it('part of a name or a zone name does not move the hero', async () => {
    const { heroId, sessionId } = await newGame();
    await opening(sessionId);
    for (const given of ["Sawyer's Inn", "The Sawyer's Inn porch", 'Leeds Point']) {
      const reply = await storyTurn(sessionId, 'You look around.', given);
      expect(reply.place ?? null).toBeNull();
      expect(await currentPlace(heroId)).toBe('the-old-leeds-manor');
    }
  });
});

describe('#2100 place-by-name real-DB suite', () => {
  it('says out loud when it skipped', () => {
    if (!hasRealDb)
      console.warn('story-map-place-by-name.real-db.test.ts skipped: no TEST_DATABASE_URL');
    expect(true).toBe(true);
  });
});
