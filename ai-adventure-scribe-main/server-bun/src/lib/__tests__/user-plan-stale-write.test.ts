/**
 * #1831: a quota read that started while the plan was free must not cache
 * free after the webhook has deleted the cache and stored pro.
 */
import { expect, mock, test } from 'bun:test';

let planRow = 'free';
let hold: Promise<void> | null = null;

mock.module('../db.js', () => ({
  sql: async () => {
    // The statement sees the plan from when it started, then waits. The
    // webhook can commit and drop the cache during that wait.
    const seen = planRow;
    if (hold) {
      const waiting = hold;
      hold = null;
      await waiting;
    }
    return [{ plan: seen }];
  },
}));
mock.module('../logger.js', () => ({
  logger: { debug() {}, info() {}, warn() {}, error() {} },
}));

const { resolveUserPlanStrict } = await import('../user-plan.js');
const { UserPlanCache } = await import('../user-plan-cache.js');

test('an in-flight free lookup cannot cache free after the webhook grants pro', async () => {
  UserPlanCache.clear();
  planRow = 'free';
  let release!: () => void;
  hold = new Promise((resolve) => {
    release = resolve;
  });

  const inflight = resolveUserPlanStrict('user-race');
  planRow = 'pro';
  UserPlanCache.delete('user-race');
  release();

  expect(await inflight).toBe('free');
  expect(UserPlanCache.get('user-race')).toBe(null);

  const next = await resolveUserPlanStrict('user-race');
  expect(next).toBe('pro');
  expect(UserPlanCache.get('user-race')).toBe('pro');
});
