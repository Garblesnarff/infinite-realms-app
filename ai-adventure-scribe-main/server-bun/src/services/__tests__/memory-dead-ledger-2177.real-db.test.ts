/**
 * #2177: the engine's deaths win over the DM's prose in memory, the Journal and recall.
 *
 * Real route, real ledger, real `concludeEncounter`. The prose rows are the ones Hetzner read
 * from the playtest game (names only), written through the extractor's own parser.
 */
process.env.PORT ??= '8897';
process.env.CORS_ORIGIN ??= 'http://localhost:3000';
process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';

import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import { eq } from 'drizzle-orm';

import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from './fixtures/real-db.js';

const USER_ID = testId('dead-ledger-user');

mock.module('../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId: USER_ID, email: 'dead-ledger@example.test', plan: 'free' },
    error: null,
  }),
}));

const { createRequestPipelineApp } = await importWithRealDb(() => import('../../http-pipeline.js'));
const { memoryRoutes } = await importWithRealDb(() => import('../../routes/v1/memories.js'));
const { parseExtractionText } = await importWithRealDb(() => import('../memory-extraction-job.js'));
const { MemoryService } = await importWithRealDb(() => import('../memory-service.js'));
const { concludeEncounter } = await importWithRealDb(() => import('../combat/combat-ending.js'));
const schema = await importWithRealDb(() => import('../../../../db/schema/index.js'));
const {
  campaigns,
  characters,
  characterStats,
  gameSessions,
  memories,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  npcs,
} = schema;

/** Rows saved after the deaths that say otherwise. */
const REVIVING = [
  ['npc', 'Dutch Pellam, the victor of the duel, is alive and wounded but standing'],
  ['npc', 'Aldous Crane, the Marshal who was taken and is now missing'],
  ['npc', 'Aldous Crane, present at the gate of the arena'],
  ['npc', 'Aldous Crane, the marshal, warns the player about the consequences'],
] as const;

/** Rows from the same game that do not say a dead man lives. */
const KEPT = [
  ['npc', 'Aldous Crane, the Marshal of the Ring'],
  ['npc', 'Aldous Crane, the Marshal of the Ring, has died'],
] as const;

describeWithDb('memory against the dead ledger (#2177)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const app = hasRealDb ? createRequestPipelineApp().use(memoryRoutes) : null;
  let campaignId = '';
  let sessionId = '';

  const get = async (path: string): Promise<any> =>
    (
      await app!.handle(
        new Request(`http://localhost${path}`, { headers: { authorization: 'Bearer t' } }),
      )
    ).json();

  const extract = (rows: ReadonlyArray<readonly [string, string]>) => {
    const prompt = rows.map(([, content]) => content).join('\n');
    const reply = JSON.stringify({
      memories: rows.map(([type, content]) => ({ type, content, quote: content, importance: 8 })),
    });
    return MemoryService.insert(
      parseExtractionText(
        reply,
        { sessionId, campaignId, kind: 'memories', prompt },
        crypto.randomUUID(),
      ),
      USER_ID,
    );
  };

  beforeAll(async () => {
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId: USER_ID, name: testId('camp') })
      .returning({ id: campaigns.id });
    const [{ id: characterId }] = await db
      .insert(characters)
      .values({ userId: USER_ID, campaignId, name: 'Brisa Tolland', level: 1, class: 'Fighter' })
      .returning({ id: characters.id });
    await db.insert(characterStats).values({ characterId, maxHitPoints: 12, currentHitPoints: 12 });
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    const [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const people = ['Brisa Tolland', 'Dutch Pellam', 'Aldous Crane', 'Goblin 2'];
    const rows = await db
      .insert(combatParticipants)
      .values(
        people.map((name, index) => ({
          encounterId,
          name,
          characterId: index === 0 ? characterId : null,
          participantType: index === 0 ? ('player' as const) : ('monster' as const),
          turnOrder: index,
          initiative: 20 - index,
          armorClass: 12,
          maxHp: 12,
          speed: 30,
        })),
      )
      .returning({ id: combatParticipants.id, turnOrder: combatParticipants.turnOrder });
    await db.insert(combatParticipantStatus).values(
      rows.map((row) => ({
        participantId: row.id,
        currentHp: row.turnOrder === 0 ? 12 : 0,
        maxHp: 12,
        isConscious: row.turnOrder === 0,
        deathSavesFailures: row.turnOrder === 0 ? 0 : 3,
      })),
    );
    await concludeEncounter(encounterId, sessionId, USER_ID, 'last_hostile_defeated');
  });

  afterAll(async () => {
    await db.delete(gameSessions).where(eq(gameSessions.campaignId, campaignId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  test('the engine writes the ending and each named death itself', async () => {
    const rows = await db.select().from(memories).where(eq(memories.sessionId, sessionId));
    const engine = rows.filter((row) => (row.metadata as { source?: string }).source === 'engine');
    expect(engine.map((row) => `${row.type}: ${row.content}`).sort()).toEqual([
      'npc: Aldous Crane has died.',
      'npc: Dutch Pellam has died.',
      'plot_point: A fight ended: the party won. Dutch Pellam died. Aldous Crane died. Goblin 2 died.',
    ]);
  });

  test('prose that revives the dead is saved as superseded and never read back', async () => {
    await extract([...REVIVING, ...KEPT]);
    const stored = await db.select().from(memories).where(eq(memories.sessionId, sessionId));
    const superseded = stored
      .filter((row) => (row.metadata as Record<string, unknown>).superseded_by_engine)
      .map((row) => row.content);
    expect(superseded.sort()).toEqual(REVIVING.map(([, content]) => content).sort());

    const journal = await get(`/v1/memories/journal?session_id=${sessionId}`);
    const shown: string[] = journal.facts.map((fact: { content: string }) => fact.content);
    const recalled: string[] = (await get(`/v1/memories?session_id=${sessionId}&top=true`)).map(
      (row: { content: string }) => row.content,
    );
    for (const [, content] of REVIVING) {
      expect(shown).not.toContain(content);
      expect(recalled).not.toContain(content);
    }
    for (const content of [...KEPT.map(([, text]) => text), 'Dutch Pellam has died.']) {
      expect(shown).toContain(content);
    }
  });

  test('a living namesake in the cast keeps their rows', async () => {
    await db.insert(npcs).values({ campaignId, name: 'Aldous Vane' });
    const content = 'Aldous offers a deal at the gate';
    await db.insert(memories).values({ sessionId, campaignId, type: 'npc', content });
    const journal = await get(`/v1/memories/journal?session_id=${sessionId}`);
    expect(journal.facts.map((fact: { content: string }) => fact.content)).toContain(content);
  });

  test('a stored summary comes back without its purse sentence', async () => {
    const [{ id }] = await db
      .insert(memories)
      .values({
        sessionId,
        campaignId,
        type: 'story_beat',
        memoryType: 'campaign_summary',
        importance: 10,
        content: 'The party reached the inn. The party has 4 gp. Merrit keeps watch.',
        metadata: { source: 'periodic_summary' },
      })
      .returning({ id: memories.id });
    const rows = await get(`/v1/memories?session_id=${sessionId}&top=true`);
    expect(rows.find((row: { id: string }) => row.id === id)?.content).toBe(
      'The party reached the inn. Merrit keeps watch.',
    );
  });

  test('a reviving row already stored before this rule is not shown either', async () => {
    const content = 'Dutch Pellam grins at the crowd';
    await db.insert(memories).values({ sessionId, campaignId, type: 'npc', content });
    const journal = await get(`/v1/memories/journal?session_id=${sessionId}`);
    expect(journal.facts.map((fact: { content: string }) => fact.content)).not.toContain(content);
  });

  test('a remembered coin amount is not read back; a price is (#2176)', async () => {
    await extract([
      ['event', 'The player is short on coin'],
      ['item', 'Brisa Tolland has only 4 gp'],
      ['event', 'A bed at the inn costs 2 gp'],
    ]);
    const recalled: string[] = (await get(`/v1/memories?session_id=${sessionId}&top=true`)).map(
      (row: { content: string }) => row.content,
    );
    expect(recalled).toContain('A bed at the inn costs 2 gp');
    expect(recalled).not.toContain('The player is short on coin');
    expect(recalled).not.toContain('Brisa Tolland has only 4 gp');
  });
});
