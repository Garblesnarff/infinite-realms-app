/**
 * #913 — a pending combat entry must seat on confirm, must not be proposed
 * again for the same actors, and must be visible on the GET the open tab polls.
 *
 * The DM turn goes through the real `POST /v1/llm/generate` route (provider
 * stubbed). Confirm goes through the real `POST /v1/combat/sessions/:id/enter`.
 * The poll is the real `GET /v1/combat/sessions/:id/active`. Encounter rows are
 * the real `combat_encounters` insert `seatCombatEntry` performs. Map creation
 * and combat-state publication are stubbed, as in
 * `combat-entry-headless.real-db.test.ts`.
 *
 * Producers: the DM envelope is the `dmEnvelope` shape from
 * `llm-generate-combat-entry.test.ts` with `combat_transition: "start"` and the
 * combatant `applyCombatEntryGate` names. The confirm player is the
 * `headlessEntryEnterBody.player` shape (`buildCombatEntryPlayer`).
 */
import { afterAll, beforeAll, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { and, asc, eq, like, sql } from 'drizzle-orm';

import {
  dmReplyRecords,
  campaigns,
  characterStats,
  characterSpellSlots,
  characters,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  dialogueHistory,
  gameSessions,
  characterEquipment,
  npcs,
} from '../../../../../db/schema/index';
import {
  COMBAT_ENTRY_DECLINED_CONTEXT,
  combatEntryDeclinedLine,
} from '../../../../../shared/combat-entry-declined-line';
import {
  COMBAT_INTENT_NO_EVENT_CONTEXT,
  COMBAT_INTENT_NO_EVENT_LINE,
} from '../../../../../shared/combat-intent-no-event-line';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  realDbUrl,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

const DEDICATED_REAL_DB_HOST = '127.0.0.1';
const DEDICATED_REAL_DB_PORT = '55432';
const FIXTURE_OWNER_PREFIX = 'combat-entry-pending-user-';

function assertSafeDatabase(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(
      '[combat-entry-pending] refusing real-DB fixtures: invalid URL; use the dedicated Postgres at 127.0.0.1:55432',
    );
  }
  const isPostgres = parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:';
  if (
    !isPostgres ||
    parsed.hostname !== DEDICATED_REAL_DB_HOST ||
    parsed.port !== DEDICATED_REAL_DB_PORT
  ) {
    throw new Error(
      '[combat-entry-pending] refusing real-DB fixtures; use the dedicated Postgres at 127.0.0.1:55432',
    );
  }
}

if (hasRealDb) assertSafeDatabase(realDbUrl);
if (hasRealDb) process.env.DATABASE_URL = realDbUrl;

process.env.PORT ??= '8894';
process.env.CORS_ORIGIN ??= 'http://localhost:8891';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';
process.env.NODE_ENV ??= 'test';
process.env.RATE_LIMIT_LLM_IP_FREE = '10000';
process.env.RATE_LIMIT_LLM_IP_PRO = '10000';
process.env.RATE_LIMIT_LLM_IP_ENTERPRISE = '10000';
process.env.RATE_LIMIT_LLM_USER_FREE = '10000';
process.env.RATE_LIMIT_LLM_USER_PRO = '10000';
process.env.RATE_LIMIT_LLM_USER_ENTERPRISE = '10000';

if (!hasRealDb) {
  console.warn(
    '[combat-entry-pending] SKIPPED: set TEST_DATABASE_URL to the dedicated Postgres at 127.0.0.1:55432 to run this suite.',
  );
}

const userId = testId(FIXTURE_OWNER_PREFIX);
let generatedResult: { text: string; provider: string; model: string } = {
  text: '{}',
  provider: 'openrouter',
  model: 'test/model',
};

mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId, email: 'pending-entry@example.test', plan: 'free' },
    error: null,
  }),
}));
mock.module('../../../services/ai-usage-service.js', () => ({
  AIUsageService: {
    checkQuotaAndConsume: async () => ({
      allowed: true,
      remaining: 99,
      resetAt: new Date(Date.now() + 60_000),
    }),
    recordProviderUsage: async () => {},
    deleteUsageRows: async () => ({ deleted: 0 }),
  },
}));
mock.module('../../../services/llm-provider-service.js', () => ({
  LLMProviderService: {
    generate: async () => generatedResult,
  },
}));

const { createRequestPipelineApp } = await importWithRealDb(
  () => import('../../../http-pipeline.js'),
);
const { logger } = await importWithRealDb(() => import('../../../lib/logger.js'));
const { llmRoutes } = await importWithRealDb(() => import('../llm.js'));
const { createCombatEntryRoutes } = await importWithRealDb(() => import('../combat/entry.js'));
const { intentRoutes } = await importWithRealDb(() => import('../combat/intents.js'));
const { combatEntryGateDeps } = await importWithRealDb(
  () => import('../../../services/combat/combat-entry-gate-deps.js'),
);
const {
  persistFallbackDmReply,
  postgresDmReplyRecordStore,
  scheduleDmReplyWatchdog,
  dmReplyRowExists,
} = await importWithRealDb(() => import('../../../services/dm/dm-reply-persistence.js'));
const { Elysia } = await import('elysia');
const {
  liftCombatEntryDecline,
  readDeclinedCombatEntryActorKeys,
  recordCombatEntryDecline,
  resetPendingCombatEntries,
} = await importWithRealDb(() => import('../../../services/combat/pending-combat-entry.js'));

const dmText = (): string =>
  JSON.stringify({
    text: 'Balthazar raises his cleaver as you lunge.',
    narration_segments: [],
    roll_requests: [
      {
        type: 'initiative',
        formula: '1d20+2',
        purpose: 'Initiative',
        dc: null,
        ac: null,
        advantage: false,
        disadvantage: false,
      },
    ],
    combat_transition: 'start',
    scene_spec: {
      environment: 'tavern',
      size: 'medium',
      sceneDescription: 'A steamy kitchen; Balthazar blocks the pass with a cleaver in hand.',
      enemyPlacement: 'guarding',
    },
    map_actions: [],
    handout_actions: [],
    combatants: [{ name: 'Head Chef Balthazar', count: 1 }],
    combat_actions: [],
  });

describeWithDb('pending combat entry seats, dedupes, and is polled (#913)', () => {
  const database = hasRealDb ? realDb() : (null as never);
  const sessionId = '11111111-2222-4333-8444-555555555913';
  const heldSessionId = crypto.randomUUID();
  const characterId = '99999999-8888-4777-8666-555555555913';
  let campaignId = '';
  let dropHeldWrite = false;

  const player = {
    characterId,
    name: 'Rook',
    initiativeModifier: 2,
    hpCurrent: 12,
    hpMax: 12,
  };

  const app = hasRealDb
    ? createRequestPipelineApp()
        .use(llmRoutes)
        .use(
          new Elysia({ prefix: '/v1/combat' })
            .use(
              createCombatEntryRoutes({
                combatEntryGateDeps: {
                  ...combatEntryGateDeps,
                  // #1416: when set, seating's held-reply write is lost, as in the 03:16:07Z case.
                  persistHeldDmReply: (reply) =>
                    dropHeldWrite
                      ? Promise.resolve(undefined)
                      : combatEntryGateDeps.persistHeldDmReply!(reply),
                  createTacticalCombatMap: async () => undefined,
                  publishCombatState: async () => undefined,
                },
              }),
            )
            .use(intentRoutes),
        )
    : null;

  const generate = async (
    playerInput = 'Continue the scene.',
  ): Promise<Record<string, unknown>> => {
    generatedResult = { text: dmText(), provider: 'openrouter', model: 'test/model' };
    const response = await app!.handle(
      new Request('http://localhost/v1/llm/generate', {
        method: 'POST',
        headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
        body: JSON.stringify({
          prompt: 'Continue the scene.',
          player_input: playerInput,
          sessionId,
          combatEntry: { sessionId, player },
        }),
      }),
    );
    const body = (await response.json()) as { text?: string; error?: string };
    if (response.status !== 200 || typeof body.text !== 'string') {
      throw new Error(`generate failed ${response.status} ${JSON.stringify(body)}`);
    }
    return JSON.parse(body.text) as Record<string, unknown>;
  };

  const active = async (targetSession = sessionId): Promise<Record<string, unknown>> => {
    const response = await app!.handle(
      new Request(`http://localhost/v1/combat/sessions/${targetSession}/active`, {
        headers: { authorization: 'Bearer test' },
      }),
    );
    expect(response.status).toBe(200);
    return (await response.json()) as Record<string, unknown>;
  };

  // #1390: the same generate, but with the client's reserved dmReply id, so
  // the persistence block runs and the reply is held as `roll_requests`.
  const generateWithDmReply = async (
    messageId: string,
    targetSessionId = sessionId,
    playerInput = 'Continue the scene.',
    providerText = dmText(),
    narrationGated?: boolean,
  ): Promise<Record<string, unknown>> => {
    generatedResult = { text: providerText, provider: 'openrouter', model: 'test/model' };
    const response = await app!.handle(
      new Request('http://localhost/v1/llm/generate', {
        method: 'POST',
        headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
        body: JSON.stringify({
          prompt: 'Continue the scene.',
          player_input: playerInput,
          sessionId: targetSessionId,
          combatEntry: { sessionId: targetSessionId, player },
          dmReply: { messageId, inCombat: false, narrationGated },
        }),
      }),
    );
    const body = (await response.json()) as {
      text?: string;
      error?: string;
      dmReplyPersisted?: boolean;
    };
    if (response.status !== 200 || typeof body.text !== 'string') {
      throw new Error(`generate failed ${response.status} ${JSON.stringify(body)}`);
    }
    return {
      ...(JSON.parse(body.text) as Record<string, unknown>),
      dmReplyPersisted: body.dmReplyPersisted,
    };
  };

  const enter = async (
    targetSessionId = sessionId,
    playerInitiativeRoll = 14,
  ): Promise<{ status: number; payload: Record<string, unknown> }> => {
    const response = await app!.handle(
      new Request(`http://localhost/v1/combat/sessions/${targetSessionId}/enter`, {
        method: 'POST',
        headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
        body: JSON.stringify({
          fromPending: true,
          player,
          playerInitiativeRoll,
        }),
      }),
    );
    const payload = (await response.json()) as Record<string, unknown>;
    return { status: response.status, payload };
  };

  const historyRows = async (
    targetSessionId = sessionId,
  ): Promise<
    Array<{
      id: string;
      speakerType: string | null;
      message: string | null;
      context: unknown;
      createdAtText: string;
    }>
  > => {
    const rows = await database
      .select({
        id: dialogueHistory.id,
        speakerType: dialogueHistory.speakerType,
        message: dialogueHistory.message,
        context: dialogueHistory.context,
        // Microsecond text, not the millisecond Date: two sequential writes
        // in one seating must order deterministically.
        createdAtText: sql<string>`${dialogueHistory.createdAt}::text`,
      })
      .from(dialogueHistory)
      .where(eq(dialogueHistory.sessionId, targetSessionId))
      .orderBy(asc(dialogueHistory.createdAt));
    return rows as Array<{
      id: string;
      speakerType: string | null;
      message: string | null;
      context: unknown;
      createdAtText: string;
    }>;
  };

  beforeEach(async () => {
    await resetPendingCombatEntries();
    await database.delete(combatEncounters).where(eq(combatEncounters.sessionId, sessionId));
    // The foes of an earlier case can hit the one shared hero, and two hits of 6 drop it.
    await database
      .update(characterStats)
      .set({
        currentHitPoints: 12,
        isConscious: true,
        deathSavesSuccesses: 0,
        deathSavesFailures: 0,
      })
      .where(eq(characterStats.characterId, characterId));
  });

  beforeAll(async () => {
    await database.delete(gameSessions).where(eq(gameSessions.id, sessionId));
    await database.delete(characters).where(eq(characters.id, characterId));
    await database.delete(characters).where(like(characters.userId, `${FIXTURE_OWNER_PREFIX}%`));
    await database.delete(campaigns).where(like(campaigns.userId, `${FIXTURE_OWNER_PREFIX}%`));
    [{ id: campaignId }] = await database
      .insert(campaigns)
      .values({ userId, name: testId('combat-entry-pending-campaign') })
      .returning({ id: campaigns.id });
    await database.insert(characters).values({
      id: characterId,
      userId,
      campaignId,
      name: 'Rook',
      class: 'Fighter',
      level: 1,
    });
    await database.insert(characterStats).values({
      characterId,
      strength: 14,
      dexterity: 14,
      armorClass: 12,
      maxHitPoints: 12,
      currentHitPoints: 12,
      speed: 30,
    });
    await database.insert(npcs).values({ campaignId, name: 'Dutch Pellam' });
    await database.insert(characterEquipment).values([
      { characterId, itemName: 'Javelin', itemType: 'weapon', equipped: true },
      { characterId, itemName: 'Longsword', itemType: 'weapon', equipped: false },
    ]);
    await database.insert(gameSessions).values({
      id: sessionId,
      campaignId,
      characterId,
      sessionNumber: 1,
      status: 'active',
      summary: 'Pending combat entry test session.',
    });
    await database.insert(gameSessions).values({
      id: heldSessionId,
      campaignId,
      characterId,
      sessionNumber: 2,
      status: 'active',
      summary: 'Isolated held combat entry test session.',
    });
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    try {
      await database.delete(gameSessions).where(eq(gameSessions.id, heldSessionId));
      await database.delete(gameSessions).where(eq(gameSessions.id, sessionId));
      await database.delete(characters).where(eq(characters.id, characterId));
      if (campaignId) await database.delete(campaigns).where(eq(campaigns.id, campaignId));
    } finally {
      await closeRealDb();
    }
  });

  const noEventEnvelope = (text: string): string =>
    JSON.stringify({
      ...JSON.parse(dmText()),
      text,
      combat_transition: 'none',
      scene_spec: null,
      combatants: [],
      roll_requests: [],
    });

  const observeNoEventGuard = (
    mode?: 'enforce',
  ): {
    logs: () => unknown[];
    restore: () => void;
  } => {
    const previous = process.env.COMBAT_INTENT_NO_EVENT_GUARD;
    if (mode) process.env.COMBAT_INTENT_NO_EVENT_GUARD = mode;
    else delete process.env.COMBAT_INTENT_NO_EVENT_GUARD;
    const info = spyOn(logger, 'info');
    return {
      logs: () =>
        info.mock.calls.flatMap(([entry]) =>
          entry &&
          typeof entry === 'object' &&
          (entry as { msg?: string }).msg === 'COMBAT_INTENT_NO_ENGINE_EVENT'
            ? [entry]
            : [],
        ),
      restore: () => {
        info.mockRestore();
        if (previous === undefined) delete process.env.COMBAT_INTENT_NO_EVENT_GUARD;
        else process.env.COMBAT_INTENT_NO_EVENT_GUARD = previous;
      },
    };
  };

  test.each([
    [
      'I draw my longsword and strike at the warmest fossil in the wall.',
      'The blade bites through. The fossils start to move.',
      'combat_intent',
    ],
    [
      'Press my shield forward and hold the line.',
      'The fossils keep moving. A rib plate splits.',
      'shield_press',
    ],
  ])('#1908 logs and optionally prints a notice for %s', async (input, narration, intentClass) => {
    for (const mode of [undefined, 'enforce'] as const) {
      const guard = observeNoEventGuard(mode);
      const messageId = crypto.randomUUID();
      const existingRows = new Set((await historyRows()).map((row) => row.id));
      try {
        const reply = await generateWithDmReply(
          messageId,
          sessionId,
          input,
          noEventEnvelope(narration),
        );
        expect(reply.text).toBe(narration);
        expect(reply.combat_entry_pending).toBeUndefined();
        expect(guard.logs()).toEqual([
          { msg: 'COMBAT_INTENT_NO_ENGINE_EVENT', sessionId, intentClass },
        ]);
        const newRows = (await historyRows()).filter(
          (row) =>
            !existingRows.has(row.id) &&
            (row.id === messageId || row.message === COMBAT_INTENT_NO_EVENT_LINE),
        );
        expect(newRows.map((row) => [row.speakerType, row.message])).toEqual(
          mode === 'enforce'
            ? [
                ['dm', narration],
                ['system', COMBAT_INTENT_NO_EVENT_LINE],
              ]
            : [['dm', narration]],
        );
        if (mode === 'enforce')
          expect(newRows[1]?.context).toMatchObject(COMBAT_INTENT_NO_EVENT_CONTEXT);
      } finally {
        guard.restore();
      }
    }
  });

  test.each(['opening', 'roll', 'active', 'self-harm', 'exploration'] as const)(
    '#1908 does not log or print a notice on the %s control',
    async (control) => {
      const attack = 'I strike at the warmest fossil in the wall.';
      const input =
        control === 'self-harm'
          ? 'I stab myself with my dagger.'
          : control === 'exploration'
            ? 'I climb the ladder.'
            : attack;
      if (control === 'active') {
        await generate();
        expect((await enter()).status).toBe(201);
      }
      const prose = noEventEnvelope('The scene continues.');
      const providerText =
        control === 'opening'
          ? dmText()
          : control === 'roll'
            ? JSON.stringify({
                ...JSON.parse(prose),
                roll_requests: [
                  { type: 'check', formula: '1d20', purpose: 'Strength check', dc: 12 },
                ],
              })
            : prose;
      const countNotices = async (): Promise<number> =>
        (await historyRows()).filter((row) => row.message === COMBAT_INTENT_NO_EVENT_LINE).length;
      const before = await countNotices();
      const guard = observeNoEventGuard('enforce');
      try {
        const reply = await generateWithDmReply(
          crypto.randomUUID(),
          sessionId,
          input,
          providerText,
        );
        if (control === 'opening') expect(reply.combat_entry_pending).toBeDefined();
        if (control === 'roll') expect(reply.roll_requests).toHaveLength(1);
        expect(guard.logs()).toEqual([]);
        expect(await countNotices()).toBe(before);
      } finally {
        guard.restore();
      }
    },
  );

  test('#1908 logs a held reply without leaving an orphan system line', async () => {
    const guard = observeNoEventGuard('enforce');
    const before = await historyRows();
    try {
      const reply = await generateWithDmReply(
        crypto.randomUUID(),
        sessionId,
        'I strike at the warmest fossil in the wall.',
        noEventEnvelope('The creature wounds you.'),
      );
      expect(reply.dmReplyPersisted).toBe(false);
      expect(guard.logs()).toHaveLength(1);
      expect(await historyRows()).toEqual(before);
    } finally {
      guard.restore();
    }
  });

  test('the pending entry is in the GET the tab polls', async () => {
    await generate();
    const body = await active();
    expect(body.combatEntryPending).toMatchObject({
      combatants: [{ name: 'Head Chef Balthazar', count: 1 }],
    });
  });

  test('#1873: a line aimed at the hero opens no fight, though the DM asked for initiative', async () => {
    const reply = await generate('I draw my dagger and plunge it into my own heart.');
    expect(reply.combat_entry_pending).toBeUndefined();
    expect(reply.combat_transition).toBe('none');
    expect(reply.roll_requests).toEqual([]);
    const body = await active();
    expect(body.combatEntryPending ?? null).toBeNull();
  });

  test('a second entry envelope for the same actors is dropped while one is pending', async () => {
    const first = await generate();
    expect(first.combat_entry_pending).toMatchObject({
      combatants: [{ name: 'Head Chef Balthazar', count: 1 }],
    });
    const second = await generate();
    expect(second.combat_entry_pending).toBeUndefined();
    expect(second.combat_transition).toBe('none');
  });

  test('confirm seats one combat_encounters row', async () => {
    await generate();
    const response = await app!.handle(
      new Request(`http://localhost/v1/combat/sessions/${sessionId}/enter`, {
        method: 'POST',
        headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
        body: JSON.stringify({
          fromPending: true,
          player,
          playerInitiativeRoll: 14,
        }),
      }),
    );
    const payload = (await response.json()) as { error?: string; encounter?: { id: string } };
    expect(response.status).toBe(201);
    const rows = await database
      .select({ id: combatEncounters.id, sessionId: combatEncounters.sessionId })
      .from(combatEncounters)
      .where(eq(combatEncounters.sessionId, sessionId));
    expect(rows).toHaveLength(1);
    const encounterId = payload.encounter?.id;
    if (typeof encounterId !== 'string') throw new Error('encounter id missing');
    expect(rows[0]?.id).toBe(encounterId);
  });

  test.each([
    ['I throw a punch at Dutch Pellam.', 'unarmed', 'Unarmed Strike', 'bludgeoning', 3, 19, 14],
    ['I headbutt Dutch Pellam.', 'unarmed', 'Unarmed Strike', 'bludgeoning', 3, 19, 14],
    ['I kick Dutch Pellam.', 'unarmed', 'Unarmed Strike', 'bludgeoning', 3, 20, 14],
    ['I strike Dutch Pellam with my fist.', 'unarmed', 'Unarmed Strike', 'bludgeoning', 3, 19, 14],
    [
      'I deliver an unarmed blow to Dutch Pellam.',
      'unarmed',
      'Unarmed Strike',
      'bludgeoning',
      3,
      19,
      14,
    ],
    ['I attack Dutch Pellam.', 'weapon', 'Javelin', 'piercing', null, 19, 14],
    ['I attack Dutch Pellam with longsword.', 'weapon', 'Longsword', 'slashing', null, 19, 14],
    ['I punch Dutch Pellam.', 'unarmed', 'Unarmed Strike', 'bludgeoning', 1, 20, 8],
  ])(
    '#1710 resolves the opening attack from %s',
    async (input, source, weapon, damageType, damage, d20, strength) => {
      await database
        .update(characterStats)
        .set({ strength })
        .where(eq(characterStats.characterId, characterId));
      // An earlier case readies the longsword. In hand it is the better weapon (#2396).
      await database
        .update(characterEquipment)
        .set({ equipped: false })
        .where(
          and(
            eq(characterEquipment.characterId, characterId),
            eq(characterEquipment.itemName, 'Longsword'),
          ),
        );
      const attackBonus = Math.floor((strength - 10) / 2) + 2;
      const generated = await generate(input);
      expect(generated.combat_entry_pending).toMatchObject({
        declaredAttack: { actorName: 'Dutch Pellam', attackSource: source },
      });

      const { status, payload } = await enter(sessionId, 20);
      expect(status).toBe(201);
      expect(payload.first_action).toMatchObject({
        type: 'attack',
        weaponName: weapon,
        roll_request: { modifier: attackBonus },
      });
      const { encounter, first_action: first } = payload as {
        encounter: { id: string };
        first_action: {
          combat_action: { actor_id: string; target_ids: string[]; weapon_id: string };
        };
      };
      const action = first.combat_action;
      const response = await app!.handle(
        new Request(`http://localhost/v1/combat/${encounter.id}/intent`, {
          method: 'POST',
          headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
          body: JSON.stringify({
            source: 'dm',
            intent: {
              type: 'attack',
              actorId: action.actor_id,
              targetId: action.target_ids[0],
              weaponId: action.weapon_id,
              d20,
            },
          }),
        }),
      );
      const committed = await response.json();
      expect(response.status).toBe(200);
      expect(committed.result).toMatchObject({
        hit: true,
        attackBonus,
        damageType,
        ...(damage === null ? {} : { finalDamage: damage }),
      });
    },
  );

  test('#1722: a four-damage punch and javelin leave a fourteen-HP foe at six', async () => {
    await database
      .update(characterStats)
      .set({ strength: 16 })
      .where(eq(characterStats.characterId, characterId));
    await generate('I punch Dutch Pellam in the jaw.');
    const entry = await enter(sessionId, 20);
    expect(entry.status).toBe(201);
    const { encounter, first_action: first } = entry.payload as {
      encounter: { id: string };
      first_action: {
        combat_action: { actor_id: string; target_ids: string[]; weapon_id: string };
      };
    };
    const {
      actor_id: actorId,
      target_ids: [targetId],
      weapon_id: unarmed,
    } = first.combat_action;
    await database
      .update(combatParticipants)
      .set({ maxHp: 14 })
      .where(eq(combatParticipants.id, targetId));
    await database
      .update(combatParticipantStatus)
      .set({ maxHp: 14, currentHp: 14 })
      .where(eq(combatParticipantStatus.participantId, targetId));

    const postAttack = (weaponId: string, origin: 'typed' | 'action_bar', d20?: number) =>
      app!.handle(
        new Request(`http://localhost/v1/combat/${encounter.id}/intent`, {
          method: 'POST',
          headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
          body: JSON.stringify({
            source: 'dm',
            origin,
            phase: d20 === undefined ? 'propose' : 'commit',
            intent: { type: 'attack', actorId, targetId, weaponId, d20 },
          }),
        }),
      );
    const commit = async (weaponId: string, origin: 'typed' | 'action_bar', d20: number) => {
      const response = await postAttack(weaponId, origin, d20);
      expect(response.status).toBe(200);
      return (await response.json()).result;
    };
    const readHp = async () => {
      const [status] = await database
        .select()
        .from(combatParticipantStatus)
        .where(eq(combatParticipantStatus.participantId, targetId));
      return status.currentHp;
    };

    expect(await commit(unarmed, 'typed', 19)).toMatchObject({
      hit: true,
      finalDamage: 4,
      targetNewHp: 10,
    });
    expect(await readHp()).toBe(10);

    // Isolate the next player hit from the foe's AI turns.
    await database
      .update(combatParticipants)
      .set({ actionUsed: false })
      .where(eq(combatParticipants.id, actorId));
    await database
      .update(combatEncounters)
      .set({ currentRound: 5 })
      .where(eq(combatEncounters.id, encounter.id));

    expect((await postAttack('javelin', 'action_bar')).status).toBe(200);
    expect(await readHp()).toBe(10);

    const random = spyOn(Math, 'random').mockReturnValue(0);
    try {
      expect(await commit('javelin', 'action_bar', 14)).toMatchObject({
        hit: true,
        finalDamage: 4,
        targetNewHp: 6,
      });
    } finally {
      random.mockRestore();
    }
    expect(await readHp()).toBe(6);
    const [stored] = await database
      .select()
      .from(combatEncounters)
      .where(eq(combatEncounters.id, encounter.id));
    expect(stored).toMatchObject({ status: 'active', endedReason: null });
  });

  test('a held fight-opening reply is written once, before the combat rows, on confirm (#1390)', async () => {
    // This session is never used by the preceding seat test, so a late write from it cannot
    // appear in this test's history after cleanup.
    const heldMessageId = '11111111-2222-4333-8444-555555555139';
    const generated = await generateWithDmReply(heldMessageId, heldSessionId);
    expect(generated.dmReplyPersisted).toBe(false);
    expect(generated.combat_entry_pending).toMatchObject({
      combatants: [{ name: 'Head Chef Balthazar', count: 1 }],
    });
    // The held precondition: the server wrote no DM row for the reserved id.
    expect(
      (await historyRows(heldSessionId)).filter((row) => row.id === heldMessageId),
    ).toHaveLength(0);

    // Model the preceding session's late seating write after this test has begun.
    await database
      .insert(dialogueHistory)
      .values({ sessionId, speakerType: 'system', message: '⚙️ Engine: prior session seating' });

    const { status } = await enter(heldSessionId);
    expect(status).toBe(201);

    const rows = await historyRows(heldSessionId);
    const heldRows = rows.filter((row) => row.id === heldMessageId);
    expect(heldRows).toHaveLength(1);
    expect(heldRows[0]?.speakerType).toBe('dm');
    expect(heldRows[0]?.message).toContain('Balthazar raises his cleaver');
    // Confirm also runs NPC turns when an NPC wins initiative; their attack is a
    // separate Engine row, not a second seating transcript.
    const engineRows = rows.filter(
      (row) => row.speakerType === 'system' && row.message?.startsWith('⚙️ Engine:'),
    );
    const seatingRows = engineRows.filter((row) =>
      row.message?.startsWith('⚙️ Engine: Initiative'),
    );
    expect(
      seatingRows,
      JSON.stringify(engineRows.map(({ message, createdAtText }) => ({ message, createdAtText }))),
    ).toHaveLength(1);
    // The held narration must precede every combat row, including an NPC's first action.
    const heldRow = heldRows[0];
    if (!heldRow) throw new Error('held reply missing');
    for (const row of engineRows) {
      expect(heldRow.createdAtText < row.createdAtText).toBe(true);
    }
  });

  test('the watchdog fallback writes a held fight-opening narration once the fight is live (#1390)', async () => {
    await database.delete(dialogueHistory).where(eq(dialogueHistory.sessionId, sessionId));
    const heldEnvelope = {
      text: 'Balthazar raises his cleaver as you lunge.',
      roll_requests: [{ type: 'initiative', formula: '1d20+2', purpose: 'Initiative' }],
      combat_transition: 'none',
      combat_entry_pending: { combatants: [{ name: 'Head Chef Balthazar', count: 1 }] },
    };
    const fallbackMessageId = '22222222-3333-4444-8555-666666666139';
    // The turn's generation time: the seated encounter must postdate it
    // for the bypass to fire, and must predate a later generation time
    // for the bypass to refuse.
    const generatedAt = new Date();
    // No encounter yet (beforeEach wipes them): the fallback still skips,
    // so a declined or never-entered fight never resurrects its prose.
    const skipped = await persistFallbackDmReply({
      userId,
      sessionId,
      messageId: fallbackMessageId,
      reason: 'roll_requests',
      envelope: heldEnvelope,
      generatedAt,
    });
    expect(skipped).toEqual({ persisted: false, skipped: 'combat_entry_pending' });

    // Seat the fight, then the same fallback writes the narration.
    await generateWithDmReply('33333333-4444-4555-8666-777777777139');
    const { status } = await enter();
    expect(status).toBe(201);
    const written = await persistFallbackDmReply({
      userId,
      sessionId,
      messageId: fallbackMessageId,
      reason: 'roll_requests',
      envelope: heldEnvelope,
      generatedAt,
    });
    expect(written).toEqual({ persisted: true });
    const rows = (await historyRows()).filter((row) => row.id === fallbackMessageId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.speakerType).toBe('dm');
    expect(rows[0]?.message).toContain('Balthazar raises his cleaver');
    const context =
      typeof rows[0]?.context === 'string'
        ? (JSON.parse(rows[0].context) as Record<string, unknown>)
        : (rows[0]?.context as Record<string, unknown>);
    expect(context['combat_transition']).toBe('none');
    expect('rollRequests' in context).toBe(false);

    // An older live fight does not bless a newer turn: the encounter
    // predates this generation time, so the bypass refuses.
    const staleMessageId = '44444444-5555-4666-8777-888888888139';
    const stale = await persistFallbackDmReply({
      userId,
      sessionId,
      messageId: staleMessageId,
      reason: 'roll_requests',
      envelope: heldEnvelope,
      generatedAt: new Date(),
    });
    expect(stale).toEqual({ persisted: false, skipped: 'combat_entry_pending' });
    expect((await historyRows()).filter((row) => row.id === staleMessageId)).toHaveLength(0);
  });

  test('#1416: a ready reply whose fight ended before the watchdog is published once, by its record', async () => {
    // The trace case: the reply was held at generation, seating confirmed the fight but its row
    // write was lost (the record is `ready`, no row), and the encounter ended before the watchdog.
    await database.delete(dialogueHistory).where(eq(dialogueHistory.sessionId, sessionId));
    const messageId = '55555555-6666-4777-8888-999999999416';
    await database.delete(dmReplyRecords).where(eq(dmReplyRecords.id, messageId));
    const generated = await generateWithDmReply(messageId);
    expect(generated.dmReplyPersisted).toBe(false);
    expect((await postgresDmReplyRecordStore.read(messageId))?.state).toBe('held');
    const ready = await postgresDmReplyRecordStore.transition(messageId, 'ready');
    expect(ready).toEqual({ ok: true, state: 'ready' });

    // No active encounter when the watchdog runs (the fight ended before the 120 s check).
    const watchdog = {
      sessionId,
      userId,
      messageId,
      reason: 'roll_requests',
      generatedAt: new Date(),
      envelope: null,
      delayMs: 0,
      hasDmRow: dmReplyRowExists,
      replyRecords: postgresDmReplyRecordStore,
    };
    await scheduleDmReplyWatchdog(watchdog);

    const rows = (await historyRows()).filter((row) => row.id === messageId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.speakerType).toBe('dm');
    expect(rows[0]?.message).toContain('Balthazar raises his cleaver');
    const context =
      typeof rows[0]?.context === 'string'
        ? (JSON.parse(rows[0].context) as Record<string, unknown>)
        : (rows[0]?.context as Record<string, unknown>);
    expect('rollRequests' in context).toBe(false);
    expect((await postgresDmReplyRecordStore.read(messageId))?.state).toBe('persisted');

    // A retry (watchdog again, or a client save later) keeps exactly one row by reserved id.
    await scheduleDmReplyWatchdog(watchdog);
    expect((await historyRows()).filter((row) => row.id === messageId)).toHaveLength(1);
  });

  test('#1416: a held reply whose fight ended before the watchdog is published once, in order, through the real routes', async () => {
    await database.delete(dialogueHistory).where(eq(dialogueHistory.sessionId, sessionId));
    const messageId = '77777777-8888-4999-8aaa-bbbbbbbb0416';
    await database.delete(dmReplyRecords).where(eq(dmReplyRecords.id, messageId));
    // Generate (real route): a pending entry and a held record for the reserved id.
    dropHeldWrite = true;
    try {
      const generated = await generateWithDmReply(messageId);
      expect(generated.dmReplyPersisted).toBe(false);
      expect((await postgresDmReplyRecordStore.read(messageId))?.state).toBe('held');
      // Confirm (real route): the fight is seated, and seating's held-reply write is lost.
      const { status } = await enter();
      expect(status).toBe(201);
    } finally {
      dropHeldWrite = false;
    }
    expect((await historyRows()).filter((row) => row.id === messageId)).toHaveLength(0);
    expect((await postgresDmReplyRecordStore.read(messageId))?.state).toBe('held');

    // The fight ends before the watchdog runs. The client save is suppressed: nothing posts it.
    await database
      .update(combatEncounters)
      .set({ status: 'completed' })
      .where(eq(combatEncounters.sessionId, sessionId));

    const watchdog = {
      sessionId,
      userId,
      messageId,
      reason: 'roll_requests',
      generatedAt: new Date(),
      envelope: null,
      delayMs: 0,
      hasDmRow: dmReplyRowExists,
      replyRecords: postgresDmReplyRecordStore,
    };
    await scheduleDmReplyWatchdog(watchdog);

    const ordered = await database
      .select({
        id: dialogueHistory.id,
        speakerType: dialogueHistory.speakerType,
        message: dialogueHistory.message,
        context: dialogueHistory.context,
        timestamp: dialogueHistory.timestamp,
      })
      .from(dialogueHistory)
      .where(eq(dialogueHistory.sessionId, sessionId))
      .orderBy(asc(dialogueHistory.timestamp));
    const replies = ordered.filter((row) => row.id === messageId);
    expect(replies).toHaveLength(1);
    const reply = replies[0]!;
    expect(reply.speakerType).toBe('dm');
    expect(reply.message).toContain('Balthazar raises his cleaver');
    const context = reply.context as Record<string, unknown>;
    expect('rollRequests' in context).toBe(false);
    const seatingRows = ordered.filter((row) => row.message?.startsWith('⚙️ Engine: Initiative'));
    expect(seatingRows.length).toBeGreaterThan(0);
    for (const row of seatingRows) {
      expect(reply.timestamp!.getTime() < row.timestamp!.getTime()).toBe(true);
    }
    expect((await postgresDmReplyRecordStore.read(messageId))?.state).toBe('persisted');

    // Idempotent: a second run (or a client save racing it) keeps exactly one row.
    await scheduleDmReplyWatchdog(watchdog);
    expect(
      (
        await database
          .select({ id: dialogueHistory.id })
          .from(dialogueHistory)
          .where(eq(dialogueHistory.sessionId, sessionId))
      ).filter((row) => row.id === messageId),
    ).toHaveLength(1);
  });

  const declinedLineRows = async (): Promise<Array<{ message: string | null; context: unknown }>> =>
    (await historyRows()).filter(
      (row) =>
        (row.context as { intent?: string } | null)?.intent ===
        COMBAT_ENTRY_DECLINED_CONTEXT.intent,
    );
  const startWith = (name: string): string =>
    JSON.stringify({ ...JSON.parse(dmText()), combatants: [{ name, count: 1 }] });

  test.each([
    ['I smite the goblin with my sword', { attackSource: 'weapon', weaponName: 'sword' }],
    ['I cast Magic Missile at the goblin', { attackSource: 'spell', spellId: 'magic-missile' }],
  ] as const)(
    '#2261 carries the opening action into the saved fight: %s',
    async (input, expected) => {
      const openingSession = crypto.randomUUID();
      await database.insert(gameSessions).values({
        id: openingSession,
        campaignId,
        characterId,
        sessionNumber: 3,
        status: 'active',
      });
      const caster = expected.attackSource === 'spell';
      const hero = eq(characters.id, characterId);
      await database
        .update(characters)
        .set({
          class: caster ? 'Wizard' : 'Paladin',
          level: 5,
          preparedSpells: caster ? 'magic-missile' : null,
          knownSpells: caster ? 'magic-missile' : null,
        })
        .where(hero);
      try {
        const reply = await generateWithDmReply(
          crypto.randomUUID(),
          openingSession,
          input,
          startWith('Goblin'),
        );
        const declaration = { declaredAttack: { actorName: 'Goblin', ...expected } };
        expect(reply.combat_entry_pending).toMatchObject(declaration);
        expect((await active(openingSession)).combatEntryPending).toMatchObject(declaration);
        const sword = and(
          eq(characterEquipment.characterId, characterId),
          eq(characterEquipment.itemName, 'Longsword'),
        );
        if (!caster) await database.update(characterEquipment).set({ equipped: true }).where(sword);
        const { status, payload } = await enter(openingSession, 20);
        expect(status).toBe(201);
        const { encounter, first_action: first } = payload as {
          encounter: { id: string };
          first_action: {
            combat_action: {
              actor_id: string;
              target_ids: string[];
              weapon_id: string;
              spell_id: string;
              slot_level: number;
              divine_smite_slot_level?: number;
            };
          };
        };
        if (caster) {
          expect(first).toMatchObject({ type: 'spell', spellId: 'magic-missile', slotLevel: 1 });
        }
        const action = first.combat_action;
        if (!caster) expect(action.divine_smite_slot_level).toBe(1);
        const response = await app!.handle(
          new Request(`http://localhost/v1/combat/${encounter.id}/intent`, {
            method: 'POST',
            headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
            body: JSON.stringify({
              source: 'dm',
              origin: 'typed',
              dmStartedAt: Date.now(),
              intent: caster
                ? {
                    type: 'spell',
                    actorId: action.actor_id,
                    targetIds: action.target_ids,
                    spellId: action.spell_id,
                    spellName: 'Magic Missile',
                    slotLevel: action.slot_level,
                    actionId: crypto.randomUUID(),
                  }
                : {
                    type: 'attack',
                    actorId: action.actor_id,
                    targetId: action.target_ids[0],
                    weaponId: action.weapon_id,
                    actionId: crypto.randomUUID(),
                    d20: 19,
                    divineSmiteSlotLevel: action.divine_smite_slot_level,
                  },
            }),
          }),
        );
        const committed = await response.json();
        expect(response.status).toBe(200);
        if (!caster) expect(committed.result.divineSmiteDamage).toBeGreaterThan(0);
        const [foe] = await database
          .select()
          .from(combatParticipantStatus)
          .where(eq(combatParticipantStatus.participantId, action.target_ids[0]));
        expect(foe.currentHp).toBeLessThan(foe.maxHp);
        const [slot] = await database
          .select()
          .from(characterSpellSlots)
          .where(
            and(
              eq(characterSpellSlots.characterId, characterId),
              eq(characterSpellSlots.spellLevel, 1),
            ),
          );
        expect(slot.usedSlots).toBe(1);
      } finally {
        await database.delete(gameSessions).where(eq(gameSessions.id, openingSession));
        await database
          .delete(characterSpellSlots)
          .where(eq(characterSpellSlots.characterId, characterId));
        await database
          .update(characterEquipment)
          .set({ equipped: false })
          .where(
            and(
              eq(characterEquipment.characterId, characterId),
              eq(characterEquipment.itemName, 'Longsword'),
            ),
          );
        await database
          .update(characters)
          .set({ class: 'Fighter', level: 1, preparedSpells: null, knownSpells: null })
          .where(hero);
      }
    },
  );

  test.each([
    'I smite the orc with my sword',
    'I smite him with my sword',
    'I save my smite for the goblin',
    'I do not smite the goblin',
    'I tell the goblin to surrender',
  ])('#2261 does not invent an opening attack: %s', async (input) => {
    const reply = await generateWithDmReply(
      crypto.randomUUID(),
      sessionId,
      input,
      startWith('Goblin'),
    );
    expect(reply.combat_entry_pending).toBeDefined();
    expect(reply.combat_entry_pending).not.toHaveProperty('declaredAttack');
  });

  test.each([
    ['Dutch Pellam', 'Dutch Pellam'],
    // #2383: only the DM knows these two. The line still says how to start the fight.
    ['Head Chef Balthazar', 'Head Chef Balthazar'],
    ['Goblin', 'the Goblin'],
    // The DM's own words around a roster name must not reach the engine line.
    ['Gilded Dutch Pellam', 'Dutch Pellam'],
  ])('#1595 says a declined fight with %s was not offered again', async (name, target) => {
    const actorKey = name.toLowerCase();
    const before = (await declinedLineRows()).length;
    await recordCombatEntryDecline(sessionId, actorKey);
    try {
      const reply = await generateWithDmReply(
        crypto.randomUUID(),
        sessionId,
        'I step into the ring.',
        startWith(name),
        true,
      );
      expect(reply.combat_entry_pending).toBeUndefined();
      const rows = (await declinedLineRows()).slice(before);
      expect(rows.map((row) => row.message)).toEqual([combatEntryDeclinedLine(target)]);
      if (target) {
        // The sentence the line prints must lift the decline through the same route.
        const attacked = await generateWithDmReply(
          crypto.randomUUID(),
          sessionId,
          `I attack ${target}`,
          startWith(name),
        );
        expect(attacked.combat_entry_pending).toBeDefined();
      }
    } finally {
      await liftCombatEntryDecline(sessionId, actorKey);
    }
  });

  test('#2179: one "no" prints one declined line, and the next "no" prints one more', async () => {
    const actorKey = 'dutch pellam';
    const before = (await declinedLineRows()).length;
    const suppressedReply = () =>
      generateWithDmReply(
        crypto.randomUUID(),
        sessionId,
        'I look at the rafters.',
        startWith('Dutch Pellam'),
        true,
      );
    const added = async () => (await declinedLineRows()).length - before;
    await recordCombatEntryDecline(sessionId, actorKey);
    try {
      for (let turn = 0; turn < 3; turn += 1) await suppressedReply();
      expect(await added()).toBe(1);
      // A second record of the same "no" is not a new one.
      await recordCombatEntryDecline(sessionId, actorKey);
      await suppressedReply();
      expect(await added()).toBe(1);
      // A new offer for the same actors (the lift), declined again.
      await liftCombatEntryDecline(sessionId, actorKey);
      await recordCombatEntryDecline(sessionId, actorKey);
      await suppressedReply();
      await suppressedReply();
      expect(await added()).toBe(2);
    } finally {
      await liftCombatEntryDecline(sessionId, actorKey);
    }
  });

  test('#2179: the "no" route posts the one line, and a later reply adds none', async () => {
    const before = (await declinedLineRows()).length;
    await generateWithDmReply(
      crypto.randomUUID(),
      sessionId,
      'I step into the ring.',
      startWith('Dutch Pellam'),
    );
    try {
      const response = await app!.handle(
        new Request(`http://localhost/v1/combat/sessions/${sessionId}/pending`, {
          method: 'DELETE',
          headers: { authorization: 'Bearer test' },
        }),
      );
      expect(await response.json()).toEqual({ cleared: true, declinedLine: true });
      const atNo = (await declinedLineRows()).slice(before);
      expect(atNo.map((row) => row.message)).toEqual([combatEntryDeclinedLine('Dutch Pellam')]);
      expect(atNo[0]?.context).toEqual({ ...COMBAT_ENTRY_DECLINED_CONTEXT, atDecline: true });
      await generateWithDmReply(
        crypto.randomUUID(),
        sessionId,
        'I look at the rafters.',
        startWith('Dutch Pellam'),
        true,
      );
      expect((await declinedLineRows()).length).toBe(before + 1);
    } finally {
      await liftCombatEntryDecline(sessionId, 'dutch pellam');
    }
  });

  test('#2179: two "no"s at one time keep both actors', async () => {
    const keys = ['dutch pellam', 'head chef balthazar', 'gilded husk'];
    try {
      await Promise.all(keys.map((key) => recordCombatEntryDecline(sessionId, key)));
      expect((await readDeclinedCombatEntryActorKeys(sessionId)).sort()).toEqual([...keys].sort());
    } finally {
      for (const key of keys) await liftCombatEntryDecline(sessionId, key);
    }
  });

  test('#1595 prints no declined line on a narration regeneration', async () => {
    const before = (await declinedLineRows()).length;
    await recordCombatEntryDecline(sessionId, 'head chef balthazar');
    try {
      const reply = await generate();
      expect(reply.combat_entry_pending).toBeUndefined();
      expect((await declinedLineRows()).length).toBe(before);
    } finally {
      await liftCombatEntryDecline(sessionId, 'head chef balthazar');
    }
  });

  const logsNamed = (info: { mock: { calls: unknown[][] } }, msg: string): unknown[] =>
    info.mock.calls
      .map(([entry]) => entry)
      .filter((entry) => (entry as { msg?: string } | null)?.msg === msg);

  test.each(['gated', 'ungated', 'active'] as const)(
    '#1595 counts an unproven blow in shadow only: %s turn',
    async (turn) => {
      if (turn === 'active') {
        await generate();
        expect((await enter()).status).toBe(201);
      }
      const narration = 'Your javelin strikes his shoulder and he reels.';
      const info = spyOn(logger, 'info');
      try {
        const reply = await generateWithDmReply(
          crypto.randomUUID(),
          sessionId,
          'I climb the ladder.',
          noEventEnvelope(narration),
          turn !== 'ungated',
        );
        expect(reply.text).toBe(narration);
        expect(logsNamed(info, 'DM_UNPROVEN_OUTCOME_SHADOW')).toEqual(
          turn === 'gated'
            ? [{ msg: 'DM_UNPROVEN_OUTCOME_SHADOW', sessionId, patterns: ['your_blow_resolves'] }]
            : [],
        );
      } finally {
        info.mockRestore();
      }
    },
  );

  test.each([
    ['The room is quiet.', [], 'no_combat_signal'],
    [
      'The beam is slick.',
      [{ type: 'check', formula: '1d20', purpose: 'Strength check', dc: 12 }],
      'non_combat_roll_only',
    ],
  ])('#1595 logs why a turn gave no offer: %s', async (text, rolls, reason) => {
    const info = spyOn(logger, 'info');
    try {
      await generateWithDmReply(
        crypto.randomUUID(),
        sessionId,
        'I look around.',
        JSON.stringify({ ...JSON.parse(noEventEnvelope(text)), roll_requests: rolls }),
      );
      expect(logsNamed(info, 'COMBAT_ENTRY_NO_OFFER')).toEqual([
        { msg: 'COMBAT_ENTRY_NO_OFFER', reason },
      ]);
    } finally {
      info.mockRestore();
    }
  });

  test('a recorded decline persists in the session_state row and lifts (#1328)', async () => {
    // The row path, not the process-memory mirror: with a reachable
    // database the read selects game_sessions.session_state, so this
    // survives across SO_REUSEPORT processes. The direct row select
    // below proves the write landed in the row itself.
    await recordCombatEntryDecline(sessionId, 'gilded husk');
    const [row] = await database
      .select({ state: gameSessions.sessionState })
      .from(gameSessions)
      .where(eq(gameSessions.id, sessionId))
      .limit(1);
    const declined = (row?.state as Record<string, unknown> | null)?.['combatEntryDeclined'];
    expect(declined).toMatchObject({ actorKeys: ['gilded husk'] });
    expect(await readDeclinedCombatEntryActorKeys(sessionId)).toEqual(['gilded husk']);

    await liftCombatEntryDecline(sessionId, 'gilded husk');
    expect(await readDeclinedCombatEntryActorKeys(sessionId)).toEqual([]);
    const [cleared] = await database
      .select({ state: gameSessions.sessionState })
      .from(gameSessions)
      .where(eq(gameSessions.id, sessionId))
      .limit(1);
    const clearedDeclined = (cleared?.state as Record<string, unknown> | null)?.[
      'combatEntryDeclined'
    ];
    expect(clearedDeclined).toMatchObject({ actorKeys: [] });
  });

  test('a decline in one session never leaks into another (#1328)', async () => {
    const otherSessionId = '22222222-3333-4444-8555-666666666913';
    try {
      await database.insert(gameSessions).values({
        id: otherSessionId,
        campaignId,
        characterId,
        sessionNumber: 2,
        status: 'active',
        summary: 'Pending combat entry decline-isolation session.',
      });
      await recordCombatEntryDecline(sessionId, 'gilded husk');
      expect(await readDeclinedCombatEntryActorKeys(sessionId)).toEqual(['gilded husk']);
      expect(await readDeclinedCombatEntryActorKeys(otherSessionId)).toEqual([]);
    } finally {
      await database.delete(gameSessions).where(eq(gameSessions.id, otherSessionId));
    }
  });
});
