/**
 * #2179: the Midnight Clock stayed at 0/6 for 20 turns. A clock moves only by the
 * DM's tracker_changes, so the directive now says when one has stood still.
 * Rules rows copy the Twelve Bells spec's causality lines, as ingest stores them.
 */
import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test';
import { eq } from 'drizzle-orm';

import {
  campaignRules,
  campaigns,
  combatEncounters,
  dialogueHistory,
  gameSessions,
  sessionTrackers,
  starterCampaigns,
} from '../../../../../db/schema/index';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../__tests__/fixtures/real-db.js';

if (hasRealDb && !process.env.DATABASE_URL && process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
}

const { applyStoryTrackers, loadStoryTrackerDirective } = await importWithRealDb(
  () => import('../story-tracker.js'),
);

const { CombatEncounterService } = await importWithRealDb(
  () => import('../../combat/combat-encounter-service.js'),
);

const userId = testId('2179-clock');
const starterId = testId('2179-twelve-bells');
const STALLED = /The Midnight Clock has not moved for (\d+) player turns/;

describeWithDb('a story clock that stands still (#2179)', () => {
  let db: ReturnType<typeof realDb>;
  let campaignId: string;

  beforeAll(async () => {
    db = realDb();
    await db.insert(starterCampaigns).values({
      id: starterId,
      slug: starterId,
      title: 'Twelve Bells',
      genre: ['horror'],
      tone: ['eerie'],
      difficulty: 'medium',
      premise: 'A clock town where noon never ends.',
    } as typeof starterCampaigns.$inferInsert);
    await db.insert(campaignRules).values(
      [1, 2, 6].map((n) => ({
        campaignId: starterId,
        ruleType: 'causality' as const,
        condition: `the Midnight Clock reaches ${n}`,
        effect: 'the town changes',
      })),
    );
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('2179'), campaignLength: 'one-shot' })
      .returning({ id: campaigns.id });
  });

  afterAll(async () => {
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await db.delete(campaignRules).where(eq(campaignRules.campaignId, starterId));
    await db.delete(starterCampaigns).where(eq(starterCampaigns.id, starterId));
    await closeRealDb();
  });

  /** A session whose player turns are dated `minutes` after the start. */
  const session = async (minutes: number[], intent?: string): Promise<string> => {
    const [{ id }] = await db
      .insert(gameSessions)
      .values({ campaignId, starterCampaignId: starterId, status: 'active', sessionNumber: 1 })
      .returning({ id: gameSessions.id });
    if (minutes.length) {
      await db.insert(dialogueHistory).values(
        minutes.map((minute, index) => ({
          sessionId: id,
          speakerType: 'player',
          message: 'I walk to the next place.',
          sequenceNumber: index + 1,
          createdAt: new Date(Date.UTC(2026, 0, 1, 12, minute)),
          ...(intent ? { context: { intent } } : {}),
        })),
      );
    }
    return id;
  };
  const directive = async (sessionId: string): Promise<string> =>
    (await loadStoryTrackerDirective({ sessionId, userId })).text ?? '';
  const stored = (sessionId: string, value: number, minute: number) =>
    db.insert(sessionTrackers).values({
      sessionId,
      name: 'Midnight',
      value,
      limit: 6,
      updatedAt: new Date(Date.UTC(2026, 0, 1, 12, minute)),
    });

  it('says so after 4 player turns with no tick', async () => {
    const text = await directive(await session([1, 2, 3, 4]));
    expect(text).toContain('- Midnight Clock: 0/6');
    expect(text.match(STALLED)?.[1]).toBe('4');
    expect(text).toContain('send it in tracker_changes now');
  });

  it('counts only the turns since the last tick, and leaves the tracker list as it was', async () => {
    const id = await session([1, 2, 3, 5, 6, 7]);
    await stored(id, 1, 4);
    expect(await directive(id)).not.toMatch(STALLED);
    const loaded = await loadStoryTrackerDirective({ sessionId: id, userId });
    expect(loaded.trackers).toEqual([{ name: 'Midnight', value: 1, limit: 6 }]);
  });

  it('a tracker change that moves nothing does not restart the count', async () => {
    const id = await session([1, 2, 3, 4]);
    await applyStoryTrackers({
      userId,
      sessionId: id,
      changes: [{ name: 'Midnight Clock', set: 0 }],
    });
    expect((await directive(id)).match(STALLED)?.[1]).toBe('4');
  });

  it('limits the catch-up to one step, for a tick event the campaign names', async () => {
    const text = await directive(await session([1, 2, 3, 4]));
    expect(text).toContain('Move it at most one step in one reply');
    expect(text).toContain('only for a tick event the campaign names');
  });

  it('stays quiet in a fight', async () => {
    const id = await session([1, 2, 3, 4]);
    await db.insert(combatEncounters).values({ sessionId: id, status: 'active' });
    expect(await directive(id)).not.toMatch(STALLED);
  });

  it('stays quiet in the climax', async () => {
    const id = await session([1, 2, 3, 4]);
    await db
      .update(gameSessions)
      .set({ sessionState: { tracker: { phase: 'climax', clock: 'Midnight', climaxTurns: 1 } } })
      .where(eq(gameSessions.id, id));
    const text = await directive(id);
    expect(text).toContain('The story is in its climax');
    expect(text).not.toMatch(STALLED);
  });

  it('stays quiet when the fight lookup fails, and keeps the clock block', async () => {
    const id = await session([1, 2, 3, 4]);
    const lookup = spyOn(CombatEncounterService, 'getActiveEncounter').mockRejectedValue(
      new Error('lookup failed'),
    );
    const text = await directive(id);
    lookup.mockRestore();
    expect(text).toContain('- Midnight Clock: 0/6');
    expect(text).not.toMatch(STALLED);
  });

  it('stays quiet below 4 turns, for dice answers, and for a full clock', async () => {
    expect(await directive(await session([1, 2, 3]))).not.toMatch(STALLED);
    expect(await directive(await session([1, 2, 3, 4, 5], 'dice_roll'))).not.toMatch(STALLED);
    const full = await session([2, 3, 4, 5, 6]);
    await stored(full, 6, 1);
    expect(await directive(full)).not.toMatch(STALLED);
  });
});
