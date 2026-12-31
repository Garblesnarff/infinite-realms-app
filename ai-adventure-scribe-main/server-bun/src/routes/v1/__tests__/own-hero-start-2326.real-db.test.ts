/**
 * #2326: a hero that a Legend made himself enters a shipped adventure. The real routes on the real
 * database: the link to the adventure is the server's, a running story is opened and never replaced,
 * what the old adventure did to the hero ends, and a dead hero starts nothing.
 */
import { afterAll, beforeAll, expect, it, mock } from 'bun:test';
import { and, eq, inArray } from 'drizzle-orm';

import {
  campaignChunks,
  campaignRules,
  campaigns,
  characterConcentration,
  characterConditions,
  characters,
  characterStats,
  combatEncounters,
  combatParticipants,
  conditionsLibrary,
  gameSessions,
  starterCampaigns,
  storyMapPlaces,
} from '../../../../../db/schema/index';
import { storyMapPath } from '../../../../../shared/story-map-path';
import { OWN_HERO_FIRST_SESSION_BODY } from '../../../../../shared/test-fixtures/own-hero-first-session';
import {
  closeRealDb,
  describeWithDb,
  grantLegendPlan,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

if (hasRealDb) {
  process.env.DATABASE_URL ??= process.env.TEST_DATABASE_URL;
  process.env.CORS_ORIGIN ??= 'http://localhost:5173';
  process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
  process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';
  process.env.PORT ??= '8888';
}

const legend = testId('2326-legend');
const free = testId('2326-free');
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => {
    const userId = { legend, free }[request.headers.get('x-who') ?? ''];
    return userId
      ? { user: { userId, email: 'x@example.test', plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' };
  },
}));

const app = await importWithRealDb(async () => {
  const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
  const { sessionsRoutes } = await import('../sessions.js');
  const { storyMapRoutes } = await import('../story-map.js');
  const { handoutRoutes } = await import('../handouts.js');
  return createRequestPipelineApp().use(sessionsRoutes).use(storyMapRoutes).use(handoutRoutes);
});

type Json = Record<string, unknown>;
type Who = 'legend' | 'free';
const NOTE = {
  key: 'miller-note',
  title: 'The Note',
  giver: 'The Miller',
  body: 'Do not grind at night.',
};
const DAY = 24 * 60 * 60 * 1000;

describeWithDb('a hero starts in a shipped adventure (#2326)', () => {
  let db: ReturnType<typeof realDb>;
  const starterId = testId('2326-mill');
  const title = testId('The Mill Road');
  const owned: Record<Who, string> = { legend, free };

  const call = async (
    method: string,
    path: string,
    body?: Json,
    who: Who = 'legend',
  ): Promise<{ status: number; json: Json }> => {
    const response = await app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: { 'x-who': who, 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
    const text = await response.text();
    return { status: response.status, json: (text ? JSON.parse(text) : {}) as Json };
  };

  /** The player's copy, as `resolveOrCreateStarterCampaign` makes it: title and premise. */
  const copy = async (
    name = title,
    who: Who = 'legend',
    description = 'A fixture.',
  ): Promise<string> => {
    const [row] = await db
      .insert(campaigns)
      .values({ userId: owned[who], name, description })
      .returning({ id: campaigns.id });
    return row!.id;
  };

  const hero = async (
    values: { campaignId?: string; vitalState?: 'standing' | 'dying' | 'dead' } = {},
    who: Who = 'legend',
  ): Promise<string> => {
    const [row] = await db
      .insert(characters)
      .values({
        userId: owned[who],
        campaignId: values.campaignId ?? null,
        name: testId('Torven'),
        class: 'Fighter',
        level: 1,
      })
      .returning({ id: characters.id });
    const vitalState = values.vitalState ?? 'standing';
    await db.insert(characterStats).values({
      characterId: row!.id,
      maxHitPoints: 12,
      currentHitPoints: vitalState === 'standing' ? 5 : 0,
      isConscious: vitalState === 'standing',
      vitalState,
    });
    return row!.id;
  };

  /** The body of `createGameSession` for an own hero; the client test asserts that it is sent. */
  const start = (
    campaignId: string,
    characterId: string,
    extra: Json = {},
    who: Who = 'legend',
  ): Promise<{ status: number; json: Json }> =>
    call(
      'POST',
      '/v1/sessions',
      {
        ...OWN_HERO_FIRST_SESSION_BODY,
        campaign_id: campaignId,
        character_id: characterId,
        starter_campaign_id: starterId,
        ...extra,
      },
      who,
    );

  const openFight = async (sessionId: string, characterId: string): Promise<string> => {
    const [encounter] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 2, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    await db.insert(combatParticipants).values({
      encounterId: encounter!.id,
      characterId,
      name: 'Torven',
      participantType: 'player',
      turnOrder: 0,
      initiative: 10,
      maxHp: 12,
    });
    return encounter!.id;
  };
  const fight = async (id: string): Promise<string | null> =>
    (await db.select().from(combatEncounters).where(eq(combatEncounters.id, id)))[0]!.status;

  /** The old adventure left him paralyzed and he still concentrates. */
  const afflict = async (characterId: string): Promise<void> => {
    const [paralyzed] = await db
      .select({ id: conditionsLibrary.id })
      .from(conditionsLibrary)
      .where(eq(conditionsLibrary.name, 'Paralyzed'));
    await db
      .insert(characterConditions)
      .values({ characterId, conditionId: paralyzed!.id, durationType: 'until_save' });
    await db.insert(characterConcentration).values({ characterId, spellName: 'Bless' });
  };
  const afflicted = async (characterId: string): Promise<[number, number]> => [
    (
      await db
        .select()
        .from(characterConditions)
        .where(
          and(
            eq(characterConditions.characterId, characterId),
            eq(characterConditions.isActive, true),
          ),
        )
    ).length,
    (
      await db
        .select()
        .from(characterConcentration)
        .where(eq(characterConcentration.characterId, characterId))
    ).length,
  ];

  beforeAll(async () => {
    db = realDb();
    await grantLegendPlan(legend);
    await db.insert(starterCampaigns).values({
      id: starterId,
      slug: starterId,
      title,
      genre: ['fantasy'],
      tone: ['grim'],
      difficulty: 'hard',
      premise: 'A fixture.',
      isPublished: true,
      isComplete: true,
    });
    await db.insert(storyMapPlaces).values({
      campaignId: starterId,
      placeKey: 'the-mill',
      name: 'The Mill',
      zoneKey: 'road',
      x: 0.5,
      y: 0.5,
      fightEnv: 'dungeon_room',
      fightSize: 'medium',
      fightSeed: 1,
    });
    await db.insert(campaignRules).values({
      campaignId: starterId,
      ruleType: 'causality',
      condition: 'the Flood Clock reaches 6',
      effect: 'the mill drowns',
    });
    await db.insert(campaignChunks).values([
      {
        campaignId: starterId,
        chunkType: 'monster',
        entityName: 'Mill Wight',
        content: '**Mill Wight**\nArmor Class: 13\nHit Points: 22 (4d8 + 4)\nSpeed: 30 ft.',
      },
      {
        campaignId: starterId,
        chunkType: 'handout',
        content: NOTE.body,
        metadata: NOTE,
      },
    ]);
  });

  afterAll(async () => {
    const people = [legend, free];
    const ids = (
      await db
        .select({ id: characters.id })
        .from(characters)
        .where(inArray(characters.userId, people))
    ).map((row) => row.id);
    if (ids.length) await db.delete(gameSessions).where(inArray(gameSessions.characterId, ids));
    await db.delete(characters).where(inArray(characters.userId, people));
    await db.delete(campaigns).where(inArray(campaigns.userId, people));
    await db.delete(starterCampaigns).where(eq(starterCampaigns.id, starterId));
    await closeRealDb();
  });

  it('gives an own hero the same map, creatures, clocks and handouts as a premade, whatever the client sent', async () => {
    const { loadSessionEncounterContext } =
      await import('../../../services/combat/combat-entry-campaign-index.js');
    const campaignId = await copy();
    const premade = await hero({ campaignId });
    const own = await hero();

    const reach = async (characterId: string, extra: Json): Promise<Json> => {
      const created = await start(campaignId, characterId, extra);
      expect(created.status, JSON.stringify(created.json)).toBe(201);
      const id = created.json.id as string;
      const context = await call('GET', `/v1/sessions/${id}/context`);
      const map = await call('GET', storyMapPath(campaignId, characterId));
      const trackers = await call('GET', `/v1/sessions/${id}/trackers`);
      const handout = await call('POST', `/v1/sessions/${id}/handout-actions`, {
        actions: [{ ...NOTE, mode: 'authored', body: null }],
      });
      const creatures = await loadSessionEncounterContext(id, legend);
      return {
        lore: context.json.starter_campaign_id,
        map: map.json.available,
        clocks: (trackers.json.trackers as Json[]).map((row) => row.name),
        handouts: [handout.status, (handout.json.entries as Json[] | undefined)?.length],
        creatures: [...creatures.index.byKey.values()].map((monster) => monster.entityName),
        difficulty: creatures.difficultyRaw,
      };
    };

    const asPremade = await reach(premade, {});
    expect(asPremade).toEqual({
      lore: starterId,
      map: true,
      clocks: ['Flood'],
      handouts: [200, 1],
      creatures: ['Mill Wight'],
      difficulty: 'hard',
    });
    // The picker of the hero page sends no link at all.
    expect(await reach(own, { starter_campaign_id: null })).toEqual(asPremade);
  });

  it('links the first session of a new copy, where no earlier session says it', async () => {
    const { json } = await start(await copy(), await hero(), { starter_campaign_id: undefined });
    expect(json.starter_campaign_id).toBe(starterId);
  });

  it('does not take the link from the client alone', async () => {
    const own = await copy(testId('My own world'));
    expect((await start(own, await hero())).json.starter_campaign_id).toBeNull();

    // His own campaign with the name of an adventure: the title alone is not enough.
    const sameName = (): Promise<string> => copy(title, 'legend', 'My own mill.');
    const noLink = { starter_campaign_id: null };
    expect((await start(await sameName(), await hero(), noLink)).json.starter_campaign_id).toBe(
      null,
    );
    // The page of the adventure sent its id, and the title agrees (the premise was rewritten since).
    expect((await start(await sameName(), await hero())).json.starter_campaign_id).toBe(starterId);

    // An adventure that is not published lends nothing, whatever is sent.
    await db
      .update(starterCampaigns)
      .set({ isPublished: false })
      .where(eq(starterCampaigns.id, starterId));
    expect((await start(await copy(), await hero())).json.starter_campaign_id).toBeNull();
    await db
      .update(starterCampaigns)
      .set({ isPublished: true })
      .where(eq(starterCampaigns.id, starterId));

    // One title and one premise, two adventures: only the client can say which one.
    const twin = testId('2326-twin');
    await db.insert(starterCampaigns).values({
      id: twin,
      slug: twin,
      title,
      genre: ['fantasy'],
      tone: ['grim'],
      difficulty: 'easy',
      premise: 'A fixture.',
      isPublished: true,
      isComplete: true,
    });
    try {
      const other = { starter_campaign_id: 'something-else' };
      expect((await start(await copy(), await hero())).json.starter_campaign_id).toBe(starterId);
      expect((await start(await copy(), await hero(), other)).json.starter_campaign_id).toBeNull();
    } finally {
      await db.delete(starterCampaigns).where(eq(starterCampaigns.id, twin));
    }
  });

  it('a premade that is started in an own campaign does not make the other stories shipped', async () => {
    const end = (sessionId: unknown): Promise<unknown> =>
      db
        .update(gameSessions)
        .set({ status: 'completed' })
        .where(eq(gameSessions.id, sessionId as string));
    /** The first hero plays without a link; a second one starts from the page of the adventure. */
    const played = async (story: string, template?: string): Promise<[string, string, string]> => {
      const campaignId = await copy(title, 'legend', story);
      const first = await hero({ campaignId });
      if (template) {
        await db
          .update(characters)
          .set({ starterTemplateId: template })
          .where(eq(characters.id, first));
      }
      await db.insert(gameSessions).values({
        campaignId,
        characterId: first,
        status: 'completed',
        sessionNumber: 1,
        createdAt: new Date(Date.now() - 60_000),
      });
      const second = await hero({ campaignId });
      const { json } = await start(campaignId, second);
      expect(json.starter_campaign_id).toBe(starterId);
      await end(json.id);
      return [campaignId, first, second];
    };
    const next = async (campaignId: string, characterId: string, extra: Json): Promise<unknown> => {
      const { json } = await start(campaignId, characterId, extra);
      await end(json.id);
      return json.starter_campaign_id;
    };
    const noLink = { starter_campaign_id: null };

    const [own, selfMade, fromThePage] = await played('My own mill.');
    expect(await next(own, selfMade, noLink)).toBeNull();
    expect(await next(own, await hero({ campaignId: own }), noLink)).toBeNull();
    expect(await next(own, fromThePage, {})).toBe(starterId);

    // A real copy whose first session lost its link: the story says it, or the premade does.
    const [realCopy, itsHero] = await played('A fixture.');
    expect(await next(realCopy, itsHero, noLink)).toBe(starterId);
    const [oldCopy, premade] = await played('The premise of last year.', crypto.randomUUID());
    expect(await next(oldCopy, premade, noLink)).toBe(starterId);

    // The premise changed after a self-made hero had gone on in the adventure: he keeps it.
    const [changed, , ownHero] = await played('The premise of last year.');
    expect(await next(changed, ownHero, noLink)).toBe(starterId);
    expect(await next(changed, ownHero, noLink)).toBe(starterId);
  });

  it('a save of an old tab cannot erase the link', async () => {
    const { json } = await start(await copy(), await hero());
    const saved = await call('PATCH', `/v1/sessions/${json.id}`, {
      turn_count: 3,
      starter_campaign_id: null,
    });
    expect(saved.status).toBe(200);
    expect(saved.json).toMatchObject({ turn_count: 3, starter_campaign_id: starterId });
  });

  it.each(['legend', 'free'] as const)(
    '%s: a running story is opened, with its open fight, however old it is',
    async (who) => {
      const campaignId = await copy(title, who);
      const characterId = await hero({ campaignId }, who);
      const first = (await start(campaignId, characterId, {}, who)).json.id as string;
      const old = new Date(Date.now() - 200 * DAY);
      await db
        .update(gameSessions)
        .set({ startTime: old, createdAt: old, updatedAt: old, turnCount: 60 })
        .where(eq(gameSessions.id, first));
      const encounterId = await openFight(first, characterId);

      // What "Continue Session" sent, and what `?new=true` sends on a second load.
      const again = await start(campaignId, characterId, { session_number: 2 }, who);

      expect(again.status).toBe(200);
      expect(again.json).toMatchObject({ id: first, status: 'active', turn_count: 60 });
      expect(await fight(encounterId)).toBe('active');
      const rows = await db
        .select({ id: gameSessions.id })
        .from(gameSessions)
        .where(eq(gameSessions.campaignId, campaignId));
      expect(rows).toHaveLength(1);
    },
  );

  it('of two running stories the one that was played last is opened', async () => {
    const campaignId = await copy();
    const characterId = await hero();
    const running = async (played: number, created: number): Promise<string> => {
      const [row] = await db
        .insert(gameSessions)
        .values({
          campaignId,
          characterId,
          status: 'active',
          updatedAt: new Date(Date.now() - played * DAY),
          createdAt: new Date(Date.now() - created * DAY),
        })
        .returning({ id: gameSessions.id });
      return row!.id;
    };
    await running(40, 1);
    const last = await running(2, 50);
    await running(30, 3);
    expect((await start(campaignId, characterId)).json.id).toBe(last);
  });

  it('ends conditions and concentration at a new adventure, and only there', async () => {
    const own = await hero();
    const oldAdventure = await copy(testId('Old'));
    const first = (await start(oldAdventure, own)).json.id as string;
    await afflict(own);

    // The next session of the same adventure keeps them.
    await call('POST', `/v1/sessions/${first}/complete`, {});
    const second = (await start(oldAdventure, own, { session_number: 2 })).json.id as string;
    expect(await afflicted(own)).toEqual([1, 1]);
    await call('POST', `/v1/sessions/${second}/complete`, {});

    expect((await start(await copy(), own)).status).toBe(201);
    expect(await afflicted(own)).toEqual([0, 0]);
  });

  it('a dying hero gets no rest, so nothing ends', async () => {
    const own = await hero({ vitalState: 'dying' });
    await afflict(own);

    expect((await start(await copy(), own)).status).toBe(201);
    expect(await afflicted(own)).toEqual([1, 1]);
  });

  it('refuses a new adventure for a dead hero, and writes nothing', async () => {
    const campaignId = await copy();
    const dead = await hero({ vitalState: 'dead' });
    const refused = await start(campaignId, dead);
    expect(refused.status).toBe(409);
    expect(refused.json).toEqual({
      error: 'This hero has fallen. Choose another hero.',
      code: 'HERO_FALLEN',
    });
    expect(
      await db.select().from(gameSessions).where(eq(gameSessions.characterId, dead)),
    ).toHaveLength(0);
    // Another person learns nothing about him.
    expect((await start(await copy(title, 'free'), dead, {}, 'free')).status).toBe(404);
  });
});
