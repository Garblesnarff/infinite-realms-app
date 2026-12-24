/** #1595: every checked turn is logged, so a count of zero matches has a denominator. */
import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { eq } from 'drizzle-orm';

import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from './fixtures/real-db.js';

const { reportCombatIntentWithoutEngineEvent } = await importWithRealDb(
  () => import('../combat/combat-intent-no-event.js'),
);
const { logger } = await importWithRealDb(() => import('../../lib/logger.js'));
const { campaigns, gameSessions } = await importWithRealDb(
  () => import('../../../../db/schema/index.js'),
);

describeWithDb('unproven outcome shadow denominator (#1595)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const userId = testId('denominator-user');
  let campaignId = '';
  let sessionId = '';

  beforeAll(async () => {
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('camp') })
      .returning({ id: campaigns.id });
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
  });

  afterAll(async () => {
    await db.delete(gameSessions).where(eq(gameSessions.campaignId, campaignId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  test.each([
    [true, 'The room is quiet.', [{ matched: false }]],
    [true, 'Your greatsword bites into his shoulder.', [{ matched: true }]],
    [false, 'The room is quiet.', []],
  ])('gated %p: %s', async (narrationGated, text, expected) => {
    const info = spyOn(logger, 'info');
    try {
      await reportCombatIntentWithoutEngineEvent({
        envelope: { text, combat_transition: 'none', roll_requests: [], combat_actions: [] },
        playerInput: 'I look around.',
        sessionId,
        userId,
        narrationGated,
      });
      const lines = info.mock.calls
        .map(([entry]) => entry as unknown as { msg?: string; matched?: boolean })
        .filter((entry) => entry.msg === 'DM_UNPROVEN_OUTCOME_CHECKED')
        .map(({ matched }) => ({ matched }));
      expect(lines).toEqual(expected);
    } finally {
      info.mockRestore();
    }
  });

  test('a failing shadow line does not fail the turn', async () => {
    const info = spyOn(logger, 'info').mockImplementation(() => {
      throw new Error('log sink down');
    });
    try {
      await expect(
        reportCombatIntentWithoutEngineEvent({
          envelope: {
            text: 'The room is quiet.',
            combat_transition: 'none',
            roll_requests: [],
            combat_actions: [],
          },
          playerInput: 'I look around.',
          sessionId,
          userId,
          narrationGated: true,
        }),
      ).resolves.toBeUndefined();
    } finally {
      info.mockRestore();
    }
  });
});
