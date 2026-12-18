/**
 * #2018 follow-up: reingest_campaign_write (db/migrations/20261214_reingest_campaign_write.sql) on
 * the replayed schema, called the way the ingest calls it: reingestCampaignChunks through a
 * Supabase-shaped client served from Postgres.
 *
 *  1. The chunk rows and the story map of one campaign are one transaction: a map row the table
 *     refuses leaves the chunks as they were.
 *  2. A place key the new map drops leaves player progress in a defined state: its rows are gone,
 *     and a playthrough standing on it has no current place but keeps its other visited places.
 *     A playthrough of another starter campaign with the same key is not touched.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';
import postgres from 'postgres';

import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  realDbUrl,
  testId,
} from './fixtures/real-db.js';
import {
  campaigns,
  characters,
  gameSessions,
  starterCampaigns,
  storyMapProgress,
  storyMapRevealedEdges,
} from '../../../../db/schema/index';
import {
  readMapProgressImpact,
  reingestCampaignChunks,
} from '../../../../tools/lore-keeper-ingest/src/reingest-database.js';
import { buildStoryMap } from '../../../../tools/lore-keeper-ingest/src/story-map.js';

import type { CampaignChunk } from '../../../../tools/lore-keeper-ingest/src/types.js';

process.env.PORT ??= '8897';
process.env.CORS_ORIGIN ??= 'http://localhost:8891';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';
process.env.NODE_ENV ??= 'test';
if (hasRealDb && !process.env.DATABASE_URL && process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
}

const { loadStoryMapPayload } = await importWithRealDb(
  () => import('../story-map/story-map-service.js'),
);
const { decidePlace, storyMapPromptBlock } = await import('../story-map/story-map-rules.js');

type IngestClient = Parameters<typeof reingestCampaignChunks>[0];

/** The calls the ingest makes for one campaign (two reads and the RPCs), served from Postgres. */
function postgresSupabase(sql: ReturnType<typeof postgres>): IngestClient {
  const result = async (run: () => Promise<unknown>) => {
    try {
      return { data: await run(), error: null };
    } catch (error) {
      return { data: null, error: { message: (error as Error).message } };
    }
  };
  return {
    from: (table: string) => ({
      select: (columns: string) => ({
        eq: (column: string, value: string) =>
          result(
            () =>
              sql`SELECT ${sql(columns.split(',').map((c) => c.trim()))} FROM ${sql(table)} WHERE ${sql(column)} = ${value}`,
          ),
      }),
    }),
    rpc: (name: string, args: Record<string, unknown>) =>
      result(async () => {
        if (name === 'story_map_progress_on_keys') {
          return sql`SELECT * FROM story_map_progress_on_keys(${args.p_campaign_id as string},
            ${args.p_keys as string[]})`;
        }
        const json = (value: unknown) => (value === null ? null : sql.json(value as never));
        const [row] = await sql`SELECT reingest_campaign_write(${args.p_campaign_id as string},
          ${json(args.p_chunks)}, ${json(args.p_map)}) AS result`;
        return row?.result;
      }),
  } as unknown as IngestClient;
}

const routesFor = (pairs: Array<[string, string]>) =>
  pairs.map(([from, to], index) => ({
    from,
    to,
    label: null,
    twoWay: true,
    hidden: false,
    source: `line ${index + 1}`,
  }));

afterAll(async () => {
  if (hasRealDb) await closeRealDb();
});

describeWithDb('#2018 follow-up: reingest_campaign_write', () => {
  const database = hasRealDb ? realDb() : (null as unknown as ReturnType<typeof realDb>);
  let raw: ReturnType<typeof postgres>;
  const starterId = testId('starter-rcw');
  const otherStarterId = testId('starter-rcw-other');
  const ownerId = testId('rcw-owner');
  const campaignIds: string[] = [];
  const heroIds: string[] = [];

  const place = (name: string, zone: string): CampaignChunk => ({
    campaignId: starterId,
    chunkType: 'location',
    entityName: name,
    content: `${name}: a place.`,
    metadata: { zone },
    sourceFile: 'campaign_bible.md',
    sourceSection: 'Locations',
  });
  const placesOf = (names: string[]) => names.map((name) => place(name, 'The Vale'));
  const mapOf = (names: string[], pairs: Array<[string, string]>) =>
    buildStoryMap(starterId, placesOf(names), routesFor(pairs), null);

  const chunkRows = async () =>
    (
      await raw<Array<{ entity_name: string; content: string; has_vector: boolean }>>`
        SELECT entity_name, content, embedding IS NOT NULL AS has_vector
        FROM campaign_chunks WHERE campaign_id = ${starterId} ORDER BY entity_name`
    ).map((row) => `${row.entity_name}|${row.content}|${row.has_vector}`);
  const placeKeys = async (id = starterId) =>
    (
      await raw<Array<{ place_key: string }>>`
        SELECT place_key FROM story_map_places WHERE campaign_id = ${id} ORDER BY place_key`
    ).map((row) => row.place_key);

  /** A player campaign of `starter` with one hero and one starter session. */
  async function playthrough(starter: string): Promise<{ campaignId: string; heroId: string }> {
    const [{ id: campaignId }] = await database
      .insert(campaigns)
      .values({ userId: ownerId, name: testId('rcw-camp') })
      .returning({ id: campaigns.id });
    campaignIds.push(campaignId);
    const [{ id: heroId }] = await database
      .insert(characters)
      .values({ userId: ownerId, campaignId, name: 'Hero' })
      .returning({ id: characters.id });
    heroIds.push(heroId);
    await database.insert(gameSessions).values({
      campaignId,
      characterId: heroId,
      starterCampaignId: starter,
      sessionNumber: 1,
      status: 'active',
    });
    return { campaignId, heroId };
  }

  beforeAll(async () => {
    raw = postgres(realDbUrl, { max: 1, connect_timeout: 10, onnotice: () => {} });
    for (const id of [starterId, otherStarterId]) {
      await database.insert(starterCampaigns).values({
        id,
        slug: id,
        title: 'Re-ingest write fixture',
        genre: ['horror'],
        tone: ['grim'],
        difficulty: 'medium',
        premise: 'A fixture.',
      });
    }
  });

  afterAll(async () => {
    if (campaignIds.length)
      await database.delete(campaigns).where(inArray(campaigns.id, campaignIds));
    if (heroIds.length) await database.delete(characters).where(inArray(characters.id, heroIds));
    await database
      .delete(starterCampaigns)
      .where(inArray(starterCampaigns.id, [starterId, otherStarterId]));
    await raw.end({ timeout: 5 });
  });

  test('chunks and map commit together; a refused map row leaves the chunks as they were', async () => {
    const client = postgresSupabase(raw);
    const names = ['The Mill', 'The Ford', 'The Tower'];
    const map = mapOf(names, [
      ['The Mill', 'The Ford'],
      ['The Ford', 'The Tower'],
    ]);
    const vector = Array.from({ length: 768 }, (_, index) => (index === 0 ? 1 : 0));

    const first = await reingestCampaignChunks(
      client,
      placesOf(names),
      names.map(() => vector),
      map,
    );
    expect(first.rowsInserted).toBe(3);
    expect(first.storyMap?.placesWritten).toBe(3);
    const before = await chunkRows();
    expect(before).toEqual([
      'The Ford|The Ford: a place.|true',
      'The Mill|The Mill: a place.|true',
      'The Tower|The Tower: a place.|true',
    ]);
    expect(await placeKeys()).toEqual(['the-ford', 'the-mill', 'the-tower']);

    // The same bible, new text, and a map whose last place breaks the fight_size check. The
    // chunk half of the call runs first; the whole call must roll back.
    const changed = placesOf(names).map((chunk) => ({
      ...chunk,
      content: `${chunk.content} New.`,
    }));
    const broken = mapOf(names, [['The Mill', 'The Ford']]);
    broken.places[2] = { ...broken.places[2]!, fightSize: 'huge' as never };
    await expect(reingestCampaignChunks(client, changed, [], broken)).rejects.toThrow(
      /nothing of it was written/,
    );
    expect(await chunkRows()).toEqual(before);
    expect(await placeKeys()).toEqual(['the-ford', 'the-mill', 'the-tower']);

    // Skipping embeddings keeps the stored vectors.
    const kept = await reingestCampaignChunks(client, changed, [], map);
    expect(kept.rowsUpdated).toBe(3);
    expect(await chunkRows()).toEqual([
      'The Ford|The Ford: a place. New.|true',
      'The Mill|The Mill: a place. New.|true',
      'The Tower|The Tower: a place. New.|true',
    ]);
  });

  test('a map with zero places is refused and nothing is written (#2042 review)', async () => {
    const client = postgresSupabase(raw);
    const names = ['The Mill', 'The Ford'];
    await reingestCampaignChunks(
      client,
      placesOf(names),
      [],
      mapOf(names, [['The Mill', 'The Ford']]),
    );
    const chunksBefore = await chunkRows();
    const placesBefore = await placeKeys();
    expect(placesBefore).toEqual(['the-ford', 'the-mill']);

    // The tool never sends this (buildStoryMapWithProblems stops the campaign first); the function
    // refuses it on its own, chunks included, since it is the one prod write path.
    const changed = placesOf(names).map((chunk) => ({
      ...chunk,
      content: `${chunk.content} New.`,
    }));
    const empty = { ...mapOf(names, [['The Mill', 'The Ford']]), places: [], edges: [] };
    await expect(reingestCampaignChunks(client, changed, [], empty)).rejects.toThrow(
      /has no places; nothing was written/,
    );
    await expect(
      raw`SELECT reingest_campaign_write(${starterId}, NULL, ${raw.json({ places: [], edges: [] })})`,
    ).rejects.toThrow(/has no places; nothing was written/);

    expect(await chunkRows()).toEqual(chunksBefore);
    expect(await placeKeys()).toEqual(placesBefore);
  });

  test('a removed place key: progress on it is gone, and the hero standing on it has no current place', async () => {
    const client = postgresSupabase(raw);
    const names = ['The Mill', 'The Ford', 'The Tower', 'The Well'];
    await reingestCampaignChunks(
      client,
      placesOf(names),
      [],
      mapOf(names, [
        ['The Mill', 'The Ford'],
        ['The Ford', 'The Tower'],
        ['The Mill', 'The Well'],
      ]),
    );

    // Hero A visited the mill, then the tower (current); knows the ford; found the tower route.
    const a = await playthrough(starterId);
    // Hero B is at the mill; the tower is only known to them.
    const b = await playthrough(starterId);
    // Hero C plays another starter campaign that also has a key 'the-tower'.
    const c = await playthrough(otherStarterId);
    const row = (
      who: { campaignId: string; heroId: string },
      key: string,
      state: 'known' | 'visited',
      visitedAt: Date | null = null,
    ) => ({
      campaignId: who.campaignId,
      characterId: who.heroId,
      placeKey: key,
      state,
      visitedAt,
    });
    await database
      .insert(storyMapProgress)
      .values([
        row(a, 'the-mill', 'visited', new Date('2026-12-01T10:00:00Z')),
        row(a, 'the-tower', 'visited', new Date('2026-12-01T11:00:00Z')),
        row(a, 'the-ford', 'known'),
        row(b, 'the-mill', 'visited', new Date('2026-12-01T10:00:00Z')),
        row(b, 'the-tower', 'known'),
        row(c, 'the-tower', 'visited', new Date('2026-12-01T10:00:00Z')),
      ]);
    await database.insert(storyMapRevealedEdges).values([
      { campaignId: a.campaignId, characterId: a.heroId, fromKey: 'the-ford', toKey: 'the-tower' },
      { campaignId: a.campaignId, characterId: a.heroId, fromKey: 'the-mill', toKey: 'the-ford' },
    ]);

    // The dry run's read: two playthroughs touched, one standing on the removed place.
    expect(await readMapProgressImpact(client, starterId, ['the-tower'])).toEqual({
      playthroughsTouched: 2,
      playthroughsUnplaced: 1,
    });

    const withoutTower = ['The Mill', 'The Ford', 'The Well'];
    const result = await reingestCampaignChunks(
      client,
      placesOf(withoutTower),
      [],
      mapOf(withoutTower, [
        ['The Mill', 'The Ford'],
        ['The Mill', 'The Well'],
      ]),
    );
    expect(result.storyMap).toMatchObject({
      removedKeys: ['the-tower'],
      addedKeys: [],
      playthroughsTouched: 2,
      playthroughsUnplaced: 1,
    });

    const progressOf = async (who: { campaignId: string; heroId: string }) =>
      (
        await database
          .select({
            key: storyMapProgress.placeKey,
            state: storyMapProgress.state,
            visitedAt: storyMapProgress.visitedAt,
          })
          .from(storyMapProgress)
          .where(eq(storyMapProgress.characterId, who.heroId))
          .orderBy(storyMapProgress.placeKey)
      ).map((r) => `${r.key}:${r.state}:${r.visitedAt ? 'at' : 'none'}`);
    // A: the tower is gone; the mill stays visited but is not the current place.
    expect(await progressOf(a)).toEqual(['the-ford:known:none', 'the-mill:visited:none']);
    // B: only the known tower is gone; B is still at the mill.
    expect(await progressOf(b)).toEqual(['the-mill:visited:at']);
    // C plays another starter campaign: untouched.
    expect(await progressOf(c)).toEqual(['the-tower:visited:at']);
    const revealed = await database
      .select({ from: storyMapRevealedEdges.fromKey, to: storyMapRevealedEdges.toKey })
      .from(storyMapRevealedEdges)
      .where(eq(storyMapRevealedEdges.characterId, a.heroId));
    expect(revealed).toEqual([{ from: 'the-mill', to: 'the-ford' }]);

    // What the player and the DM see in that state.
    const payloadA = await loadStoryMapPayload(a.campaignId, ownerId, a.heroId);
    expect(payloadA?.currentPlaceKey).toBeNull();
    expect(payloadA?.places.map((p) => `${p.key}:${p.state}:${p.current}`).sort()).toEqual([
      'the-ford:known:false',
      'the-mill:visited:false',
    ]);
    expect((await loadStoryMapPayload(b.campaignId, ownerId, b.heroId))?.currentPlaceKey).toBe(
      'the-mill',
    );

    const placesNow = (await placeKeys()).map((key) => ({
      placeKey: key,
      name: key,
      zoneKey: null,
      x: 0,
      y: 0,
    }));
    const edgesNow = [
      { fromKey: 'the-mill', toKey: 'the-ford', label: null, hidden: false },
      { fromKey: 'the-ford', toKey: 'the-mill', label: null, hidden: false },
    ];
    const progressA = {
      rows: [
        { placeKey: 'the-mill', state: 'visited' as const, visitedAt: null },
        { placeKey: 'the-ford', state: 'known' as const, visitedAt: null },
      ],
      revealed: [],
    };
    // The place gate takes a neighbour of a visited place, and not a place no route reaches.
    expect(decidePlace('the-ford', placesNow, edgesNow, progressA)).toEqual({
      accepted: true,
      placeKey: 'the-ford',
      via: 'neighbour',
    });
    expect(decidePlace('the-well', placesNow, edgesNow, progressA)).toEqual({
      accepted: false,
      reason: 'not_reachable',
    });
    expect(storyMapPromptBlock(placesNow, edgesNow, progressA)).toContain(
      'The hero has not been placed on the map yet.',
    );
  });

  test('the ingest role (service_role) can run both functions; nothing here is committed', async () => {
    // After the test above: hero A has the mill visited with no current place, hero B is at the
    // mill. Run as the role the ingest uses on prod, inside a transaction that is rolled back.
    const rollback = new Error('rollback');
    await expect(
      raw.begin(async (tx) => {
        await tx`SET LOCAL ROLE service_role`;
        const [impact] = await tx<Array<{ playthroughs: number; unplaced: number }>>`
          SELECT * FROM public.story_map_progress_on_keys(${starterId}, ${['the-mill']})`;
        expect(impact).toEqual({ playthroughs: 2, unplaced: 1 });
        const map = {
          places: [
            {
              place_key: 'the-ford',
              name: 'The Ford',
              zone_key: null,
              x: 0.5,
              y: 0.5,
              fight_env: 'forest',
              fight_size: 'small',
              fight_seed: 1,
            },
          ],
          edges: [],
        };
        const [written] = await tx<Array<{ result: Record<string, unknown> }>>`
          SELECT public.reingest_campaign_write(${starterId}, NULL, ${tx.json(map)}) AS result`;
        expect(written?.result).toEqual({
          removed_keys: ['the-mill', 'the-well'],
          playthroughs_touched: 2,
          playthroughs_unplaced: 1,
        });
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(await placeKeys()).toEqual(['the-ford', 'the-mill', 'the-well']);
  });
});
