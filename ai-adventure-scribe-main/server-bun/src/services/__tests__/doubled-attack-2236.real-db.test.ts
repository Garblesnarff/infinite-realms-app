/**
 * #2236: the DM's reply names one typed attack two times. The request is the real one (the board of
 * the real context route), and the reply goes through the real generate route: only the model and
 * the sign-in are stubs. The engine's own attack budget says whether a second swing is there.
 *
 * Requires TEST_DATABASE_URL — see fixtures/real-db.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { Elysia } from 'elysia';

import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from './fixtures/real-db.js';
import {
  aiUsage,
  campaigns,
  characterStats,
  characters,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  gameSessions,
  tacticalMaps,
} from '../../../../db/schema/index';

import type { MapEntity, TacticalMap } from '../../tactical/types.js';

process.env.PORT ??= '8895';
process.env.CORS_ORIGIN ??= 'http://localhost:8895';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';
process.env.NODE_ENV ??= 'test';

const USER_PREFIX = 'doubled-attack-user-';
const userId = `${USER_PREFIX}${process.pid}`;

mock.module('../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => {
    const token = request.headers.get('authorization')?.replace(/^Bearer\s+/, '');
    return token?.startsWith(USER_PREFIX)
      ? { user: { userId: token, email: 'player@example.test', plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' };
  },
}));

const { createRequestPipelineApp } = await importWithRealDb(() => import('../../http-pipeline.js'));
const { llmRoutes } = await importWithRealDb(() => import('../../routes/v1/llm.js'));
const { intentRoutes } = await importWithRealDb(() => import('../../routes/v1/combat/intents.js'));
const { createTacticalMapRoutes } = await importWithRealDb(
  () => import('../../routes/v1/tactical-maps.js'),
);
const { confirmTacticalContextDelivery } = await importWithRealDb(
  () => import('../combat/tactical-action-service.js'),
);
const { ConditionsService } = await importWithRealDb(() => import('../conditions-service.js'));
const { grappleSource } = await importWithRealDb(() => import('../combat/grapple-source.js'));
const { LLMProviderService } = await importWithRealDb(() => import('../llm-provider-service.js'));

if (!hasRealDb) {
  console.warn('[doubled-attack] SKIPPED: set TEST_DATABASE_URL to a scratch Postgres to run it.');
}

describeWithDb('one typed attack comes back as one (#2236)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  let campaignId: string;
  let characterId: string;
  let sessionId: string;
  let encounterId: string;
  let heroId: string;
  let goblinId: string;

  beforeAll(async () => {
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('doubled-camp') })
      .returning({ id: campaigns.id });
    [{ id: characterId }] = await db
      .insert(characters)
      .values({ userId, ownerId: userId, campaignId, name: 'Marta', level: 1, class: 'Fighter' })
      .returning({ id: characters.id });
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const seats = await db
      .insert(combatParticipants)
      .values([
        {
          encounterId,
          characterId,
          name: 'Marta',
          participantType: 'player' as const,
          turnOrder: 0,
          initiative: 18,
          armorClass: 16,
          maxHp: 12,
          speed: 30,
        },
        {
          encounterId,
          name: 'Goblin',
          participantType: 'monster' as const,
          turnOrder: 1,
          initiative: 5,
          armorClass: 13,
          maxHp: 40,
          speed: 30,
        },
      ])
      .returning({ id: combatParticipants.id, turnOrder: combatParticipants.turnOrder });
    heroId = seats.find((seat) => seat.turnOrder === 0)!.id;
    goblinId = seats.find((seat) => seat.turnOrder === 1)!.id;
    await db.insert(combatParticipantStatus).values([
      { participantId: heroId, currentHp: 12, maxHp: 12, isConscious: true },
      { participantId: goblinId, currentHp: 40, maxHp: 40, isConscious: true },
    ]);
    const on = (id: string, name: string, x: number, type: MapEntity['type']): MapEntity => ({
      id,
      slug: name.toLowerCase(),
      name,
      x,
      y: 1,
      size: 'medium',
      type,
      speedFeet: 30,
      movementRemaining: 30,
    });
    await db.insert(tacticalMaps).values({
      id: crypto.randomUUID(),
      sessionId,
      active: true,
      state: {
        id: crypto.randomUUID(),
        sessionId,
        width: 6,
        height: 4,
        round: 1,
        sceneDescription: 'A test glade.',
        cells: Array.from({ length: 4 }, () =>
          Array.from({ length: 6 }, () => ({
            terrain: 'floor' as const,
            blocksMovement: false,
            blocksSight: false,
            cover: 0 as const,
            elevation: 0,
          })),
        ),
        entities: [on(heroId, 'Marta', 1, 'pc'), on(goblinId, 'Goblin', 2, 'monster')],
      } satisfies TacticalMap,
    });
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    await db.delete(aiUsage).where(eq(aiUsage.userId, userId));
    if (encounterId) {
      await db.delete(combatParticipants).where(eq(combatParticipants.encounterId, encounterId));
      await db.delete(combatEncounters).where(eq(combatEncounters.id, encounterId));
    }
    if (sessionId) await db.delete(gameSessions).where(eq(gameSessions.id, sessionId));
    if (characterId) await db.delete(characters).where(eq(characters.id, characterId));
    if (campaignId) await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  const request = async (path: string, body?: unknown): Promise<Record<string, unknown>> => {
    const response = await createRequestPipelineApp()
      .use(llmRoutes)
      .use(new Elysia({ prefix: '/v1/combat' }).use(intentRoutes))
      .use(createTacticalMapRoutes())
      .handle(
        new Request(`http://localhost${path}`, {
          method: body ? 'POST' : 'GET',
          headers: { authorization: `Bearer ${userId}`, 'content-type': 'application/json' },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
      );
    const payload = (await response.json()) as Record<string, unknown>;
    expect(response.status, JSON.stringify(payload)).toBe(200);
    return payload;
  };

  /** One typed turn. The model answers with an attack for each id in `actors`. */
  const typedTurn = async (playerInput: string, actors: string[]) => {
    const { tacticalContext } = await request(
      `/v1/sessions/${sessionId}/tactical-map/context/${heroId}`,
    );
    const gameState = {
      isInCombat: true,
      encounterId,
      currentTurnPlayerId: heroId,
      participants: [
        { id: heroId, name: 'Marta', type: 'player' },
        { id: goblinId, name: 'Goblin', type: 'monster' },
      ],
    };
    const model = spyOn(LLMProviderService, 'generate').mockImplementation((async () => ({
      text: JSON.stringify({
        text: 'Marta steps in, eyes on the goblin.',
        options: [],
        map_actions: [],
        combat_transition: 'none',
        roll_requests: [],
        combat_actions: actors.map((actor_id) => ({
          actor_id,
          action_type: 'attack',
          target_ids: ['goblin'],
          weapon_id: null,
          spell_id: null,
          slot_level: null,
          movement_feet: 0,
        })),
      }),
      provider: 'openrouter',
      model: 't/m',
    })) as never);
    try {
      const body = await request('/v1/llm/generate', {
        prompt:
          `<tactical_context>\n${String(tacticalContext)}\n</tactical_context>\n` +
          `<immutable_game_state>${JSON.stringify(gameState)}</immutable_game_state>\n\n` +
          `<player_input>\n${playerInput}\n</player_input>`,
        sessionId,
        provider: 'openrouter',
        requestType: 'user',
        dmReply: { messageId: crypto.randomUUID(), inCombat: true, narrationGated: true },
      });
      return (JSON.parse(String(body.text)) as { combat_actions: Array<{ actor_id: string }> })
        .combat_actions;
    } finally {
      model.mockRestore();
    }
  };

  const setLevel = (level: number) =>
    db.update(characters).set({ level }).where(eq(characters.id, characterId));

  test('the model writes the hero as the participant id: the player gets one attack', async () => {
    const actions = await typedTurn('I attack the goblin', [heroId]);
    expect(actions).toHaveLength(1);
  });

  test('a second attack goes when the engine has one swing, and stays with Extra Attack', async () => {
    const typed = 'I draw my longsword and attack the goblin';
    expect(await typedTurn(typed, ['marta', 'marta'])).toHaveLength(1);
    await setLevel(5);
    try {
      expect(await typedTurn(typed, ['marta', 'marta'])).toHaveLength(2);
    } finally {
      await setLevel(1);
    }
  });

  /** What the model gets for one telling: everything the generate route gives the provider. */
  const tellingRequest = async (): Promise<string> => {
    const { tacticalContext } = await request(
      `/v1/sessions/${sessionId}/tactical-map/context/${heroId}?telling=1`,
    );
    let sent = '';
    const model = spyOn(LLMProviderService, 'generate').mockImplementation((async (
      ...args: unknown[]
    ) => {
      sent = JSON.stringify(args);
      return {
        text: JSON.stringify({ text: 'Mud flies.', options: [], roll_requests: [] }),
        provider: 'openrouter',
        model: 't/m',
      };
    }) as never);
    try {
      await request('/v1/llm/generate', {
        prompt:
          `<tactical_context>\n${String(tacticalContext)}\n</tactical_context>\n` +
          `<immutable_game_state>${JSON.stringify({ isInCombat: true, encounterId, resolutionOnly: true })}</immutable_game_state>`,
        sessionId,
        provider: 'openrouter',
        requestType: 'user',
      });
    } finally {
      model.mockRestore();
    }
    return sent;
  };
  const act = async (intent: Record<string, unknown>) => {
    const [{ version }] = await db
      .select({ version: combatEncounters.version })
      .from(combatEncounters)
      .where(eq(combatEncounters.id, encounterId));
    const { result } = (await request(`/v1/combat/${encounterId}/intent`, {
      intent: { ...intent, actorId: heroId, expectedVersion: version },
    })) as { result: Record<string, unknown> };
    return result;
  };
  /** `<engine_resolved_outcomes>` is a code name. */
  const engineWords = (text: string) =>
    text.replace(/<\/?engine_resolved_outcomes>/g, '').match(/.{0,40}\bengine.{0,40}/gi) ?? [];

  test('the board of a telling never says "engine": shove, attack, creature round', async () => {
    const shove = await act({ type: 'check', checkKind: 'shove', targetId: goblinId, d20: 15 });
    expect(String(shove.dmFact)).toContain('Tell this result; never contradict it.');
    expect(engineWords(String(shove.dmFact))).toEqual([]);
    const afterShove = await tellingRequest();
    expect(afterShove).toContain('TACTICAL DIGEST');
    expect(afterShove).toContain('it IS the player');
    expect(engineWords(afterShove)).toEqual([]);
    expect(afterShove).toMatch(
      /Now: Goblin is next to Marta(?:, prone)?\. In this result only Marta acted\./,
    );

    // The creature acts in the same request that ends the hero's turn.
    const { npcTurns } = await act({ type: 'end_turn' });
    expect((npcTurns as { results: unknown[] }).results).toHaveLength(1);
    const creatureRound = await tellingRequest();
    expect(creatureRound).toMatch(/- attack x1 \((HIT|MISS)\) by goblin/);
    expect(creatureRound).toContain('the fight is HERE');
    // Both acted, so nobody is left who did nothing.
    expect(creatureRound).toMatch(/Now: Goblin is next to Marta(?:, prone)?\.\\n/);
    expect(engineWords(creatureRound)).toEqual([]);

    await act({ type: 'attack', targetId: goblinId, d20: 15 });
    const afterAttack = await tellingRequest();
    expect(afterAttack).toMatch(/- attack x\d .*marta/);
    expect(engineWords(afterAttack)).toEqual([]);
  });

  describe('a resolved check stands in the contract of the telling', () => {
    type Check = { success: boolean; dmEngineLine: string };
    const goblinAt = async (x: number) => {
      const [row] = await db
        .select()
        .from(tacticalMaps)
        .where(eq(tacticalMaps.sessionId, sessionId));
      const state = row.state as TacticalMap;
      state.entities = state.entities.map((e) => (e.id === goblinId ? { ...e, x } : e));
      await db.update(tacticalMaps).set({ state }).where(eq(tacticalMaps.id, row.id));
    };
    /** One typed check, and the contract of its telling. */
    const check = async (intent: Record<string, unknown>) => {
      // The creature's die is the other face, so each contest is won or lost for sure.
      const die = spyOn(Math, 'random').mockReturnValue(intent.d20 === 1 ? 0.99 : 0);
      const result = (await act({ type: 'check', ...intent }).finally(() =>
        die.mockRestore(),
      )) as Check;
      return { result, contract: await contractOf() };
    };
    const contractOf = async () => {
      const { tacticalContext } = await request(
        `/v1/sessions/${sessionId}/tactical-map/context/${heroId}?telling=1`,
      );
      return /<narration_contract>[\s\S]*<\/narration_contract>/.exec(String(tacticalContext))![0];
    };

    beforeAll(async () => {
      // +5: a 20 on the die beats each die of the goblin.
      await db.insert(characterStats).values({
        characterId,
        strength: 20,
        charisma: 20,
        maxHitPoints: 12,
        currentHitPoints: 12,
      });
    });
    beforeEach(async () => {
      // The declaration takes the results of the turn before with it.
      const { deliveryToken } = await request(
        `/v1/sessions/${sessionId}/tactical-map/context/${heroId}`,
      );
      if (deliveryToken) await confirmTacticalContextDelivery(sessionId, String(deliveryToken));
      await db
        .update(combatParticipants)
        .set({ actionUsed: false })
        .where(eq(combatParticipants.id, heroId));
    });
    afterAll(async () => {
      await db.delete(characterStats).where(eq(characterStats.characterId, characterId));
    });

    test('End turn, then an attack: the line says nothing about the turn between', async () => {
      const { npcTurns } = await act({ type: 'end_turn' });
      expect((npcTurns as { results: unknown[] }).results).toHaveLength(1);
      // The declaration of the attack takes the goblin's act with it.
      const { deliveryToken, tacticalContext } = await request(
        `/v1/sessions/${sessionId}/tactical-map/context/${heroId}`,
      );
      expect(String(tacticalContext)).toMatch(/- attack x1 \((HIT|MISS)\) by goblin/);
      await confirmTacticalContextDelivery(sessionId, String(deliveryToken));
      await act({ type: 'attack', targetId: goblinId, d20: 1 });
      const contract = await contractOf();
      expect(contract).toContain('. In this result only Marta acted.\n');
      expect(contract).not.toContain('nobody else');
    });

    const CASES: Array<[string, Record<string, unknown>, string]> = [
      [
        'won shove',
        { checkKind: 'shove', d20: 20 },
        'shove by marta against goblin: success, Goblin is prone',
      ],
      [
        'lost shove',
        { checkKind: 'shove', d20: 1 },
        'shove by marta against goblin: failure, nothing changes',
      ],
      [
        'won grapple',
        { checkKind: 'grapple', d20: 20 },
        'grapple by marta against goblin: success, Goblin is grappled',
      ],
      [
        'won parley',
        { checkKind: 'parley', parleySkill: 'persuade', d20: 20 },
        'persuade by marta against goblin: success, Goblin holds its next action',
      ],
      [
        'lost parley',
        { checkKind: 'parley', parleySkill: 'intimidate', d20: 1 },
        'intimidate by marta against goblin: failure, nothing changes',
      ],
      ['won hide', { checkKind: 'hide', d20: 20 }, 'hide by marta: success, Marta is hidden'],
    ];
    test.each(CASES)('%s: actor, target and result', async (_name, intent, line) => {
      const { result, contract } = await check({
        ...intent,
        ...(intent.checkKind === 'hide' ? {} : { targetId: goblinId }),
      });
      expect(contract).toContain(`\n- ${line}`);
      expect(contract).not.toContain('Resolved actions this turn: none');
      // A lost check is no missed swing.
      expect(contract).not.toContain('A MISS is a miss');
      // The same words as the fact of the JSON, without the roll.
      const told = /\n- [^:]+: (?:success|failure)(.*)\.\n/.exec(contract)![1];
      expect(result.dmEngineLine.endsWith(told)).toBe(true);
      expect(contract).not.toMatch(/\bnat \d/);
      const envelope = JSON.parse(/<contract_json>(.*)<\/contract_json>/.exec(contract)![1]);
      expect(envelope.actions).toHaveLength(1);
      expect(envelope.actions[0]).toMatchObject({ actors: ['marta'], hit: result.success });
    });

    test('won escape: the creature that held the hero is the target', async () => {
      await ConditionsService.applyCondition(
        heroId,
        encounterId,
        'Grappled',
        'permanent',
        undefined,
        undefined,
        undefined,
        grappleSource(goblinId),
      );
      const { contract } = await check({ checkKind: 'escape', d20: 20 });
      expect(contract).toContain(
        "\n- escape from a grapple by marta against goblin: success, Marta breaks free of Goblin's grapple.\n",
      );
    });

    test('a search has no difficulty, so the contract states no outcome', async () => {
      const { contract } = await check({ checkKind: 'search', d20: 1 });
      expect(contract).toContain('\n- search x1 (resolved) by marta.\n');
      expect(contract).not.toMatch(/success|failure/);
      const envelope = JSON.parse(/<contract_json>(.*)<\/contract_json>/.exec(contract)![1]);
      expect(envelope.actions).toEqual([
        { kind: 'search', count: 1, actors: ['marta'], mixed: false },
      ]);
    });

    test('a refused shove is no resolved action', async () => {
      await goblinAt(5);
      try {
        await expect(
          act({ type: 'check', checkKind: 'shove', targetId: goblinId, d20: 20 }),
        ).rejects.toThrow('out of reach');
        const contract = await contractOf();
        expect(contract).toContain('\nNow: Goblin is 20 ft from Marta');
        expect(contract).not.toContain('acted');
        expect(contract).toContain('Resolved actions this turn: none');
        expect(contract).not.toContain('- shove');
      } finally {
        await goblinAt(2);
      }
    });

    test.each([1, 15])('a typed attack (die %i): the others did nothing', async (d20) => {
      await act({ type: 'attack', targetId: goblinId, d20 });
      expect(await contractOf()).toMatch(
        /\nNow: Goblin is next to Marta[a-z, ]*\. In this result only Marta acted\.\n/,
      );
    });

    test('a Boss Move is a fact, so the line does not say who acted alone', async () => {
      const bossMoves: (typeof combatParticipants.$inferInsert)['bossMoves'] = [
        {
          slot: 'Opener',
          name: 'Mud Kick',
          tell: 'The goblin digs in its heel.',
          telegraph: null,
          counterplay: 'Dodge.',
          effect: { kind: 'strike' },
        },
      ];
      await db
        .update(combatParticipants)
        .set({ bossMoves })
        .where(eq(combatParticipants.id, goblinId));
      try {
        await act({ type: 'end_turn' });
        const [row] = await db
          .select()
          .from(tacticalMaps)
          .where(eq(tacticalMaps.sessionId, sessionId));
        const { pendingDmFacts, pendingDmFactActions } = row.state as TacticalMap;
        expect(
          pendingDmFacts!.filter((fact) => fact.startsWith('Boss Move: Mud Kick')),
        ).toHaveLength(1);
        expect(pendingDmFacts!.length).toBeGreaterThan((pendingDmFactActions ?? []).length);
      } finally {
        await db
          .update(combatParticipants)
          .set({ bossMoves: null })
          .where(eq(combatParticipants.id, goblinId));
      }
    });

    test('the places are in the telling only, and not when the hero is down', async () => {
      const declared = await request(`/v1/sessions/${sessionId}/tactical-map/context/${heroId}`);
      expect(String(declared.tacticalContext)).toContain('<narration_contract>');
      expect(String(declared.tacticalContext)).not.toContain('Now: ');
      expect(await contractOf()).toContain('\nNow: ');
      const hp = (currentHp: number) =>
        db
          .update(combatParticipantStatus)
          .set({ currentHp })
          .where(eq(combatParticipantStatus.participantId, heroId));
      await hp(0);
      try {
        expect(await contractOf()).not.toContain('Now: ');
      } finally {
        await hp(12);
      }
    });
  });
});
