/**
 * #318: the Journal lists what the DM memory holds for a playthrough, through the real route.
 *
 * The rows are written the way the extraction job writes them: the real `parseExtractionText`
 * maps a model reply (quote taken from the #353 exchange) and `MemoryService.insert` stores the
 * rows. Only the model call is absent. Session 2 reads session 1's facts; another character in
 * the same campaign does not.
 */
process.env.PORT ??= '8895';
process.env.CORS_ORIGIN ??= 'http://localhost:3000';
process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';

import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import { and, eq, inArray, sql } from 'drizzle-orm';

import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from './fixtures/real-db.js';
import {
  JOURNAL_PEOPLE_CAST,
  JOURNAL_PEOPLE_DM_REPLY,
  JOURNAL_PEOPLE_WIRE,
} from '../../../../shared/test-fixtures/journal-people-wire.js';
import { JOURNAL_PLACES_WIRE } from '../../../../shared/test-fixtures/journal-places-wire.js';
import {
  RETEST_Z_BROWSER_POST_BODY,
  RETEST_Z_CLASSIFIER_ROWS,
  RETEST_Z_EXTRACTOR_NOT_NAMED,
  RETEST_Z_EXTRACTOR_PEOPLE,
  RETEST_Z_EXTRACTOR_PEOPLE_BY_NAME,
  RETEST_Z_EXTRACTOR_PLACES,
  RETEST_Z_NARRATION,
} from '../../../../shared/test-fixtures/journal-retest-z.js';
import { PLANTED_DM_TEXT } from '../../../../shared/test-fixtures/planted-fact-memories.js';

const USER_ID = testId('jf-user');
const USER = { userId: USER_ID, email: 'journal-facts@example.test', plan: 'free' };
const STRANGER_ID = testId('jf-stranger');
const STRANGER = {
  userId: STRANGER_ID,
  email: 'journal-facts-stranger@example.test',
  plan: 'free',
};

mock.module('../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => {
    const token = request.headers.get('authorization')?.replace(/^Bearer /, '');
    if (token === USER_ID) return { user: USER, error: null };
    if (token === STRANGER_ID) return { user: STRANGER, error: null };
    return { user: null, error: 'Unauthorized' };
  },
}));

const { createRequestPipelineApp } = await importWithRealDb(() => import('../../http-pipeline.js'));
const { memoryRoutes } = await importWithRealDb(() => import('../../routes/v1/memories.js'));
const { parseExtractionText } = await importWithRealDb(() => import('../memory-extraction-job.js'));
const { MemoryService } = await importWithRealDb(() => import('../memory-service.js'));
const { applyStoryMapPlace, loadVisitedPlaces } = await importWithRealDb(
  () => import('../story-map/story-map-service.js'),
);
const schema = await importWithRealDb(() => import('../../../../db/schema/index.js'));
const {
  campaignChunks,
  campaigns,
  characters,
  dialogueHistory,
  gameSessions,
  memories,
  starterCampaigns,
  storyMapEdges,
  storyMapPlaces,
  storyMapProgress,
} = schema;

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describeWithDb('journal facts route (#318)', () => {
  const database = hasRealDb ? realDb() : (null as unknown as ReturnType<typeof realDb>);
  const EMBEDDING_ENV = ['GOOGLE_GEMINI_API_KEY', 'GOOGLE_API_KEY', 'SLACK_ALERT_WEBHOOK_URL'];
  const savedEnv = new Map<string, string | undefined>();
  const app = hasRealDb ? createRequestPipelineApp().use(memoryRoutes) : null;
  let campaignId = '';
  let aliceId = '';
  let bobId = '';

  const journalRequest = (sessionId: string, token: string): Promise<Response> | Response =>
    app!.handle(
      new Request(`http://localhost/v1/memories/journal?session_id=${sessionId}`, {
        headers: { authorization: `Bearer ${token}` },
      }),
    );

  const factsOf = async (sessionId: string): Promise<Json[]> => {
    const response = await journalRequest(sessionId, USER_ID);
    expect(response.status).toBe(200);
    return ((await response.json()) as Json).facts as Json[];
  };

  const session = async (characterId: string, sessionNumber: number): Promise<string> => {
    const [row] = await database
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber, status: 'active' })
      .returning({ id: gameSessions.id });
    return row.id;
  };

  /** A competent model reply for the planted exchange, mapped and stored as the job does. */
  const extract = async (sessionId: string, characterId: string): Promise<void> => {
    const quote = (phrase: string): string => {
      expect(PLANTED_DM_TEXT).toContain(phrase);
      return phrase;
    };
    const reply = JSON.stringify({
      memories: [
        {
          type: 'npc',
          content: 'Quillon Varr-Hesk, a cook, gave the hero a brass thimble.',
          importance: 7,
          quote: quote('Quillon Varr-Hesk presses a brass thimble'),
        },
        {
          type: 'item',
          content: 'A brass thimble etched with a heron.',
          importance: 6,
          quote: quote('It is etched with a heron'),
        },
        {
          type: 'quest',
          content: 'Promised to take a sealed letter to the cellar steward by tomorrow dawn.',
          importance: 8,
          quote: quote('Take this sealed letter to the cellar steward by tomorrow dawn'),
        },
        {
          type: 'atmosphere',
          content: 'A hushed kitchen.',
          importance: 3,
          quote: quote('he whispers'),
        },
      ],
    });
    const prompt = `CONVERSATION:\nPlayer: I nod.\nDM: ${PLANTED_DM_TEXT}`;
    const rows = parseExtractionText(
      reply,
      { sessionId, campaignId, characterId, kind: 'memories', prompt },
      'job-journal-facts',
    );
    expect(rows).toHaveLength(4);
    await MemoryService.insert(rows, USER_ID);
  };

  beforeAll(async () => {
    if (!hasRealDb) return;
    for (const key of EMBEDDING_ENV) {
      savedEnv.set(key, process.env[key]);
      delete process.env[key];
    }
    const [campaign] = await database
      .insert(campaigns)
      .values({ userId: USER_ID, name: testId('jf-campaign') })
      .returning({ id: campaigns.id });
    campaignId = campaign.id;
    const [alice] = await database
      .insert(characters)
      .values({ userId: USER_ID, campaignId, name: 'Alice', class: 'Fighter', level: 1 })
      .returning({ id: characters.id });
    const [bob] = await database
      .insert(characters)
      .values({ userId: USER_ID, campaignId, name: 'Bob', class: 'Rogue', level: 1 })
      .returning({ id: characters.id });
    aliceId = alice.id;
    bobId = bob.id;
  });

  afterAll(async () => {
    try {
      if (hasRealDb) {
        if (campaignId) {
          await database
            .delete(memories)
            .where(eq(memories.campaignId, campaignId))
            .catch(() => {});
          await database
            .delete(gameSessions)
            .where(eq(gameSessions.campaignId, campaignId))
            .catch(() => {});
          await database
            .delete(characters)
            .where(eq(characters.campaignId, campaignId))
            .catch(() => {});
          await database
            .delete(campaigns)
            .where(eq(campaigns.id, campaignId))
            .catch(() => {});
        }
      }
    } finally {
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await closeRealDb();
    }
  });

  test('session 2 lists the people, items and promises from session 1, never the atmosphere, never another character', async () => {
    const aliceFirst = await session(aliceId, 1);
    await extract(aliceFirst, aliceId);
    const bobFirst = await session(bobId, 1);
    const aliceSecond = await session(aliceId, 2);

    const facts = await factsOf(aliceSecond);
    expect(facts.map((fact) => fact.type).sort()).toEqual(['item', 'npc', 'quest']);
    expect(facts.map((fact) => fact.content)).toContain(
      'Promised to take a sealed letter to the cellar steward by tomorrow dawn.',
    );
    expect(await factsOf(bobFirst)).toEqual([]);
    // #2079: a session with no story map has no places.
    const answer = (await (await journalRequest(aliceSecond, USER_ID)).json()) as Json;
    expect(answer.places).toEqual([]);
  });
  test('a fact older than 300 newer rows of other types still reaches the Journal', async () => {
    const lonely = await session(aliceId, 3);
    const old = new Date('2026-01-01T00:00:00Z');
    await database.insert(memories).values({
      sessionId: lonely,
      campaignId,
      type: 'npc',
      content: 'The oldest fact: Quillon Varr-Hesk, a cook.',
      importance: 5,
      createdAt: old,
    });
    await database.insert(memories).values(
      Array.from({ length: 320 }, (_, i) => ({
        sessionId: lonely,
        campaignId,
        type: 'atmosphere',
        content: `Atmosphere ${i}`,
        importance: 2,
        createdAt: new Date(old.getTime() + (i + 1) * 60_000),
      })),
    );
    const facts = await factsOf(lonely);
    expect(facts.map((fact) => fact.content)).toContain(
      'The oldest fact: Quillon Varr-Hesk, a cook.',
    );
    expect(facts.every((fact) => fact.type !== 'atmosphere')).toBe(true);
  });

  test("#1974: a person or the player's own action typed as a place or an item is not listed under Places or Items", async () => {
    const mine = await session(aliceId, 5);
    const player = 'I search the barn for tracks, then open the cedar box.';
    const dm =
      'Agatha Winter, an elderly woman who knows the Pine Barrens, watches from the porch. The Leeds barn smells of cedar and old smoke.';
    const prompt = `CONVERSATION:\nPlayer: ${player}\nDM: ${dm}`;
    // Shaped like a real extractor reply: the model picked these types; nothing checked them.
    const reply = JSON.stringify({
      memories: [
        {
          type: 'location',
          content: 'I search the barn for tracks.',
          importance: 4,
          quote: 'I search the barn for tracks',
        },
        {
          type: 'item',
          content: 'Open the cedar box.',
          importance: 4,
          quote: 'open the cedar box',
        },
        {
          type: 'location',
          content: 'Agatha Winter — An elderly woman who knows the Pine Barrens.',
          importance: 7,
          quote: 'Agatha Winter, an elderly woman who knows the Pine Barrens',
        },
        {
          type: 'location',
          content: 'The Leeds barn smells of cedar and old smoke.',
          importance: 5,
          quote: 'The Leeds barn smells of cedar and old smoke',
        },
      ],
    });
    const rows = parseExtractionText(
      reply,
      { sessionId: mine, campaignId, characterId: aliceId, kind: 'memories', prompt },
      'job-journal-misfiled',
    );
    expect(rows).toHaveLength(4);
    await MemoryService.insert(rows, USER_ID);

    const byContent = new Map((await factsOf(mine)).map((fact) => [fact.content, fact.type]));
    expect(byContent.get('I search the barn for tracks.')).toBe('plot_point');
    expect(byContent.get('Open the cedar box.')).toBe('plot_point');
    expect(byContent.get('Agatha Winter — An elderly woman who knows the Pine Barrens.')).toBe(
      'npc',
    );
    expect(byContent.get('The Leeds barn smells of cedar and old smoke.')).toBe('location');
  });

  test('#2079: narration and dialogue are not Places, and a named person is listed under People', async () => {
    // A character of its own, so rows saved by the other tests of this file are not read back.
    const [cara] = await database
      .insert(characters)
      .values({ userId: USER_ID, campaignId, name: 'Cara', class: 'Wizard', level: 1 })
      .returning({ id: characters.id });
    const mine = await session(cara.id, 1);
    // Producer 1, the server extractor: the real parser maps a model reply shaped like the rows
    // Hetzner read from the saved game (model typed scenery as `location`, named people as `npc`).
    const player = 'I ask the old man about the farms.';
    const quotes = [...RETEST_Z_EXTRACTOR_PLACES.named, ...RETEST_Z_EXTRACTOR_PLACES.scenery];
    const prompt = `CONVERSATION:\nPlayer: ${player}\nDM: ${RETEST_Z_NARRATION}\n${quotes.join('\n')}\n${[
      ...RETEST_Z_EXTRACTOR_PEOPLE,
      ...RETEST_Z_EXTRACTOR_PEOPLE_BY_NAME,
      ...RETEST_Z_EXTRACTOR_NOT_NAMED,
    ].join('\n')}`;
    // A job keeps at most 10 memories, so the places and the people are two jobs, as two turns.
    const job = { sessionId: mine, campaignId, characterId: cara.id, kind: 'memories' } as const;
    const placesReply = JSON.stringify({
      memories: quotes.map((content) => ({
        type: 'location',
        content,
        importance: 5,
        quote: content,
      })),
    });
    const peopleReply = JSON.stringify({
      memories: [
        ...RETEST_Z_EXTRACTOR_PEOPLE,
        ...RETEST_Z_EXTRACTOR_PEOPLE_BY_NAME,
        ...RETEST_Z_EXTRACTOR_NOT_NAMED,
      ].map((content) => ({
        type: 'npc',
        content,
        importance: 6,
        quote: content,
      })),
    });
    const extractorRows = [
      ...parseExtractionText(placesReply, { ...job, prompt }, 'job-journal-retest-z-places'),
      ...parseExtractionText(peopleReply, { ...job, prompt }, 'job-journal-retest-z-people'),
    ];
    expect(extractorRows).toHaveLength(13);
    await MemoryService.insert(extractorRows, USER_ID);

    // Producer 2, the browser classifier: useMemoryCreation keeps a piece of the narration,
    // typed by keyword, and POSTs it with empty metadata. The rows are the real classifier's
    // output (guarded by src/utils/memory/__tests__/retest-z-classifier-rows.test.ts); the real
    // POST route stores the body the browser sends.
    const segments = RETEST_Z_CLASSIFIER_ROWS;
    expect(segments.map((segment) => segment.type)).toContain('location');
    for (const segment of segments) {
      const response = await app!.handle(
        new Request('http://localhost/v1/memories', {
          method: 'POST',
          headers: { authorization: `Bearer ${USER_ID}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            session_id: mine,
            type: segment.type,
            content: segment.content,
            importance: segment.importance,
            metadata: {},
          }),
        }),
      );
      expect(response.status).toBe(200);
    }

    const facts = await factsOf(mine);
    const places = facts.filter((fact) => fact.type === 'location').map((fact) => fact.content);
    const people = facts.filter((fact) => fact.type === 'npc').map((fact) => fact.content);
    expect(places.sort()).toEqual([...RETEST_Z_EXTRACTOR_PLACES.named].sort());
    expect(people.sort()).toEqual(
      [...RETEST_Z_EXTRACTOR_PEOPLE, ...RETEST_Z_EXTRACTOR_PEOPLE_BY_NAME].sort(),
    );
    // Nothing from the narration is listed anywhere as a place, a person or an item or a quest.
    for (const segment of segments.filter((s) => ['location', 'npc'].includes(s.type))) {
      expect(places).not.toContain(segment.content);
      expect(people).not.toContain(segment.content);
    }
    // Lines that name no one stay in Plot.
    const plot = facts.filter((fact) => fact.type === 'plot_point').map((fact) => fact.content);
    expect(plot).toEqual(expect.arrayContaining([...RETEST_Z_EXTRACTOR_NOT_NAMED]));
  });

  test('#2079 write: scenery and speech are not stored as places or persons, and no row is lost', async () => {
    const [dara] = await database
      .insert(characters)
      .values({ userId: USER_ID, campaignId, name: 'Dara', class: 'Wizard', level: 1 })
      .returning({ id: characters.id });
    const mine = await session(dara.id, 1);
    // Producer 1, the server extractor: the real parser, a model reply typed the way the saved
    // game's rows were (scenery and speech as `location`, a gesture line as `npc`).
    const typed: Array<[string, string]> = [
      ['location', RETEST_Z_EXTRACTOR_PLACES.named[0]],
      ['location', RETEST_Z_EXTRACTOR_PLACES.scenery[0]],
      ['location', '"You\'ll have to go out there and find it yourself," the old man says.'],
      ['npc', RETEST_Z_EXTRACTOR_PEOPLE[0]],
      ['npc', 'The wind picks up and the lantern gutters.'],
    ];
    const prompt = `CONVERSATION:\nPlayer: I look around.\nDM: ${typed.map(([, line]) => line).join(' ')}`;
    const reply = JSON.stringify({
      memories: typed.map(([type, content]) => ({ type, content, importance: 6, quote: content })),
    });
    const extractorRows = parseExtractionText(
      reply,
      { sessionId: mine, campaignId, characterId: dara.id, kind: 'memories', prompt },
      'job-journal-write-2079',
    );
    await MemoryService.insert(extractorRows, USER_ID);

    // Producer 2, the browser: the body the hook sends (asserted equal to the hook's own output
    // by src/hooks/memory/__tests__/useMemoryCreation.write-type.test.tsx), through the real route.
    const posted = await app!.handle(
      new Request('http://localhost/v1/memories', {
        method: 'POST',
        headers: { authorization: `Bearer ${USER_ID}`, 'content-type': 'application/json' },
        body: JSON.stringify({ session_id: mine, ...RETEST_Z_BROWSER_POST_BODY }),
      }),
    );
    expect(posted.status).toBe(200);

    // What the database holds: every line is there with its text and importance, retyped to fit.
    const stored = await database.select().from(memories).where(eq(memories.sessionId, mine));
    const byContent = new Map(stored.map((row) => [row.content, row]));
    expect(stored).toHaveLength(typed.length + 1);
    expect(new Map(stored.map((row) => [row.content, row.type]))).toEqual(
      new Map([
        [typed[0][1], 'location'],
        [typed[1][1], 'atmosphere'],
        [typed[2][1], 'dialogue_gem'],
        [typed[3][1], 'npc'],
        [typed[4][1], 'plot_point'],
        [RETEST_Z_BROWSER_POST_BODY.content, 'atmosphere'],
      ]),
    );
    expect(typed.map(([, line]) => byContent.get(line)?.importance)).toEqual([6, 6, 6, 6, 6]);
    expect(byContent.get(RETEST_Z_BROWSER_POST_BODY.content)?.importance).toBe(
      RETEST_Z_BROWSER_POST_BODY.importance,
    );

    // What the DM reads: the real recall (with no embedding key in the test it takes the
    // importance leg, the path a DM turn falls back to). It does not read `type`, so every line
    // is still returned, scenery and speech included.
    const recalled = await MemoryService.recall(
      mine,
      USER_ID,
      'the old man at the farm',
      20,
      'free',
    );
    expect(recalled.map((row) => row.content).sort()).toEqual(
      stored.map((row) => row.content).sort(),
    );

    // What the Journal shows is unchanged by the write fix: one place, one person, plot.
    const facts = await factsOf(mine);
    expect(facts.filter((fact) => fact.type === 'location').map((fact) => fact.content)).toEqual([
      typed[0][1],
    ]);
    expect(facts.filter((fact) => fact.type === 'npc').map((fact) => fact.content)).toEqual([
      typed[3][1],
    ]);
  });

  test('#2079: rows saved before the write fix, narration typed as a place, are still not listed', async () => {
    const [eli] = await database
      .insert(characters)
      .values({ userId: USER_ID, campaignId, name: 'Eli', class: 'Wizard', level: 1 })
      .returning({ id: characters.id });
    const mine = await session(eli.id, 1);
    // The row shapes both producers stored before the fix: the extractor's `location` scenery
    // (metadata.source llm_extraction) and the classifier's keyword `location` rows (empty metadata).
    await MemoryService.insert(
      [
        {
          sessionId: mine,
          campaignId,
          type: 'location',
          content: RETEST_Z_EXTRACTOR_PLACES.scenery[0],
          importance: 5,
          metadata: { source: 'llm_extraction' },
        },
        {
          sessionId: mine,
          campaignId,
          type: 'location',
          content: RETEST_Z_EXTRACTOR_PLACES.named[0],
          importance: 5,
          metadata: { source: 'llm_extraction' },
        },
        ...RETEST_Z_CLASSIFIER_ROWS.map((row) => ({
          sessionId: mine,
          campaignId,
          type: row.type,
          content: row.content,
          importance: row.importance,
          metadata: {},
        })),
      ],
      USER_ID,
    );
    const facts = await factsOf(mine);
    expect(facts.filter((fact) => fact.type === 'location').map((fact) => fact.content)).toEqual([
      RETEST_Z_EXTRACTOR_PLACES.named[0],
    ]);
  });

  test("a second user's token with the first user's session id gets 404 and no facts", async () => {
    const mine = await session(aliceId, 4);
    await extract(mine, aliceId);
    expect(await factsOf(mine)).not.toEqual([]);

    const denied = await journalRequest(mine, STRANGER_ID);
    expect(denied.status).toBe(404);
    const body = await denied.text();
    expect(body).not.toContain('Quillon');
    expect(body).not.toContain('facts');
  });

  test('#2079: one name for each person and place, from the cast, the map and the DM', async () => {
    const starterId = testId('jf-people');
    const [gwen] = await database
      .insert(characters)
      .values({ userId: USER_ID, campaignId, name: 'Gwen', class: 'Druid', level: 1 })
      .returning({ id: characters.id });
    await database.insert(starterCampaigns).values({
      id: starterId,
      slug: starterId,
      title: 'Journal people fixture',
      genre: ['fantasy'],
      tone: ['wonder'],
      difficulty: 'medium',
      premise: 'A fixture.',
    });
    try {
      // The pool shares the archive's zone, so visiting the archive makes it known only.
      await database.insert(storyMapPlaces).values(
        [
          ['the-hanging-archive', 'The Hanging Archive'],
          ['the-weeping-pool', 'The Weeping Pool'],
        ].map(([placeKey, name], index) => ({
          campaignId: starterId,
          placeKey,
          name,
          zoneKey: 'the-rim',
          x: 0.1 + index * 0.1,
          y: 0.5,
          fightEnv: 'dungeon_room',
          fightSize: 'medium',
          fightSeed: index + 1,
        })),
      );
      await database.insert(campaignChunks).values(
        JOURNAL_PEOPLE_CAST.map((entityName) => ({
          campaignId: starterId,
          chunkType: 'npc_tier2' as const,
          entityName,
          content: `## ${entityName}`,
        })),
      );
      const [{ id: mine }] = await database
        .insert(gameSessions)
        .values({
          campaignId,
          characterId: gwen.id,
          sessionNumber: 1,
          status: 'active',
          starterCampaignId: starterId,
        })
        .returning({ id: gameSessions.id });
      const moved = await applyStoryMapPlace({
        sessionId: mine,
        userId: USER_ID,
        place: 'the-hanging-archive',
      });
      expect(moved.accepted).toBe(true);
      await database.insert(dialogueHistory).values({
        sessionId: mine,
        speakerType: 'dm',
        message: JOURNAL_PEOPLE_DM_REPLY.message,
        context: JOURNAL_PEOPLE_DM_REPLY.context,
        createdAt: new Date(JOURNAL_PEOPLE_DM_REPLY.createdAt),
      });

      const reply = JSON.stringify({
        memories: JOURNAL_PEOPLE_WIRE.facts.map(({ type, content }) => ({
          type,
          content,
          importance: 5,
          quote: content,
        })),
      });
      const rows = parseExtractionText(
        reply,
        {
          sessionId: mine,
          campaignId,
          characterId: gwen.id,
          kind: 'memories',
          prompt: `CONVERSATION:\nPlayer: I look around.\nDM: ${JOURNAL_PEOPLE_WIRE.facts
            .map((fact) => fact.content)
            .join('\n')}`,
        },
        'job-journal-people',
      );
      expect(rows).toHaveLength(JOURNAL_PEOPLE_WIRE.facts.length);
      await MemoryService.insert(rows, USER_ID);
      // Ids and clocks are the database's; pin them so the whole body can be compared.
      for (const fact of JOURNAL_PEOPLE_WIRE.facts) {
        await database
          .update(memories)
          .set({ id: fact.id, createdAt: new Date(fact.createdAt) })
          .where(and(eq(memories.sessionId, mine), eq(memories.content, fact.content)));
      }
      await database
        .update(storyMapProgress)
        .set({ visitedAt: new Date(JOURNAL_PEOPLE_WIRE.places[0].visitedAt) })
        .where(
          and(eq(storyMapProgress.characterId, gwen.id), eq(storyMapProgress.state, 'visited')),
        );

      const answer = await journalRequest(mine, USER_ID);
      expect(await answer.json()).toEqual(JOURNAL_PEOPLE_WIRE);

      // Another hero of the same campaign has heard no one.
      const [{ id: bobs }] = await database
        .insert(gameSessions)
        .values({
          campaignId,
          characterId: bobId,
          sessionNumber: 11,
          status: 'active',
          starterCampaignId: starterId,
        })
        .returning({ id: gameSessions.id });
      expect(((await (await journalRequest(bobs, USER_ID)).json()) as Json).people).toEqual([]);

      const denied = await journalRequest(mine, STRANGER_ID);
      expect(denied.status).toBe(404);
      expect(await denied.text()).not.toContain('Ines');
    } finally {
      await database.delete(storyMapProgress).where(eq(storyMapProgress.campaignId, campaignId));
      await database.delete(starterCampaigns).where(eq(starterCampaigns.id, starterId));
    }
  });

  test('#2079: Places lists what the story map says this hero visited, for the owner only', async () => {
    const starterId = testId('jf-starter');
    const [fay] = await database
      .insert(characters)
      .values({ userId: USER_ID, campaignId, name: 'Fay', class: 'Wizard', level: 1 })
      .returning({ id: characters.id });
    await database.insert(starterCampaigns).values({
      id: starterId,
      slug: starterId,
      title: 'Journal places fixture',
      genre: ['horror'],
      tone: ['grim'],
      difficulty: 'medium',
      premise: 'A fixture.',
    });
    try {
      // The watchtower shares the stones' zone, so visiting the stones makes it known only.
      await database.insert(storyMapPlaces).values(
        [
          ['the-old-leeds-manor', 'The Old Leeds Manor', 'manor'],
          ['the-boundary-stones', 'The Boundary Stones', 'barrens'],
          ['the-watchtower', 'The Watchtower', 'barrens'],
        ].map(([placeKey, name, zoneKey], index) => ({
          campaignId: starterId,
          placeKey,
          name,
          zoneKey,
          x: 0.1 + index * 0.1,
          y: 0.5,
          fightEnv: 'dungeon_room',
          fightSize: 'medium',
          fightSeed: index + 1,
        })),
      );
      await database.insert(storyMapEdges).values([
        { campaignId: starterId, fromKey: 'the-old-leeds-manor', toKey: 'the-boundary-stones' },
        { campaignId: starterId, fromKey: 'the-boundary-stones', toKey: 'the-old-leeds-manor' },
      ]);
      const [{ id: mine }] = await database
        .insert(gameSessions)
        .values({
          campaignId,
          characterId: fay.id,
          sessionNumber: 1,
          status: 'active',
          starterCampaignId: starterId,
        })
        .returning({ id: gameSessions.id });
      const journal = async (): Promise<Json> =>
        (await (await journalRequest(mine, USER_ID)).json()) as Json;

      // A map with nothing visited.
      expect((await journal()).places).toEqual([]);

      // Progress through the real write (applyStoryMapPlace -> writeMove). The stones are
      // visited first and last, so the order below is by the latest visit.
      for (const place of ['the-boundary-stones', 'the-old-leeds-manor', 'the-boundary-stones']) {
        const applied = await applyStoryMapPlace({ sessionId: mine, userId: USER_ID, place });
        expect(applied.accepted).toBe(true);
      }
      expect(((await journal()).places as Json[]).map((place) => place.key)).toEqual(
        JOURNAL_PLACES_WIRE.places.map((place) => place.key),
      );

      // Memory rows through the real extractor parser; none names the Boundary Stones.
      const lines = JOURNAL_PLACES_WIRE.facts.map((fact) => fact.content);
      const reply = JSON.stringify({
        memories: lines.map((content) => ({
          type: 'location',
          content,
          importance: 5,
          quote: content,
        })),
      });
      const rows = parseExtractionText(
        reply,
        {
          sessionId: mine,
          campaignId,
          characterId: fay.id,
          kind: 'memories',
          prompt: `CONVERSATION:\nPlayer: I look around.\nDM: ${lines.join('\n')}`,
        },
        'job-journal-places',
      );
      await MemoryService.insert(rows, USER_ID);

      // Ids and clocks are the database's; pin them so the whole body can be compared.
      await database.delete(memories).where(
        inArray(
          memories.id,
          JOURNAL_PLACES_WIRE.facts.map((fact) => fact.id),
        ),
      );
      for (const fact of JOURNAL_PLACES_WIRE.facts) {
        await database
          .update(memories)
          .set({ id: fact.id, createdAt: new Date(fact.createdAt) })
          .where(and(eq(memories.sessionId, mine), eq(memories.content, fact.content)));
      }
      for (const place of JOURNAL_PLACES_WIRE.places) {
        await database
          .update(storyMapProgress)
          .set({ visitedAt: new Date(place.visitedAt) })
          .where(
            and(eq(storyMapProgress.characterId, fay.id), eq(storyMapProgress.placeKey, place.key)),
          );
      }
      expect(await journal()).toEqual(JOURNAL_PLACES_WIRE);

      // A database error in the places read leaves the Journal open with its memory rows. Only
      // that read uses story_map_places, so hiding the table breaks it and nothing else.
      await database.execute(sql`ALTER TABLE story_map_places RENAME TO story_map_places_hidden`);
      try {
        const answer = await journalRequest(mine, USER_ID);
        expect(answer.status).toBe(200);
        // The names read uses the same table, so it files no row either.
        expect(await answer.json()).toEqual({
          facts: JOURNAL_PLACES_WIRE.facts.map(({ entry: _entry, ...fact }) => fact),
          places: [],
          people: [],
        });
      } finally {
        await database.execute(sql`ALTER TABLE story_map_places_hidden RENAME TO story_map_places`);
      }

      // Another hero of the same campaign has no progress of their own.
      const [{ id: bobs }] = await database
        .insert(gameSessions)
        .values({
          campaignId,
          characterId: bobId,
          sessionNumber: 9,
          status: 'active',
          starterCampaignId: starterId,
        })
        .returning({ id: gameSessions.id });
      expect(await loadVisitedPlaces(bobs, USER_ID)).toEqual([]);

      // A stranger: the route answers 404 as before, and the new read alone gives nothing.
      const denied = await journalRequest(mine, STRANGER_ID);
      expect(denied.status).toBe(404);
      expect(await denied.text()).not.toContain('Boundary');
      expect(await loadVisitedPlaces(mine, STRANGER_ID)).toEqual([]);
    } finally {
      await database.delete(storyMapProgress).where(eq(storyMapProgress.campaignId, campaignId));
      await database.delete(starterCampaigns).where(eq(starterCampaigns.id, starterId));
    }
  });
});
