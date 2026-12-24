/**
 * #2100: the <story_map> block lists the visited places in visit order, whatever order the
 * progress rows sit in on disk. `loadProgress` had no ORDER BY, so an upserted row that moved in
 * storage changed the "(same zone)" lines, and the prompt bytes, for the same map state.
 *
 * The rows are inserted here in the reverse of their visit order, with the columns `writeMove`
 * writes (`state: 'visited'`, `visited_at`, `first_session_id`), so the storage order differs from
 * the visit order every run instead of only when Postgres happens to move a row. The map is the
 * real Curse of the Jersey Devil map built by the real ingest.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, expect, it } from 'bun:test';
import { eq } from 'drizzle-orm';

import {
  campaigns,
  characters,
  gameSessions,
  starterCampaigns,
  storyMapEdges,
  storyMapPlaces,
  storyMapProgress,
} from '../../../../../db/schema/index';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../__tests__/fixtures/real-db.ts';

if (hasRealDb && !process.env.DATABASE_URL && process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
}

describeWithDb('#2100 the story map block reads visited places in visit order', () => {
  let loadStoryMapDirective: (input: {
    sessionId: string;
    userId: string;
  }) => Promise<string | null>;
  const starterId = testId('starter-2100-order');
  const owner = testId('user-2100-order');
  let campaignId = '';
  let heroId = '';
  let sessionId = '';

  beforeAll(async () => {
    const modules = await importWithRealDb(async () => ({
      ...(await import('../story-map-service.ts')),
      ingest: await import('../../../../../tools/lore-keeper-ingest/src/chunker.js'),
      builder: await import('../../../../../tools/lore-keeper-ingest/src/story-map.js'),
    }));
    loadStoryMapDirective = modules.loadStoryMapDirective;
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
    const [hero] = await db
      .insert(characters)
      .values({ userId: owner, campaignId, name: 'Premade hero' })
      .returning({ id: characters.id });
    heroId = hero.id;
    const [session] = await db
      .insert(gameSessions)
      .values({
        campaignId,
        characterId: heroId,
        starterCampaignId: starterId,
        sessionNumber: 1,
        status: 'active',
      })
      .returning({ id: gameSessions.id });
    sessionId = session.id;
  });

  afterAll(async () => {
    const db = realDb();
    if (campaignId) await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    if (heroId) await db.delete(characters).where(eq(characters.id, heroId));
    await db.delete(storyMapEdges).where(eq(storyMapEdges.campaignId, starterId));
    await db.delete(storyMapPlaces).where(eq(storyMapPlaces.campaignId, starterId));
    await db.delete(starterCampaigns).where(eq(starterCampaigns.id, starterId));
    await closeRealDb();
  });

  it('lists the "(same zone)" lines from the first visited place to the last', async () => {
    // Visited: the manor, then the inn, then the boundary stones. Inserted last visit first.
    const visits: Array<[string, string]> = [
      ['the-boundary-stones', '2026-12-20T03:03:00.000Z'],
      ['the-sawyer-inn', '2026-12-20T03:02:00.000Z'],
      ['the-old-leeds-manor', '2026-12-20T03:01:00.000Z'],
    ];
    for (const [placeKey, at] of visits) {
      await realDb()
        .insert(storyMapProgress)
        .values({
          campaignId,
          characterId: heroId,
          placeKey,
          state: 'visited',
          firstSessionId: sessionId,
          visitedAt: new Date(at),
        });
    }
    const blocks: Buffer[] = [];
    for (let i = 0; i < 6; i++) {
      const result = await loadStoryMapDirective({ sessionId, userId: owner });
      expect(result).not.toBeNull();
      blocks.push(Buffer.from(result ?? '', 'utf8'));
    }
    expect(blocks).toHaveLength(6);
    for (const bytes of blocks.slice(1)) expect(bytes.equals(blocks[0])).toBe(true);
    const block = blocks[0].toString('utf8');
    expect(block).toContain('The hero is at the-boundary-stones (The Boundary Stones).');
    const sameZone = (block ?? '').split('\n').filter((line) => line.endsWith('(same zone)'));
    expect(sameZone).toEqual([
      "- the-old-leeds-manor (The Old Leeds Manor) -> saint-michael-chapel (Saint Michael's Chapel) (same zone)",
      '- the-old-leeds-manor (The Old Leeds Manor) -> the-colonial-graveyard (The Colonial Graveyard) (same zone)',
      "- the-old-leeds-manor (The Old Leeds Manor) -> the-sawyer-inn (The Sawyer's Inn) (same zone)",
      "- the-sawyer-inn (The Sawyer's Inn) -> the-old-leeds-manor (The Old Leeds Manor) (same zone)",
      '- the-boundary-stones (The Boundary Stones) -> the-bog-of-souls (The Bog of Souls) (same zone)',
      '- the-boundary-stones (The Boundary Stones) -> the-twisted-oak (The Twisted Oak) (same zone)',
    ]);
  });
});
