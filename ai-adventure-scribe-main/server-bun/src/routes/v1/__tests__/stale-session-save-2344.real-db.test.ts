/**
 * #2344: the page saves each turn with its old copy of the session. That save must not bring back a
 * fight that was won or declined, and must not erase the ending of a one-shot. Real routes, real
 * database; only the sign-in and the model are replaced.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, test } from 'bun:test';
import { eq, sql, type SQL } from 'drizzle-orm';

import {
  campaigns,
  characterEquipment,
  characterStats,
  characters,
  combatEncounters,
  combatParticipantStatus,
  dialogueHistory,
  experienceEvents,
  gameSessions,
  npcs,
} from '../../../../../db/schema/index';
import { isFinishedOneShotSession } from '../../../../../shared/one-shot-completion';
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

const userId = testId('2344-user');
let reply = '{}';
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId, email: 'x@example.test', plan: 'free' },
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
    generate: async () => ({ text: reply, provider: 'openrouter', model: 'test/model' }),
  },
}));

const load = <T>(loader: () => Promise<T>): Promise<T> => importWithRealDb(loader);
const { createRequestPipelineApp } = await load(() => import('../../../http-pipeline.js'));
const { llmRoutes } = await load(() => import('../llm.js'));
const { sessionsRoutes } = await load(() => import('../sessions.js'));
const { createCombatEntryRoutes } = await load(() => import('../combat/entry.js'));
const { intentRoutes } = await load(() => import('../combat/intents.js'));
const { combatEntryGateDeps } = await load(
  () => import('../../../services/combat/combat-entry-gate-deps.js'),
);
const pendingEntry = await load(() => import('../../../services/combat/pending-combat-entry.js'));
const { combatTurnFlagsPreservingState } = await load(
  () => import('../../../services/combat/combat-turn-flags.js'),
);
const { attackBudgetPreservingState } = await load(
  () => import('../../../services/combat/attack-budget-service.js'),
);
const { actionSurgePreservingState } = await load(
  () => import('../../../services/combat/combat-turn-resources.js'),
);
const { ammunitionPreservingSessionState } = await load(
  () => import('../../../services/combat/ammunition.js'),
);
const { trackerPreservingState } = await load(
  () => import('../../../services/dm/story-tracker.js'),
);
const { pendingEndingXpPreservingState } = await load(
  () => import('../../../services/dm/story-xp.js'),
);
const { storyMapRollPlacePreservingState } = await load(
  () => import('../../../services/story-map/story-map-roll-place.js'),
);
const { Elysia } = await import('elysia');

const FOE = 'Dutch Pellam';
const envelope = (extra: Record<string, unknown> = {}): string =>
  JSON.stringify({
    text: 'The kitchen is quiet again.',
    narration_segments: [],
    roll_requests: [],
    combat_transition: 'none',
    scene_spec: null,
    map_actions: [],
    handout_actions: [],
    combatants: [],
    combat_actions: [],
    ...extra,
  });
const fightEnvelope = envelope({
  text: 'Dutch Pellam raises his cleaver.',
  combat_transition: 'start',
  scene_spec: {
    environment: 'tavern',
    size: 'medium',
    sceneDescription: 'A steamy kitchen; Dutch Pellam blocks the pass.',
    enemyPlacement: 'guarding',
  },
  combatants: [{ name: FOE, count: 1 }],
});

describeWithDb('an old copy of the session does not undo the server (#2344)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  let campaignId: string;
  let characterId: string;
  let sessionId: string;

  const app = hasRealDb
    ? createRequestPipelineApp()
        .use(llmRoutes)
        .use(sessionsRoutes)
        .use(
          new Elysia({ prefix: '/v1/combat' })
            .use(
              createCombatEntryRoutes({
                combatEntryGateDeps: {
                  ...combatEntryGateDeps,
                  createTacticalCombatMap: async () => undefined,
                  publishCombatState: async () => undefined,
                },
              }),
            )
            .use(intentRoutes),
        )
    : null;

  const call = async (
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: Record<string, unknown> }> => {
    const response = await app!.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const readSession = async (): Promise<Record<string, unknown>> => {
    const answer = await call('GET', `/v1/sessions/${sessionId}`);
    expect(answer.status).toBe(200);
    return answer.body;
  };
  const save = async (body: Record<string, unknown>): Promise<void> => {
    expect((await call('PATCH', `/v1/sessions/${sessionId}`, body)).status).toBe(200);
  };
  const storedState = async (): Promise<Record<string, unknown>> =>
    (await readSession()).session_state as Record<string, unknown>;

  const player = () => ({
    characterId,
    name: 'Rook',
    initiativeModifier: 2,
    hpCurrent: 12,
    hpMax: 12,
  });
  const dmTurn = async (
    playerInput: string,
    text = envelope(),
    dmReply?: { messageId: string; inCombat: boolean; narrationGated: boolean },
  ): Promise<Record<string, unknown>> => {
    reply = text;
    await db
      .insert(dialogueHistory)
      .values({ sessionId, speakerType: 'player', message: playerInput });
    const answer = await call('POST', '/v1/llm/generate', {
      prompt: 'Continue the scene.',
      player_input: playerInput,
      sessionId,
      combatEntry: { sessionId, player: player() },
      dmReply,
    });
    expect(answer.status).toBe(200);
    return JSON.parse(answer.body.text as string) as Record<string, unknown>;
  };
  const offerOnTheTable = async (): Promise<unknown> =>
    (await call('GET', `/v1/combat/sessions/${sessionId}/active`)).body.combatEntryPending ?? null;
  const offerFight = async (): Promise<Record<string, unknown>> => {
    expect((await dmTurn(`I attack ${FOE}.`, fightEnvelope)).combat_entry_pending).toBeDefined();
    // The page read the session while the offer was open; this is the old copy.
    const oldCopy = await readSession();
    expect(oldCopy.session_state).toHaveProperty('combatEntryPending');
    return oldCopy;
  };
  const engineLines = async (text: string): Promise<number> =>
    (
      await db
        .select({ message: dialogueHistory.message })
        .from(dialogueHistory)
        .where(eq(dialogueHistory.sessionId, sessionId))
    ).filter((row) => row.message === text).length;

  beforeAll(async () => {
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('2344-camp'), campaignLength: 'one-shot' })
      .returning({ id: campaigns.id });
    [{ id: characterId }] = await db
      .insert(characters)
      .values({ userId, campaignId, name: 'Rook', class: 'Fighter', level: 1 })
      .returning({ id: characters.id });
    await db.insert(characterStats).values({
      characterId,
      strength: 16,
      dexterity: 14,
      armorClass: 12,
      maxHitPoints: 12,
      currentHitPoints: 12,
      speed: 30,
    });
    await db.insert(npcs).values({ campaignId, name: FOE });
    await db
      .insert(characterEquipment)
      .values({ characterId, itemName: 'Longsword', itemType: 'weapon', equipped: true });
  });
  beforeEach(async () => {
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
  });
  afterEach(async () => {
    pendingEntry.setPendingEntryClockForTests(() => Date.now());
    await pendingEntry.resetPendingCombatEntries();
    await db.delete(experienceEvents).where(eq(experienceEvents.characterId, characterId));
    await db.delete(gameSessions).where(eq(gameSessions.id, sessionId));
  });
  afterAll(async () => {
    if (!hasRealDb) return;
    await db.delete(characters).where(eq(characters.id, characterId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  test('a won fight stays won: no offer, no "moment passed" line, no second XP', async () => {
    const oldCopy = await offerFight();
    const entered = await call('POST', `/v1/combat/sessions/${sessionId}/enter`, {
      fromPending: true,
      player: player(),
      playerInitiativeRoll: 20,
    });
    expect(entered.status).toBe(201);
    const { encounter, first_action: first } = entered.body as {
      encounter: { id: string };
      first_action: {
        combat_action: { actor_id: string; target_ids: string[]; weapon_id: string };
      };
    };
    const action = first.combat_action;
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: 1 })
      .where(eq(combatParticipantStatus.participantId, action.target_ids[0]!));
    const hit = await call('POST', `/v1/combat/${encounter.id}/intent`, {
      source: 'dm',
      intent: {
        type: 'attack',
        actorId: action.actor_id,
        targetId: action.target_ids[0],
        weaponId: action.weapon_id,
        d20: 19,
      },
    });
    expect(hit.status).toBe(200);
    const encounters = () =>
      db.select().from(combatEncounters).where(eq(combatEncounters.sessionId, sessionId));
    const awards = () =>
      db
        .select({ xp: experienceEvents.xpGained })
        .from(experienceEvents)
        .where(eq(experienceEvents.characterId, characterId));
    expect(await encounters()).toMatchObject([{ status: 'completed' }]);
    const paid = await awards();
    expect(paid).toHaveLength(1);

    await save(oldTabTurnSave(oldCopy));
    expect(await storedState()).not.toHaveProperty('combatEntryPending');
    expect(await offerOnTheTable()).toBeNull();

    // The false line came on the first turn after the 90 s of the offer.
    pendingEntry.setPendingEntryClockForTests(
      () => Date.now() + pendingEntry.PENDING_ENTRY_TTL_MS + 1_000,
    );
    const next = await dmTurn('I look around the kitchen.');
    expect(next.combat_entry_pending).toBeUndefined();
    expect(await offerOnTheTable()).toBeNull();
    expect(await engineLines(pendingEntry.PENDING_ENTRY_EXPIRED_LINE)).toBe(0);
    // Nothing is left to accept, so there is no second fight and no second award.
    const again = await call('POST', `/v1/combat/sessions/${sessionId}/enter`, {
      fromPending: true,
      player: player(),
      playerInitiativeRoll: 20,
    });
    expect(again.status).not.toBe(201);
    expect(await encounters()).toHaveLength(1);
    expect(await awards()).toEqual(paid);
  });

  test('a declined fight stays declined', async () => {
    const oldCopy = await offerFight();
    const no = await call('DELETE', `/v1/combat/sessions/${sessionId}/pending`);
    expect(no.body.cleared).toBe(true);
    const declined = (await storedState()).combatEntryDeclined;
    expect(declined).toMatchObject({ actorKeys: [FOE.toLowerCase()] });

    await save(oldTabTurnSave(oldCopy));
    const after = await storedState();
    expect(after).not.toHaveProperty('combatEntryPending');
    expect(after.combatEntryDeclined).toEqual(declined);
    expect(await offerOnTheTable()).toBeNull();
  });

  test('an open offer survives a save from before the offer', async () => {
    const oldCopy = await readSession();
    await offerFight();
    const open = (await storedState()).combatEntryPending;
    await save(oldTabTurnSave(oldCopy));
    expect((await storedState()).combatEntryPending).toEqual(open);
    expect(await offerOnTheTable()).toMatchObject({ combatants: [{ name: FOE }] });
  });

  /** Every key a wrapper keeps, with a stored value that passes its shape test. */
  const wrappers: Array<[string, (incoming: SQL) => SQL, Record<string, unknown>]> = [
    [
      'offer',
      (state) => pendingEntry.enginePreservingSessionState(state),
      {
        combatEntryPending: { actorKey: 'a', proposedAt: 1 },
        combatEntryDeclined: { actorKeys: ['b'] },
      },
    ],
    [
      'turn flags',
      (state) => combatTurnFlagsPreservingState(state),
      Object.fromEntries(
        [
          'hiddenParticipants',
          'sneakAttackSpent',
          'colossusSlayerSpent',
          'raging',
          'lightAttack',
          'recklessAttack',
          'firstAttackTurn',
          'mookRoundAttacks',
          'spellsThisTurn',
          'nextAttackMarks',
        ].map((key) => [key, { stored: true }]),
      ),
    ],
    [
      'attack budget',
      (state) => attackBudgetPreservingState(state),
      { attackActionBudget: { stored: true } },
    ],
    [
      'ammunition',
      (state) => ammunitionPreservingSessionState(state),
      { ammunition_spent: [{ stored: true }] },
    ],
    ['tracker', (state) => trackerPreservingState(state), { tracker: { lastMessageId: 'stored' } }],
    [
      'ending XP',
      (state) => pendingEndingXpPreservingState(state),
      { pendingEndingXp: { characterId: 'c', awards: [{ amount: 5, reason: 'stored' }] } },
    ],
    [
      'roll place',
      (state) => storyMapRollPlacePreservingState(state),
      { storyMapRollPlace: { messageId: 'm', place: 'stored' } },
    ],
  ];
  const surge = { actionSurgeArmed: { encounterId: 'e', participantId: 'p', round: 1 } };
  const allStored = Object.assign({}, surge, ...wrappers.map(([, , kept]) => kept)) as Record<
    string,
    unknown
  >;

  test('each engine key is kept or stripped, whichever wrapper stands outside which', async () => {
    const client = {
      combatLog: ['client'],
      ...Object.fromEntries(Object.keys(allStored).map((key) => [key, { old: 'copy' }])),
    };
    const merge = async (
      stored: Record<string, unknown>,
      order: Array<(state: SQL) => SQL>,
    ): Promise<unknown> => {
      await db
        .update(gameSessions)
        .set({ sessionState: stored })
        .where(eq(gameSessions.id, sessionId));
      const merged = order.reduce((state, wrap) => wrap(state), actionSurgePreservingState(client));
      const [row] = await db
        .select({ merged: sql`${merged}` })
        .from(gameSessions)
        .where(eq(gameSessions.id, sessionId));
      return row!.merged;
    };
    for (const [outerName, outer] of wrappers) {
      for (const [innerName, inner] of wrappers) {
        if (outer === inner) continue;
        const rest = wrappers.map(([, wrap]) => wrap).filter((w) => w !== outer && w !== inner);
        const name = `${outerName} outside ${innerName}`;
        const order = [...rest, inner, outer];
        expect([name, await merge({}, order)]).toEqual([name, { combatLog: ['client'] }]);
        expect([name, await merge(allStored, order)]).toEqual([
          name,
          { combatLog: ['client'], ...allStored },
        ]);
      }
    }
  });

  test('the real save strips every engine key that is gone, and keeps every one that is stored', async () => {
    const oldCopy = { ...(await readSession()), session_state: { combatLog: [1], ...allStored } };
    await save(oldTabTurnSave(oldCopy));
    expect(await storedState()).toEqual({ combatLog: [1] });

    await db
      .update(gameSessions)
      .set({ sessionState: allStored })
      .where(eq(gameSessions.id, sessionId));
    await save(oldTabTurnSave({ ...oldCopy, session_state: { combatLog: [2] } }));
    expect(await storedState()).toEqual({ combatLog: [2], ...allStored });
  });

  test('a finished one-shot stays finished after the save of its last turn', async () => {
    const oldCopy = await readSession();
    expect(oldCopy.summary).toBeNull();
    const ending = 'Rook closed the kitchen for good.';
    await dmTurn('I lock the door behind me.', envelope({ campaign_ending: { summary: ending } }), {
      messageId: crypto.randomUUID(),
      inCombat: false,
      narrationGated: false,
    });

    for (const body of [oldTabTurnSave(oldCopy), turnSave(oldCopy)]) {
      await save(body);
      // What the page reads on a reload to choose the end screen (`fetchSessionCompletionState`).
      const { body: context } = await call('GET', `/v1/sessions/${sessionId}/context`);
      const campaign = context.campaign as { campaignLength: string };
      expect(context.summary).toBe(ending);
      expect(
        isFinishedOneShotSession({
          status: context.status as string,
          campaignLength: campaign.campaignLength,
          summary: context.summary as string,
        }),
      ).toBe(true);
    }
  });

  test('a summary written on purpose is stored, and End session stays without one', async () => {
    await save({ summary: 'The first evening.' });
    expect((await readSession()).summary).toBe('The first evening.');
    await save({ summary: null });
    await save({ summary: '  ' });
    expect((await readSession()).summary).toBe('The first evening.');
    await save({ summary: 'The second evening.' });
    expect((await readSession()).summary).toBe('The second evening.');

    await call('POST', `/v1/sessions/${sessionId}/complete`, {});
    const ended = await readSession();
    expect([ended.status, ended.summary]).toEqual(['completed', null]);
    // A tab that is still open cannot turn a session that was ended by hand into a finished story.
    await save({ summary: 'An old copy.' });
    expect((await readSession()).summary).toBeNull();
  });
});
