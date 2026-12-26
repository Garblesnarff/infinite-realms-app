/**
 * #2306: Lay on Hands on a dead ally cost the Action and 5 points for nothing, and typed words
 * raised a monster that a blow had killed. Through the real routes on real PostgreSQL; only the
 * sign-in, the rate limit and the model are stubs.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL — see services/__tests__/fixtures/real-db.ts.
 */
import { afterAll, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { and, eq } from 'drizzle-orm';
import { Elysia } from 'elysia';

import {
  aiUsage,
  campaigns,
  characters,
  characterStats,
  classFeaturesLibrary,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  dialogueHistory,
  gameSessions,
  tacticalMaps,
} from '../../../../../db/schema/index';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

import type { TacticalMap } from '../../../tactical/types.js';

process.env.PORT ??= '8895';
process.env.CORS_ORIGIN ??= 'http://localhost:8895';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';
process.env.NODE_ENV ??= 'test';

const userId = testId('2306-user');
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId, email: 'player@example.test', plan: 'free' },
    error: null,
  }),
}));

// More typed turns than a free player has in one minute.
mock.module('../../../middleware/rate-limit.js', () => ({
  planRateLimit: () => new Elysia({ name: 'test-plan-rate-limit' }),
}));

const app = await importWithRealDb(async () => {
  const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
  const { charactersRoutes } = await import('../characters.js');
  const { combatRoutes } = await import('../combat/index.js');
  const { llmRoutes } = await import('../llm.js');
  return createRequestPipelineApp().use(charactersRoutes).use(combatRoutes).use(llmRoutes);
});
const { LLMProviderService } = await importWithRealDb(
  () => import('../../../services/llm-provider-service.js'),
);
const { layOnHandsPool } = await importWithRealDb(
  () => import('../../../services/progression/paladin-features-service.js'),
);

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const DEAD = { currentHp: 0, isConscious: false, deathSavesFailures: 3 };
const DYING = { currentHp: 0, isConscious: false };

describeWithDb('Lay on Hands and the dead (#2306)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  let sessionId: string;
  let encounterId: string;
  let sheets: Record<string, string>;
  let seats: Record<string, string>;

  const clear = async () => {
    // Each typed turn counts against the day's free turns.
    await db.delete(aiUsage).where(eq(aiUsage.userId, userId));
    await db.delete(campaigns).where(eq(campaigns.userId, userId));
    await db.delete(characters).where(eq(characters.userId, userId));
  };

  /** Vera, a level 5 Paladin (25 points), beside Bram (dead) and Cole (dying), and two monsters. */
  const seat = async (inFight = true) => {
    // The story finds an ally by name among all of the player's characters.
    await clear();
    const [library] = await db
      .select({ id: classFeaturesLibrary.id })
      .from(classFeaturesLibrary)
      .where(
        and(
          eq(classFeaturesLibrary.className, 'Paladin'),
          eq(classFeaturesLibrary.featureName, 'Lay on Hands'),
        ),
      );
    if (!library) {
      await db.insert(classFeaturesLibrary).values({
        className: 'Paladin',
        featureName: 'Lay on Hands',
        levelAcquired: 1,
        description: 'test',
        usageType: 'action',
        usesPerRest: 'long_rest',
        usesCount: null,
      });
    }
    const [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('2306-camp') })
      .returning({ id: campaigns.id });
    const rows = await db
      .insert(characters)
      .values(
        ['Vera', 'Bram', 'Cole'].map((name) => ({
          userId,
          campaignId,
          name,
          class: name === 'Vera' ? 'Paladin' : 'Fighter',
          level: 5,
        })),
      )
      .returning({ id: characters.id, name: characters.name });
    sheets = Object.fromEntries(rows.map((row) => [row.name, row.id]));
    await db.insert(characterStats).values([
      { characterId: sheets.Vera!, maxHitPoints: 40, currentHitPoints: 40, armorClass: 16 },
      {
        characterId: sheets.Bram!,
        maxHitPoints: 40,
        currentHitPoints: 0,
        isConscious: false,
        deathSavesFailures: 3,
        vitalState: 'dead' as const,
      },
      {
        characterId: sheets.Cole!,
        maxHitPoints: 40,
        currentHitPoints: 0,
        isConscious: false,
        vitalState: 'dying' as const,
      },
    ]);
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId: sheets.Vera!, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    if (!inFight) return;
    [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const names = ['Vera', 'Bram', 'Cole', 'Goblin', 'Orc'];
    const seated = await db
      .insert(combatParticipants)
      .values(
        names.map((name, turnOrder) => ({
          encounterId,
          name,
          characterId: sheets[name] ?? null,
          participantType: sheets[name] ? 'player' : 'monster',
          turnOrder,
          initiative: 20 - turnOrder,
          armorClass: 12,
          maxHp: 40,
          speed: 30,
        })),
      )
      .returning({ id: combatParticipants.id, name: combatParticipants.name });
    seats = Object.fromEntries(seated.map((row) => [row.name, row.id]));
    const states: Record<string, object> = {
      Bram: DEAD,
      Cole: DYING,
      // An ordinary blow: 0 hit points and no death saves.
      Goblin: { currentHp: 0, isConscious: false },
    };
    await db.insert(combatParticipantStatus).values(
      names.map((name) => ({
        participantId: seats[name]!,
        currentHp: 40,
        maxHp: 40,
        isConscious: true,
        ...states[name],
      })),
    );
    const at = [
      [4, 4],
      [3, 4],
      [5, 4],
      [4, 5],
      [9, 9],
    ];
    const id = crypto.randomUUID();
    await db.insert(tacticalMaps).values({
      id,
      sessionId,
      active: true,
      state: {
        id,
        sessionId,
        width: 10,
        height: 10,
        round: 1,
        sceneDescription: 'A test yard.',
        cells: Array.from({ length: 10 }, () =>
          Array.from({ length: 10 }, () => ({
            terrain: 'floor' as const,
            blocksMovement: false,
            blocksSight: false,
            cover: 0 as const,
            elevation: 0,
          })),
        ),
        entities: names.map((name, index) => ({
          id: seats[name]!,
          slug: name.toLowerCase(),
          name,
          x: at[index]![0]!,
          y: at[index]![1]!,
          size: 'medium' as const,
          type: sheets[name] ? ('pc' as const) : ('monster' as const),
          speedFeet: 30,
          movementRemaining: 30,
        })),
      } satisfies TacticalMap,
    });
  };

  const call = async (method: string, path: string, body?: unknown) => {
    const response = await app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
    return { status: response.status, json: (await response.json()) as Json };
  };
  const lay = async (target: string, extra: object = { amount: 5 }) => {
    const [encounter] = await db
      .select({ version: combatEncounters.version })
      .from(combatEncounters)
      .where(eq(combatEncounters.id, encounterId));
    return call('POST', `/v1/combat/${encounterId}/intent`, {
      source: 'player',
      origin: 'action_bar',
      intent: {
        type: 'lay_on_hands',
        actorId: seats.Vera,
        targetId: seats[target],
        expectedVersion: encounter!.version,
        ...extra,
      },
    });
  };
  let reply = '';
  /** One typed turn. Returns what the DM is asked; what the client gets is in `reply`. */
  const typed = async (playerInput: string, inCombat = true): Promise<string> => {
    await db.insert(dialogueHistory).values({
      sessionId,
      speakerType: 'player',
      speakerId: sheets.Vera!,
      message: playerInput,
    });
    const prompts: string[] = [];
    const model = spyOn(LLMProviderService, 'generate').mockImplementation((async (request: {
      prompt: string;
    }) => {
      prompts.push(request.prompt);
      return {
        text: JSON.stringify({
          text: 'Vera kneels.',
          narration_segments: [],
          roll_requests: [],
          combat_transition: 'none',
          scene_spec: null,
          map_actions: [],
          handout_actions: [],
          combatants: [],
          combat_actions: [],
          options: [],
        }),
        provider: 'openrouter',
        model: 't/m',
      };
    }) as never);
    try {
      const { status, json } = await call('POST', '/v1/llm/generate', {
        prompt: playerInput,
        player_input: playerInput,
        sessionId,
        dmReply: { messageId: crypto.randomUUID(), inCombat },
        ...(inCombat
          ? {}
          : { combatEntry: { sessionId, player: { name: 'Vera', initiativeModifier: 0 } } }),
        provider: 'openrouter',
        requestType: 'user',
      });
      expect(status).toBe(200);
      reply = JSON.stringify(json);
      return prompts.join('\n');
    } finally {
      model.mockRestore();
    }
  };
  const points = async () => (await layOnHandsPool(sheets.Vera!, userId))!.remaining;
  const actionUsed = async () =>
    (
      await db
        .select({ used: combatParticipants.actionUsed })
        .from(combatParticipants)
        .where(eq(combatParticipants.id, seats.Vera!))
    )[0]!.used;
  const hpOf = async (name: string) =>
    (
      await db
        .select({ hp: combatParticipantStatus.currentHp })
        .from(combatParticipantStatus)
        .where(eq(combatParticipantStatus.participantId, seats[name]!))
    )[0]!.hp;

  beforeEach(() => seat());
  afterAll(async () => {
    await clear();
    await closeRealDb();
  });

  const rename = (seat: string, name: string) =>
    db.update(combatParticipants).set({ name }).where(eq(combatParticipants.id, seats[seat]!));

  const refusal = (name: string) => `${name} is dead. Lay on Hands cannot bring back the dead.`;

  test('the bar offers the dying ally and not the dead one', async () => {
    const { json } = await call('GET', `/v1/combat/${encounterId}/legal-actions`);
    const targets = (json.actions as Json[])
      .filter((action) => action.type === 'lay_on_hands')
      .map((action) => action.targetId);
    expect(targets).toContain(seats.Cole);
    expect(targets).not.toContain(seats.Bram);
  });

  test.each([{ amount: 5 }, { cure: 'poison' }])(
    'a dead ally from the bar (%o) is refused, and costs nothing; the dying one wakes',
    async (extra) => {
      const refused = await lay('Bram', extra);
      expect(refused.status).toBe(422);
      expect(refused.json).toMatchObject({
        error: refusal('Bram'),
        details: { reason: 'target_dead' },
      });
      expect([await points(), await actionUsed(), await hpOf('Bram')]).toEqual([25, false, 0]);

      expect((await lay('Cole')).status).toBe(200);
      expect([await points(), await actionUsed(), await hpOf('Cole')]).toEqual([20, true, 5]);
    },
  );

  test('typed in a fight: a dead ally and a dead monster stay dead, the dying ally wakes', async () => {
    for (const name of ['Bram', 'Goblin']) {
      expect(await typed(`I use Lay on Hands on ${name} for 5`)).toContain(refusal(name));
      expect([await points(), await hpOf(name)]).toEqual([25, 0]);
    }
    expect(await typed('I use Lay on Hands on Cole for 5')).toContain('restores 5 HP');
    expect([await points(), await hpOf('Cole')]).toEqual([20, 5]);
  });

  // Goblin is dead and Orc lives on this board; their names are changed to each pair.
  test.each([
    ['Dire Wolf', 'Wolf'],
    ['Half-Orc', 'Orc'],
    ['Goblin Boss', 'Goblin'],
    ['Goblin 1', 'Goblin 10'],
    ['Captain Dutch', 'Dutch'],
  ])('one name inside the other, in both directions: %s and %s', async (long, short) => {
    for (const [dead, living] of [
      [long, short],
      [short, long],
    ] as const) {
      await seat();
      await rename('Goblin', dead);
      await rename('Orc', living);
      await db
        .update(combatParticipantStatus)
        .set({ currentHp: 30 })
        .where(eq(combatParticipantStatus.participantId, seats.Orc!));
      for (const words of [dead, `the ${dead}`]) {
        expect(await typed(`I use Lay on Hands on ${words} for 5`)).toContain(refusal(dead));
        expect([await points(), await hpOf('Goblin'), await hpOf('Orc')]).toEqual([25, 0, 30]);
      }
      expect(await typed(`I use Lay on Hands on the ${living} for 5`)).toContain('restores 5 HP');
      expect([await points(), await hpOf('Goblin'), await hpOf('Orc')]).toEqual([20, 0, 35]);
    }
  });

  // Vera has 10 of 40 hit points, and so has the Orc.
  test.each([
    ['I use Lay on Hands and run to the orc', 'Vera'],
    ['I use Lay on Hands and run to Orc', 'Vera'],
    ['I use Lay on Hands, then I walk to Orc', 'Vera'],
    ['I use Lay on Hands', 'Vera'],
    ['I use Lay on Hands on myself and look to Orc', 'Vera'],
    ['I use Lay on Hands to heal myself for 5, then I step on to the orc', 'Vera'],
    ['I use Lay on Hands on the orc', 'Orc'],
    ['I use Lay on Hands to heal the orc and run to Cole', 'Orc'],
    ['I heal the orc with Lay on Hands', 'Orc'],
    ['I lay my hand on Orc and use Lay on Hands', 'Orc'],
    // Words between the feature and the name: the living one is healed, the dead one refused.
    ['I use Lay on Hands for 5 on Orc', 'Orc'],
    ['I use Lay on Hands (5 points) on Orc', 'Orc'],
    ['I use my Lay on Hands ability on Orc', 'Orc'],
    ['I use Lay on Hands again on Orc', 'Orc'],
    ['I use Lay on Hands, run to Orc', 'Vera'],
    ['I use Lay on Hands for 5 on Goblin', null],
    ['I use Lay on Hands (5 points) on Goblin', null],
    ['I use my Lay on Hands ability on Goblin', null],
    ['I use Lay on Hands again on Goblin', null],
    ['I use Lay on Hands to cure the poison on Goblin', null],
    ['I use Lay on Hands on the dead goblin', null],
    ['I heal the goblin with Lay on Hands and run to the orc', null],
  ])('typed in a fight: "%s" heals %s', async (words, healed) => {
    for (const name of ['Vera', 'Orc']) {
      await db
        .update(combatParticipantStatus)
        .set({ currentHp: 10 })
        .where(eq(combatParticipantStatus.participantId, seats[name]!));
    }
    const asked = await typed(words);
    expect(asked).toContain(healed ? 'HP to' : refusal('Goblin'));
    expect([(await hpOf('Vera')) > 10, (await hpOf('Orc')) > 10]).toEqual([
      healed === 'Vera',
      healed === 'Orc',
    ]);
    expect((await points()) < 25).toBe(healed !== null);
  });

  const QUESTION = 'Who do you heal with Lay on Hands? Name one creature. No points were spent.';
  // Cole is dying and Bram is dead; both are allies.
  test.each([
    ['I run to Cole and use Lay on Hands on him', 'HP to', 25],
    ['I kneel next to Cole and use Lay on Hands on him for 5', 'HP to', 5],
    ['I use Lay on Hands and restore 5 hp to Cole', 'HP to', 5],
    ['I use Lay on Hands and transfer 10 hit points to Cole', 'HP to', 10],
    ['I run to Bram and use Lay on Hands on him', refusal('Bram'), 0],
    ['I use Lay on Hands and restore 5 hp to Bram', refusal('Bram'), 0],
    ['I run past Bram to Cole and use Lay on Hands on him', QUESTION, 0],
    ['I use Lay on Hands on him', QUESTION, 0],
    ['I use Lay on Hands on nobody', QUESTION, 0],
  ])('typed in a fight: "%s" gives "%s"', async (words, told, healed) => {
    expect(await typed(words)).toContain(told);
    expect(reply).toContain(told);
    expect([await hpOf('Cole'), await points()]).toEqual([healed, 25 - healed]);
  });

  test('in a story: the sheet and the typed words refuse the dead, and the dying one wakes', async () => {
    await seat(false);
    const sheet = (name: string) =>
      call('POST', `/v1/characters/${sheets.Vera}/lay-on-hands`, {
        amount: 5,
        targetCharacterId: sheets[name],
      });
    const refused = await sheet('Bram');
    expect(refused.status).toBe(422);
    expect(refused.json).toMatchObject({ error: refusal('Bram') });
    expect(await points()).toBe(25);
    expect(await sheet('Cole')).toMatchObject({ status: 200 });
    expect(await points()).toBe(20);

    await typed('I use Lay on Hands on Bram for 5 hit points', false);
    expect(await points()).toBe(20);
    const lines = await db
      .select({ message: dialogueHistory.message })
      .from(dialogueHistory)
      .where(
        and(eq(dialogueHistory.sessionId, sessionId), eq(dialogueHistory.speakerType, 'system')),
      );
    expect(lines.map((line) => line.message)).toEqual([refusal('Bram')]);
    const [bram] = await db
      .select({ hp: characterStats.currentHitPoints, state: characterStats.vitalState })
      .from(characterStats)
      .where(eq(characterStats.characterId, sheets.Bram!));
    expect(bram).toEqual({ hp: 0, state: 'dead' });
  });
});
