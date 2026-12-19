/**
 * #1753 story map, against a real database: the DM's `place` writes progress on the player's
 * campaign, a second session of the same campaign opens where the first ended, a player-made
 * campaign gets nothing, and GET /v1/story-map/:campaignId shows the owner only what they found.
 * #1906: progress belongs to one playthrough (campaign + character), so a second hero of the
 * same campaign starts with only its own start place.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it, mock, spyOn } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';

import {
  campaigns,
  characters,
  gameSessions,
  starterCampaigns,
  storyMapEdges,
  storyMapPlaces,
  storyMapProgress,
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

import type * as StoryMapService from '../../../services/story-map/story-map-service.ts';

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

describeWithDb('#1753 story map progress and GET /v1/story-map/:campaignId', () => {
  let app: { handle: (request: Request) => Promise<Response> };
  let service: typeof StoryMapService;
  const starterId = testId('starter-1753');
  const owner = testId('user-1753');
  const stranger = testId('stranger-1753');
  const campaignIds: string[] = [];
  const characterIds: string[] = [];
  let campaignId = '';
  let heroOne = '';
  let firstSession = '';
  let secondSession = '';
  let playerMadeCampaign = '';
  let playerMadeSession = '';
  let looseSession = '';

  // #1906: the client's own path builder, so this suite posts exactly what useStoryMap sends.
  const get = (id: string, as: string, character?: string): Promise<Response> => {
    authUserId = as;
    return app.handle(new Request(`http://localhost${storyMapPath(id, character)}`));
  };
  const addHero = async (campaign: string, name: string): Promise<string> => {
    const [hero] = await realDb()
      .insert(characters)
      .values({ userId: owner, campaignId: campaign, name })
      .returning({ id: characters.id });
    characterIds.push(hero.id);
    return hero.id;
  };

  beforeAll(async () => {
    const modules = await importWithRealDb(async () => ({
      ...(await import('../../../http-pipeline.ts')),
      ...(await import('../story-map.ts')),
      service: await import('../../../services/story-map/story-map-service.ts'),
    }));
    service = modules.service;
    app = modules.createRequestPipelineApp().use(modules.storyMapRoutes);

    const db = realDb();
    await db.insert(starterCampaigns).values({
      id: starterId,
      slug: starterId,
      title: 'Story map fixture',
      genre: ['horror'],
      tone: ['grim'],
      difficulty: 'medium',
      premise: 'A fixture.',
    });
    // ledge <-> archive <-(hidden)-> crypt ; ledge -> gate ; vault is reachable from nowhere.
    await db.insert(storyMapPlaces).values(
      ['the-ledge', 'the-archive', 'the-crypt', 'the-gate', 'the-vault'].map((key, index) => ({
        campaignId: starterId,
        placeKey: key,
        name: key
          .replace('the-', 'The ')
          .replace(/^The (\w)/, (_, c: string) => `The ${c.toUpperCase()}`),
        // One zone per place: only routes connect them (same-zone places are neighbours).
        zoneKey: key,
        x: 0.1 + index * 0.1,
        y: 0.5,
        fightEnv: 'dungeon_room',
        fightSize: 'medium',
        fightSeed: index + 1,
      })),
    );
    await db.insert(storyMapEdges).values([
      { campaignId: starterId, fromKey: 'the-ledge', toKey: 'the-archive', hidden: false },
      { campaignId: starterId, fromKey: 'the-archive', toKey: 'the-ledge', hidden: false },
      {
        campaignId: starterId,
        fromKey: 'the-archive',
        toKey: 'the-crypt',
        hidden: true,
        label: 'secret stair',
      },
      {
        campaignId: starterId,
        fromKey: 'the-crypt',
        toKey: 'the-archive',
        hidden: true,
        label: 'secret stair',
      },
      {
        campaignId: starterId,
        fromKey: 'the-ledge',
        toKey: 'the-gate',
        hidden: false,
        label: 'rope bridge',
      },
    ]);

    const [campaign] = await db
      .insert(campaigns)
      .values({ userId: owner, name: 'Starter playthrough' })
      .returning({ id: campaigns.id });
    campaignId = campaign.id;
    const [madeUp] = await db
      .insert(campaigns)
      .values({ userId: owner, name: 'My own world' })
      .returning({ id: campaigns.id });
    playerMadeCampaign = madeUp.id;
    campaignIds.push(campaignId, playerMadeCampaign);
    heroOne = await addHero(campaignId, 'Hero one');

    const [s1] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId: heroOne, starterCampaignId: starterId, sessionNumber: 1 })
      .returning({ id: gameSessions.id });
    firstSession = s1.id;
    const [made] = await db
      .insert(gameSessions)
      .values({ campaignId: playerMadeCampaign, sessionNumber: 1 })
      .returning({ id: gameSessions.id });
    playerMadeSession = made.id;
    const [loose] = await db
      .insert(gameSessions)
      .values({ starterCampaignId: starterId, sessionNumber: 1 })
      .returning({ id: gameSessions.id });
    looseSession = loose.id;
  });

  afterAll(async () => {
    const db = realDb();
    await db.delete(gameSessions).where(eq(gameSessions.id, looseSession));
    if (campaignIds.length) await db.delete(campaigns).where(inArray(campaigns.id, campaignIds));
    if (characterIds.length)
      await db.delete(characters).where(inArray(characters.id, characterIds));
    await db.delete(starterCampaigns).where(eq(starterCampaigns.id, starterId));
    await closeRealDb();
  });

  it('places the hero, follows a route and a found secret stair, and drops what does not fit', async () => {
    expect(
      await service.applyStoryMapPlace({
        sessionId: firstSession,
        userId: owner,
        place: 'the-ledge',
      }),
    ).toMatchObject({ accepted: true, via: 'opening' });
    expect(
      await service.applyStoryMapPlace({
        sessionId: firstSession,
        userId: owner,
        place: 'the-vault',
      }),
    ).toEqual({ accepted: false, reason: 'not_reachable' });
    expect(
      await service.applyStoryMapPlace({
        sessionId: firstSession,
        userId: owner,
        place: 'the-moon',
      }),
    ).toEqual({ accepted: false, reason: 'unknown_key' });
    expect(
      await service.applyStoryMapPlace({
        sessionId: firstSession,
        userId: stranger,
        place: 'the-archive',
      }),
    ).toEqual({ accepted: false, reason: 'no_map' });
    expect(
      await service.applyStoryMapPlace({
        sessionId: firstSession,
        userId: owner,
        place: 'the-archive',
      }),
    ).toMatchObject({ accepted: true, via: 'neighbour' });
    expect(
      await service.applyStoryMapPlace({
        sessionId: firstSession,
        userId: owner,
        place: 'the-crypt',
      }),
    ).toMatchObject({ accepted: true, via: 'neighbour' });

    const rows = await realDb()
      .select({ key: storyMapProgress.placeKey, state: storyMapProgress.state })
      .from(storyMapProgress)
      .where(eq(storyMapProgress.campaignId, campaignId));
    expect(Object.fromEntries(rows.map((row) => [row.key, row.state]))).toEqual({
      'the-ledge': 'visited',
      'the-archive': 'visited',
      'the-crypt': 'visited',
      'the-gate': 'known',
    });
  });

  it('a second session of the same campaign opens at the last place with the same map', async () => {
    const [s2] = await realDb()
      .insert(gameSessions)
      .values({ campaignId, characterId: heroOne, starterCampaignId: starterId, sessionNumber: 2 })
      .returning({ id: gameSessions.id });
    secondSession = s2.id;
    const directive = await service.loadStoryMapDirective({
      sessionId: secondSession,
      userId: owner,
    });
    expect(directive).toContain('The hero is at the-crypt (The Crypt).');
    expect(directive).toContain('- the-gate (The Gate): known');
    expect(directive).not.toContain('the-vault');

    const response = await get(campaignId, owner);
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.available).toBe(true);
    expect(payload.currentPlaceKey).toBe('the-crypt');
    expect(
      payload.places.map((p: { key: string; state: string; current: boolean }) => [
        p.key,
        p.state,
        p.current,
      ]),
    ).toEqual([
      ['the-archive', 'visited', false],
      ['the-crypt', 'visited', true],
      ['the-gate', 'known', false],
      ['the-ledge', 'visited', false],
    ]);
    expect(
      payload.edges.map((e: { from: string; to: string }) => `${e.from}>${e.to}`).sort(),
    ).toEqual([
      'the-archive>the-crypt',
      'the-archive>the-ledge',
      'the-crypt>the-archive',
      'the-ledge>the-archive',
      'the-ledge>the-gate',
    ]);
    expect(JSON.stringify(payload)).not.toContain('the-vault');
  });

  it('hides unknown places and unrevealed hidden routes from the payload', async () => {
    const [fresh] = await realDb()
      .insert(campaigns)
      .values({ userId: owner, name: 'Second playthrough' })
      .returning({ id: campaigns.id });
    campaignIds.push(fresh.id);
    const freshHero = await addHero(fresh.id, 'Fresh hero');
    const [session] = await realDb()
      .insert(gameSessions)
      .values({
        campaignId: fresh.id,
        characterId: freshHero,
        starterCampaignId: starterId,
        sessionNumber: 1,
      })
      .returning({ id: gameSessions.id });
    await service.applyStoryMapPlace({
      sessionId: session.id,
      userId: owner,
      place: 'the-archive',
    });
    const payload = await (await get(fresh.id, owner)).json();
    expect(payload.places.map((p: { key: string }) => p.key)).toEqual(['the-archive', 'the-ledge']);
    expect(JSON.stringify(payload)).not.toContain('the-crypt');
    expect(JSON.stringify(payload)).not.toContain('secret stair');
  });

  it('#1906: a second hero of the same campaign starts with only its own start place', async () => {
    const heroTwo = await addHero(campaignId, 'Hero two');
    const [session] = await realDb()
      .insert(gameSessions)
      .values({ campaignId, characterId: heroTwo, starterCampaignId: starterId, sessionNumber: 1 })
      .returning({ id: gameSessions.id });

    const directive = await service.loadStoryMapDirective({ sessionId: session.id, userId: owner });
    expect(directive).toContain('The hero has not been placed on the map yet.');
    expect(
      await service.applyStoryMapPlace({ sessionId: session.id, userId: owner, place: 'the-gate' }),
    ).toMatchObject({ accepted: true, via: 'opening' });

    const payload = await (await get(campaignId, owner, heroTwo)).json();
    expect(payload.currentPlaceKey).toBe('the-gate');
    expect(payload.places.map((p: { key: string; state: string }) => [p.key, p.state])).toEqual([
      ['the-gate', 'visited'],
    ]);
    expect(payload.edges).toEqual([]);
    // With no character named, the map is the newest session's hero: hero two.
    expect((await (await get(campaignId, owner)).json()).currentPlaceKey).toBe('the-gate');
  });

  it('#1906: the first hero keeps its places across sessions after a second hero plays', async () => {
    const [s3] = await realDb()
      .insert(gameSessions)
      .values({ campaignId, characterId: heroOne, starterCampaignId: starterId, sessionNumber: 3 })
      .returning({ id: gameSessions.id });
    const directive = await service.loadStoryMapDirective({ sessionId: s3.id, userId: owner });
    expect(directive).toContain('The hero is at the-crypt (The Crypt).');

    const payload = await (await get(campaignId, owner, heroOne)).json();
    expect(payload.currentPlaceKey).toBe('the-crypt');
    expect(payload.places.map((p: { key: string; state: string }) => [p.key, p.state])).toEqual([
      ['the-archive', 'visited'],
      ['the-crypt', 'visited'],
      ['the-gate', 'known'],
      ['the-ledge', 'visited'],
    ]);
    const rows = await realDb()
      .select({ key: storyMapProgress.placeKey, hero: storyMapProgress.characterId })
      .from(storyMapProgress)
      .where(eq(storyMapProgress.campaignId, campaignId));
    expect(
      rows
        .filter((row) => row.hero === heroOne)
        .map((row) => row.key)
        .sort(),
    ).toEqual(['the-archive', 'the-crypt', 'the-gate', 'the-ledge']);
  });

  it('#1906: a character with no session in this campaign gets no map', async () => {
    const [other] = await realDb()
      .insert(campaigns)
      .values({ userId: owner, name: 'Another playthrough' })
      .returning({ id: campaigns.id });
    campaignIds.push(other.id);
    const elsewhere = await addHero(other.id, 'Hero elsewhere');
    const payload = await (await get(campaignId, owner, elsewhere)).json();
    expect(payload.available).toBe(false);
    expect(payload.places).toEqual([]);
  });

  it("another user's campaign is a 404, not the map", async () => {
    const response = await get(campaignId, stranger);
    expect(response.status).toBe(404);
    expect(JSON.stringify(await response.json())).not.toContain('the-crypt');
  });

  it('a player-made campaign or a session with no campaign gets no place list and writes nothing', async () => {
    expect(
      await service.loadStoryMapDirective({ sessionId: playerMadeSession, userId: owner }),
    ).toBeNull();
    expect(
      await service.applyStoryMapPlace({
        sessionId: playerMadeSession,
        userId: owner,
        place: 'the-ledge',
      }),
    ).toEqual({ accepted: false, reason: 'no_map' });
    expect(
      await service.loadStoryMapDirective({ sessionId: looseSession, userId: owner }),
    ).toBeNull();
    expect(
      await service.applyStoryMapPlace({
        sessionId: looseSession,
        userId: owner,
        place: 'the-ledge',
      }),
    ).toEqual({ accepted: false, reason: 'no_map' });
    const written = await realDb()
      .select({ key: storyMapProgress.placeKey })
      .from(storyMapProgress)
      .where(eq(storyMapProgress.campaignId, playerMadeCampaign));
    expect(written).toEqual([]);
    const payload = await (await get(playerMadeCampaign, owner)).json();
    expect(payload).toEqual({
      campaignId: playerMadeCampaign,
      available: false,
      currentPlaceKey: null,
      zones: [],
      places: [],
      edges: [],
    });
  });
});

/**
 * #2018 (Hark Retest Y): a new Curse of the Jersey Devil game opened on a blank parchment, "0
 * places known", with the scene at Leeds Point. Leeds Point is a ZONE of that map, not a place,
 * so a DM `place` of "Leeds Point" was an unknown key and nothing placed the hero. This builds the
 * real map from the campaign's Locations and Routes (the ingest fixture, verbatim from the content
 * repo) with the real `buildStoryMap`, posts the client's real opening body (shared fixture)
 * through the real generate route with a stubbed DM, and reads the map the client gets on turn 1.
 */
describeWithDb('#2018 the opening scene always leaves the hero at a known start place', () => {
  let llmApp: { handle: (request: Request) => Promise<Response> };
  let mapApp: { handle: (request: Request) => Promise<Response> };
  let provider: { generate: (...args: never[]) => unknown };
  const starterId = testId('starter-2018');
  const owner = testId('user-2018');
  let campaignId = '';
  const heroIds: string[] = [];
  const prompts: string[] = [];

  beforeAll(async () => {
    const modules = await importWithRealDb(async () => ({
      ...(await import('../../../http-pipeline.ts')),
      ...(await import('../story-map.ts')),
      ...(await import('../llm.ts')),
      provider: (await import('../../../services/llm-provider-service.ts')).LLMProviderService,
      ingest: await import('../../../../../tools/lore-keeper-ingest/src/chunker.js'),
      builder: await import('../../../../../tools/lore-keeper-ingest/src/story-map.js'),
    }));
    llmApp = modules.createRequestPipelineApp().use(modules.llmRoutes);
    mapApp = modules.createRequestPipelineApp().use(modules.storyMapRoutes);
    provider = modules.provider as never;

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
  });

  /** A new game: a new hero and its first session of the campaign, as the premade start makes. */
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

  /** The client's opening body through the real route; the stubbed DM answers with `place`. */
  const opening = async (
    sessionId: string,
    place: string | undefined,
  ): Promise<Record<string, unknown>> => {
    authUserId = owner;
    const model = spyOn(provider, 'generate').mockImplementation((async (request: {
      prompt: string;
    }) => {
      prompts.push(request.prompt);
      return {
        text: JSON.stringify({
          text: 'Salt wind drags across the marsh at Leeds Point.',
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
    try {
      const response = await llmApp.handle(
        new Request('http://localhost/v1/llm/generate', {
          method: 'POST',
          headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
          body: JSON.stringify(
            buildOpeningSceneGenerateBody(sessionId, {
              prompt: 'Begin the adventure. Generate the opening scene for this campaign.',
              metrics: { total: 120 },
            }),
          ),
        }),
      );
      const body = (await response.json()) as { text?: string; error?: unknown };
      expect(response.status).toBe(200);
      expect(body.error ?? null).toBeNull();
      return JSON.parse(body.text ?? '{}') as Record<string, unknown>;
    } finally {
      model.mockRestore();
    }
  };

  const mapFor = async (
    heroId: string,
  ): Promise<{ available: boolean; currentPlaceKey: string | null; places: unknown[] }> => {
    authUserId = owner;
    const response = await mapApp.handle(
      new Request(`http://localhost${storyMapPath(campaignId, heroId)}`),
    );
    expect(response.status).toBe(200);
    return (await response.json()) as never;
  };

  it('the DM names the right place: the hero starts there', async () => {
    const { heroId, sessionId } = await newGame();
    const reply = await opening(sessionId, 'the-sawyer-inn');
    expect(prompts.at(-1)).toContain('The hero has not been placed on the map yet.');
    expect(reply.place).toBe('the-sawyer-inn');
    const map = await mapFor(heroId);
    expect(map.currentPlaceKey).toBe('the-sawyer-inn');
    expect(map.places.length).toBeGreaterThan(1);
  });

  it('the DM names a zone (Leeds Point): the hero starts at the first place of that zone', async () => {
    const { heroId, sessionId } = await newGame();
    const reply = await opening(sessionId, 'Leeds Point');
    expect(reply.place).toBe('the-old-leeds-manor');
    const map = await mapFor(heroId);
    expect(map.available).toBe(true);
    expect(map.currentPlaceKey).toBe('the-old-leeds-manor');
    expect(map.places.length).toBeGreaterThan(1);
  });

  it('the DM names no place: the hero starts at the authored start place', async () => {
    const { heroId, sessionId } = await newGame();
    const reply = await opening(sessionId, undefined);
    expect(reply.place).toBe('the-old-leeds-manor');
    const map = await mapFor(heroId);
    expect(map.currentPlaceKey).toBe('the-old-leeds-manor');
    expect(map.places.length).toBeGreaterThan(1);
  });

  it('#2082 the opening prompt sets the scene at the start place the map uses', async () => {
    const { heroId, sessionId } = await newGame();
    // The DM's reply in the shape the provider returns, following the prompt's start place.
    const reply = await opening(sessionId, 'the-old-leeds-manor');
    const block = /<story_map>[\s\S]*?<\/story_map>/.exec(prompts.at(-1) ?? '')?.[0] ?? '';
    expect(block).toContain(
      'The opening scene is set at the-old-leeds-manor (The Old Leeds Manor): begin the story there, and set `place` to the-old-leeds-manor.',
    );
    // One place only: the DM is not offered the other 24 to choose from.
    expect(block).not.toContain('the-sawyer-inn');
    expect(reply.place).toBe('the-old-leeds-manor');
    const map = await mapFor(heroId);
    expect(map.currentPlaceKey).toBe('the-old-leeds-manor');
  });

  it('#2082 the start place in the prompt is the place the map falls back to', async () => {
    const { heroId, sessionId } = await newGame();
    await opening(sessionId, undefined);
    const block = /<story_map>[\s\S]*?<\/story_map>/.exec(prompts.at(-1) ?? '')?.[0] ?? '';
    const named = /The opening scene is set at ([a-z0-9-]+) /.exec(block)?.[1];
    expect(named).toBe('the-old-leeds-manor');
    expect((await mapFor(heroId)).currentPlaceKey).toBe(named ?? null);
  });

  it('#2082 a zone of another area does not move the hero off the start place in the prompt', async () => {
    const { heroId, sessionId } = await newGame();
    const reply = await opening(sessionId, 'The Pine Barrens Wilderness');
    expect(prompts.at(-1)).toContain('The opening scene is set at the-old-leeds-manor ');
    expect(reply.place).toBe('the-old-leeds-manor');
    expect((await mapFor(heroId)).currentPlaceKey).toBe('the-old-leeds-manor');
  });

  it('#2082 a place named by its name places the hero there', async () => {
    const { heroId, sessionId } = await newGame();
    const reply = await opening(sessionId, "The Sawyer's Inn");
    expect(reply.place).toBe('the-sawyer-inn');
    expect((await mapFor(heroId)).currentPlaceKey).toBe('the-sawyer-inn');
  });

  it('a replayed opening leaves an already placed hero where they are', async () => {
    const { heroId, sessionId } = await newGame();
    await opening(sessionId, 'the-sawyer-inn');
    await opening(sessionId, undefined);
    // #2082: once placed, the replay gets the normal block, not the opening's start place.
    expect(prompts.at(-1)).toContain("The hero is at the-sawyer-inn (The Sawyer's Inn).");
    expect(prompts.at(-1)).not.toContain('The opening scene is set at');
    expect((await mapFor(heroId)).currentPlaceKey).toBe('the-sawyer-inn');
  });

  it('a replayed opening that names a neighbouring place does not move the hero', async () => {
    const { heroId, sessionId } = await newGame();
    await opening(sessionId, 'the-sawyer-inn');
    const edges = await realDb()
      .select({ fromKey: storyMapEdges.fromKey, toKey: storyMapEdges.toKey })
      .from(storyMapEdges)
      .where(eq(storyMapEdges.campaignId, starterId));
    const edge = edges.find((row) => [row.fromKey, row.toKey].includes('the-sawyer-inn'));
    const neighbour = edge?.fromKey === 'the-sawyer-inn' ? edge.toKey : edge?.fromKey;
    expect(neighbour).toBeTruthy();
    const reply = await opening(sessionId, neighbour);
    expect(reply.place ?? null).toBeNull();
    expect((await mapFor(heroId)).currentPlaceKey).toBe('the-sawyer-inn');
  });

  it('six openings for one hero at once leave exactly one visited place', async () => {
    const { heroId, sessionId } = await newGame();
    const { applyOpeningPlace } = await importWithRealDb(
      () => import('../../../services/story-map/story-map-service.ts'),
    );
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        applyOpeningPlace({
          sessionId,
          userId: owner,
          place: index % 2 === 0 ? 'the-sawyer-inn' : undefined,
        }),
      ),
    );
    expect(results.filter((result) => result.accepted)).toHaveLength(1);
    expect(results.filter((result) => !result.accepted)).toEqual(
      Array.from({ length: 5 }, () => ({ accepted: false, reason: 'already_placed' })),
    );
    const visited = await realDb()
      .select({ key: storyMapProgress.placeKey, state: storyMapProgress.state })
      .from(storyMapProgress)
      .where(eq(storyMapProgress.characterId, heroId))
      .then((rows) => rows.filter((row) => row.state === 'visited'));
    expect(visited).toHaveLength(1);
  });
});

describe('#1753 story map real-DB suite', () => {
  it('says out loud when it skipped', () => {
    if (!hasRealDb) console.warn('story-map.real-db.test.ts skipped: no TEST_DATABASE_URL');
    expect(true).toBe(true);
  });
});
