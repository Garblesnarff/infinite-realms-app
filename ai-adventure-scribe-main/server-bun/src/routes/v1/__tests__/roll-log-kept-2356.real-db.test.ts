/**
 * #2356: the engine's roll result stays in the session log when the page saves an older copy of the
 * session, so the check of the DM's reply finds it. Real routes, real database, the page's order of
 * saves; only the sign-in, the quota and the model are replaced.
 */
import { afterAll, beforeAll, beforeEach, expect, mock, test } from 'bun:test';
import { eq, sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import {
  campaigns,
  characters,
  characterStats,
  dialogueHistory,
  gameSessions,
} from '../../../../../db/schema/index';
import {
  oldTabTurnSave,
  turnSave,
} from '../../../../../shared/test-fixtures/stale-session-save-2344';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

if (hasRealDb) process.env.DATABASE_URL ??= process.env.TEST_DATABASE_URL;
process.env.PORT ??= '8895';
process.env.CORS_ORIGIN ??= 'http://localhost:8891';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';

const userId = testId('2356-user');
let reply = '';
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    // The suite makes more calls in a minute than the free plan may.
    user: { userId, email: 'x@example.test', plan: 'enterprise' },
    error: null,
  }),
}));
mock.module('../../../services/ai-usage-service.js', () => ({
  AIUsageService: {
    checkQuotaAndConsume: async () => ({ allowed: true, remaining: 99, resetAt: new Date() }),
    recordProviderUsage: async () => {},
    deleteUsageRows: async () => ({ deleted: 0 }),
  },
}));
mock.module('../../../services/llm-provider-service.js', () => ({
  LLMProviderService: {
    generate: async () => ({
      text: JSON.stringify({
        text: reply,
        narration_segments: [],
        roll_requests: [],
        combat_transition: 'none',
        scene_spec: null,
        map_actions: [],
        handout_actions: [],
        combatants: [],
        combat_actions: [],
      }),
      provider: 'openrouter',
      model: 'test/model',
    }),
  },
}));

const load = <T>(loader: () => Promise<T>): Promise<T> => importWithRealDb(loader);
const { createRequestPipelineApp } = await load(() => import('../../../http-pipeline.js'));
const { llmRoutes } = await load(() => import('../llm.js'));
const { sessionsRoutes } = await load(() => import('../sessions.js'));
const { MAX_LOG_ENTRIES, rollLogPreservingState, withoutRollLog } = await load(
  () => import('../../../services/session/session-roll-log.js'),
);
const { actionSurgePreservingState } = await load(
  () => import('../../../services/combat/combat-turn-resources.js'),
);

interface Entry {
  timestamp: string;
  entry: { kind: string; payload: Record<string, unknown> };
  receivedAt?: string;
}
type Session = Record<string, unknown> & { session_state: { combatLog?: Entry[] } | null };

const WRONG = 'You succeed on the attempt. The case swings open.';

describeWithDb('the roll result stays in the session log (#2356)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const app = hasRealDb ? createRequestPipelineApp().use(llmRoutes).use(sessionsRoutes) : null;
  let campaignId = '';
  let characterId = '';
  let sessionId = '';

  const call = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    const response = await app!.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    expect([method, path, response.ok]).toEqual([method, path, true]);
    return response.json();
  };
  const read = async (): Promise<Session> =>
    (await call('GET', `/v1/sessions/${sessionId}`)) as Session;
  const save = (body: unknown) => call('PATCH', `/v1/sessions/${sessionId}`, body);
  const log = async (): Promise<Entry[]> => (await read()).session_state?.combatLog ?? [];
  const totals = async (): Promise<unknown[]> =>
    (await log()).map(({ entry }) => entry.payload.total);

  const roll = (total: number, at = Date.now(), success = false): Entry => ({
    timestamp: new Date(at).toISOString(),
    entry: {
      kind: 'roll_result',
      payload: { success, total, dc: 14, requestType: 'check', description: 'Stealth check' },
    },
  });
  /** What `SessionStateService.appendCombatLog` does: read, add one at the end, save the state. */
  const append = async (entry: Entry): Promise<void> => {
    const state = (await read()).session_state ?? {};
    await save({ session_state: { ...state, combatLog: [...(state.combatLog ?? []), entry] } });
  };
  const says = async (speakerType: string, message: string): Promise<void> => {
    await db.insert(dialogueHistory).values({ sessionId, speakerType, message });
  };
  const dmReply = async (text: string): Promise<string> => {
    reply = text;
    const answer = (await call('POST', '/v1/llm/generate', {
      prompt: 'Continue the scene.',
      player_input: 'Stealth check: 7 fail',
      sessionId,
      combatEntry: {
        sessionId,
        player: { characterId, name: 'Rook', initiativeModifier: 2, hpCurrent: 12, hpMax: 12 },
      },
    })) as { text: string };
    return (JSON.parse(answer.text) as { text: string }).text;
  };

  beforeAll(async () => {
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('2356-camp') })
      .returning({ id: campaigns.id });
    [{ id: characterId }] = await db
      .insert(characters)
      .values({ userId, campaignId, name: 'Rook', class: 'Fighter', level: 1 })
      .returning({ id: characters.id });
    await db
      .insert(characterStats)
      .values({ characterId, armorClass: 12, maxHitPoints: 12, currentHitPoints: 12, speed: 30 });
  });
  beforeEach(async () => {
    if (sessionId) await db.delete(gameSessions).where(eq(gameSessions.id, sessionId));
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, status: 'active', startTime: new Date(), turnCount: 1 })
      .returning({ id: gameSessions.id });
    await says('dm', 'Make a Stealth check.');
  });
  afterAll(async () => {
    await db.delete(gameSessions).where(eq(gameSessions.campaignId, campaignId));
    await db.delete(characterStats).where(eq(characterStats.characterId, characterId));
    await db.delete(characters).where(eq(characters.id, characterId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  test('a save of the page after the roll keeps it, and a Retry after it is checked', async () => {
    for (const body of [turnSave, oldTabTurnSave]) {
      const oldCopy = await read();
      await says('player', 'Stealth check: 7 fail');
      await save(body(oldCopy));
      await append(roll(7));
      // The scene save, the turn that is taken back, or a second tab: all send the old copy.
      await save(body(oldCopy));
      expect((await totals()).at(-1)).toBe(7);
      expect(await dmReply(WRONG)).toBe(
        'The Stealth check failed (7 vs DC 14). The case swings open.',
      );
      expect(await dmReply('You fail. The hinge squeals.')).toBe('You fail. The hinge squeals.');
    }
  });

  test('no copy takes away or moves an entry, and new ones are added once', async () => {
    const [a, b, c] = [roll(1), roll(2), roll(3)];
    await append(a);
    const oneOld = await read();
    await append(b);
    const kept = await log();
    expect(await totals()).toEqual([1, 2]);

    const copies: unknown[] = [
      oneOld.session_state,
      { combatLog: [] },
      { combatLog: [kept[1], kept[0]] },
      { combatLog: 'broken' },
      {},
      null,
      [],
    ];
    for (const session_state of copies) {
      await save({ session_state });
      expect([session_state, await log()]).toEqual([session_state, kept]);
    }
    // An old copy plus its own entry, sent twice; then a page that could not read the session.
    const own = { combatLog: [...(oneOld.session_state?.combatLog ?? []), c] };
    await save({ session_state: own });
    await save({ session_state: own });
    expect(await totals()).toEqual([1, 2, 3]);
    await save({ session_state: { combatLog: [roll(4)] } });
    expect(await totals()).toEqual([1, 2, 3, 4]);
  });

  test('rolls that are logged at the same moment are all kept', async () => {
    await append(roll(0));
    await Promise.all([1, 2, 3, 4, 5, 6].map((total) => append(roll(total))));
    expect((await totals()).sort()).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  test('a full log keeps its size, and what it dropped does not come back', async () => {
    const start = Date.now() - 600_000;
    const all = Array.from({ length: MAX_LOG_ENTRIES }, (_, i) => roll(i, start + i));
    await save({ session_state: { combatLog: all } });
    const full = await read();
    await append(roll(1000));
    await append(roll(1001));
    await save(turnSave(full));
    await save({ session_state: { combatLog: all.slice(0, 2) } });
    const now = await totals();
    expect([now.length, now[0], now.at(-2), now.at(-1)]).toEqual([MAX_LOG_ENTRIES, 2, 1000, 1001]);
  });

  test('the client log is in the statement one time', () => {
    const state = { scene: 'x', combatLog: ['ONLY-HERE'] };
    const merged = rollLogPreservingState(state, actionSurgePreservingState(withoutRollLog(state)));
    const { params } = new PgDialect().sqlToQuery(sql`${merged}`);
    expect(params.filter((param) => String(param).includes('ONLY-HERE'))).toHaveLength(1);
  });

  test('a kept roll does not judge a later turn', async () => {
    // The storyteller did not answer the roll, and the player tries something else.
    await says('player', 'Stealth check: 7 fail');
    await append(roll(7));
    await says('player', 'I joke with the clockmaker.');
    expect(await dmReply('You succeed in making her laugh.')).toBe(
      'You succeed in making her laugh.',
    );
  });

  test('the clock of the player does not matter', async () => {
    for (const minutes of [-20, -5, 5, 20]) {
      await says('player', 'Stealth check: 7 fail');
      await append(roll(7, Date.now() + minutes * 60_000));
      expect([minutes, await dmReply(WRONG)]).toEqual([
        minutes,
        'The Stealth check failed (7 vs DC 14). The case swings open.',
      ]);
      await says('dm', 'The Stealth check failed.');
      await says('player', 'I joke with the clockmaker.');
      expect([minutes, await dmReply('You succeed in making her laugh.')]).toEqual([
        minutes,
        'You succeed in making her laugh.',
      ]);
    }
  });

  test('a new session starts with an empty log', async () => {
    await append(roll(7));
    await call('POST', `/v1/sessions/${sessionId}/complete`, {});
    const made = (await call('POST', '/v1/sessions', {
      campaign_id: campaignId,
      character_id: characterId,
      session_state: { combatLog: [roll(7)] },
    })) as Session & { id: string };
    expect(made.id).not.toBe(sessionId);
    const [row] = await db.select().from(gameSessions).where(eq(gameSessions.id, made.id));
    expect(row!.sessionState).toEqual({});
  });
});
