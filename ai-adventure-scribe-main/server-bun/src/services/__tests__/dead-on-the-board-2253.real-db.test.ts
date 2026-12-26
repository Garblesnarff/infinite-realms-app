/**
 * #2253: the board never learned that a creature died. After a kill the next DM request said
 * "goblin-1 ... DEAD" in the turn order and "goblin-1 5ft melee" in the digest, and the body
 * blocked its square.
 *
 * Every kill here goes through the code that owns it (the player intent route, the area-cast
 * route, a creature's own turn, `applyDamage` for damage over time), and every read goes through
 * the real context route or the real map store, on real PostgreSQL.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL — see fixtures/real-db.ts.
 */
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';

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
  characterSpellSlots,
  characterStats,
  characters,
  combatEncounters,
  combatParticipantStatus,
  combatParticipants,
  gameSessions,
  inventoryItems,
  narrativeFacts,
  tacticalMaps,
} from '../../../../db/schema/index';
import { parseTacticalDigest } from '../../tactical/digest-parse.js';

import type { MapEntity, TacticalMap } from '../../tactical/types.js';

process.env.PORT ??= '8895';
process.env.CORS_ORIGIN ??= 'http://localhost:8895';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';
process.env.NODE_ENV ??= 'test';

const userId = testId('dead-board-user');
mock.module('../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId, email: 'player@example.test', plan: 'free' },
    error: null,
  }),
}));
const { createRequestPipelineApp } = await importWithRealDb(() => import('../../http-pipeline.js'));
const { intentRoutes } = await importWithRealDb(() => import('../../routes/v1/combat/intents.js'));
const { createTacticalMapRoutes } = await importWithRealDb(
  () => import('../../routes/v1/tactical-maps.js'),
);
const { llmRoutes } = await importWithRealDb(() => import('../../routes/v1/llm.js'));
const app = hasRealDb
  ? createRequestPipelineApp()
      .group('/v1/combat', (group) => group.use(intentRoutes))
      .use(createTacticalMapRoutes())
      .use(llmRoutes)
  : null;
const { loadActiveTacticalMap, saveTacticalMap } = await importWithRealDb(
  () => import('../combat/tactical-map-store.js'),
);
const { LLMProviderService } = await importWithRealDb(() => import('../llm-provider-service.js'));
const { CombatHPService } = await importWithRealDb(() => import('../combat-hp-service.js'));

type Foe = {
  name: string;
  x: number;
  y: number;
  hp?: number;
  size?: MapEntity['size'];
  /** On the hero's side: a player seat with death saves. */
  companion?: boolean;
};

describeWithDb('the board knows who is dead (#2253)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  let campaignId: string;
  let characterId: string;
  let sessionId: string;
  let encounterId: string;
  let ids: string[];
  const createdSessionIds: string[] = [];

  /** One hero at (5,4) and the given foes, on a 10x10 floor with walls where `walls` says. */
  const seat = async (foes: Foe[], walls: (x: number, y: number) => boolean = () => false) => {
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    createdSessionIds.push(sessionId);
    [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const rows = await db
      .insert(combatParticipants)
      .values([
        {
          encounterId,
          characterId,
          name: 'Esme',
          participantType: 'player',
          turnOrder: 0,
          initiative: 18,
          armorClass: 18,
          maxHp: 30,
          speed: 30,
        },
        ...foes.map((foe, index) => ({
          encounterId,
          name: foe.name,
          participantType: foe.companion ? 'player' : 'monster',
          turnOrder: index + 1,
          initiative: 9 - index,
          armorClass: 5,
          maxHp: 20,
          speed: 30,
        })),
      ])
      .returning({ id: combatParticipants.id, turnOrder: combatParticipants.turnOrder });
    ids = rows.sort((a, b) => a.turnOrder - b.turnOrder).map((row) => row.id);
    await db.insert(combatParticipantStatus).values([
      { participantId: ids[0]!, currentHp: 30, maxHp: 30, isConscious: true },
      ...foes.map((foe, index) => ({
        participantId: ids[index + 1]!,
        currentHp: foe.hp ?? 20,
        maxHp: 20,
        isConscious: true,
      })),
    ]);
    const common = { speedFeet: 30, movementRemaining: 30 };
    await saveTacticalMap({
      id: crypto.randomUUID(),
      sessionId,
      width: 10,
      height: 10,
      cells: Array.from({ length: 10 }, (_, y) =>
        Array.from({ length: 10 }, (_cell, x) => ({
          terrain: walls(x, y) ? ('wall' as const) : ('floor' as const),
          blocksMovement: walls(x, y),
          blocksSight: walls(x, y),
          cover: 0 as const,
          elevation: 0,
        })),
      ),
      entities: [
        { id: ids[0]!, name: 'Esme', x: 5, y: 4, size: 'medium', type: 'pc', ...common },
        ...foes.map((foe, index) => ({
          id: ids[index + 1]!,
          name: foe.name,
          x: foe.x,
          y: foe.y,
          size: foe.size ?? ('medium' as const),
          type: foe.companion ? ('pc' as const) : ('monster' as const),
          ...common,
        })),
      ],
      round: 1,
      sceneDescription: 'A test yard.',
    });
  };

  const headers = { authorization: `Bearer ${userId}`, 'content-type': 'application/json' };
  const intent = async (body: Record<string, unknown>, phase?: 'propose') => {
    const [encounter] = await db
      .select({ version: combatEncounters.version })
      .from(combatEncounters)
      .where(eq(combatEncounters.id, encounterId));
    return app!.handle(
      new Request(`http://localhost/v1/combat/${encounterId}/intent`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          intent: { ...body, expectedVersion: encounter!.version },
          source: 'player',
          origin: 'action_bar',
          ...(phase ? { phase } : {}),
        }),
      }),
    );
  };
  const strike = (target: number) => {
    spyOn(Math, 'random').mockReturnValue(0.9);
    return intent({ type: 'attack', actorId: ids[0], targetId: ids[target] });
  };
  /** An area spell of Esme's. Without an aim it goes from her down the row below. */
  const castArea = (
    spellId: string,
    aim: { origin: { x: number; y: number }; direction: { x: number; y: number } | null } = {
      origin: { x: 5, y: 4 },
      direction: { x: 0, y: 1 },
    },
    slotLevel = 1,
    phase = 'resolve',
  ) =>
    app!.handle(
      new Request(`http://localhost/v1/sessions/${sessionId}/tactical-map/aoe-cast`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          phase,
          actorId: ids[0],
          spellId,
          ...aim,
          slotLevel,
        }),
      }),
    );
  const burningHands = () => castArea('burning-hands');
  const context = async (query = ''): Promise<string> => {
    const response = await app!.handle(
      new Request(
        `http://localhost/v1/sessions/${sessionId}/tactical-map/context/${ids[0]}${query}`,
        { headers },
      ),
    );
    return ((await response.json()) as { tacticalContext: string }).tacticalContext;
  };

  beforeEach(async () => {
    if (campaignId) return;
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('dead-board-camp') })
      .returning({ id: campaigns.id });
    [{ id: characterId }] = await db
      .insert(characters)
      .values({
        userId,
        campaignId,
        name: 'Esme',
        level: 5,
        class: 'Wizard',
        cantrips: 'Eldritch Blast, Sacred Flame',
        preparedSpells:
          'Burning Hands, Magic Missile, Fireball, Thunderwave, Healing Word, Mass Healing Word',
      })
      .returning({ id: characters.id });
    await db.insert(characterStats).values({
      characterId,
      strength: 14,
      armorClass: 18,
      maxHitPoints: 30,
      currentHitPoints: 30,
      speed: 30,
    });
    await db
      .insert(characterSpellSlots)
      .values(
        [1, 3].map((spellLevel) => ({ characterId, spellLevel, totalSlots: 20, usedSlots: 0 })),
      );
    await db.insert(inventoryItems).values({
      characterId,
      name: 'Longsword',
      itemType: 'weapon',
      isEquipped: true,
    });
  });

  afterEach(() => {
    (Math.random as unknown as { mockRestore?: () => void }).mockRestore?.();
  });

  afterAll(async () => {
    await db.delete(aiUsage).where(eq(aiUsage.userId, userId));
    if (createdSessionIds.length) {
      await db.delete(narrativeFacts).where(inArray(narrativeFacts.sessionId, createdSessionIds));
      await db.delete(tacticalMaps).where(inArray(tacticalMaps.sessionId, createdSessionIds));
      await db
        .delete(combatEncounters)
        .where(inArray(combatEncounters.sessionId, createdSessionIds));
      await db.delete(gameSessions).where(inArray(gameSessions.id, createdSessionIds));
    }
    if (characterId) await db.delete(characters).where(eq(characters.id, characterId));
    if (campaignId) await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  const poison = (target: number, damageAmount = 50) =>
    CombatHPService.applyDamage(
      ids[target]!,
      encounterId,
      { damageAmount, damageType: 'poison', sourceDescription: 'poison' },
      userId,
    );
  const token = async (index: number) =>
    (await loadActiveTacticalMap(sessionId))!.entities.find((entity) => entity.id === ids[index])!;
  /** The digest lines, without the ACTIVE line. */
  const digestOf = (request: string): string[] =>
    request.split('TACTICAL DIGEST\n')[1]!.split('TURN AUTHORITY')[0]!.trim().split('\n').slice(1);
  const lineWith = (request: string, text: string): string =>
    request.split('\n').find((line) => line.includes(text)) ?? '';

  test('two foes with one name: the dead one leaves the digest, the map text and the anchor', async () => {
    await seat([
      { name: 'Goblin', x: 6, y: 4, hp: 1 },
      { name: 'Goblin', x: 7, y: 4 },
    ]);
    const killed = await strike(1);
    expect(killed.status).toBe(200);
    expect((await killed.json()).result).toMatchObject({ targetIsDead: true });

    const request = await context();
    // No cover either: the body does not stand between Esme and the second goblin.
    expect(digestOf(request)).toEqual([
      'esme|Esme@5,4 mv30/30 vs[goblin-2:10ft/LoS/c0/range]',
      'goblin-2|Goblin@7,4 mv30/30 vs[esme:10ft/LoS/c0/range]',
    ]);
    expect(lineWith(request, '04 ')).toBe('04 .....P.M..');
    expect(lineWith(request, 'Scene anchor')).toEndWith('esme@(5,4) mv30/30; goblin-2 10ft.');
    // The one place that tells of him, and it says that he is dead.
    expect(request.match(/goblin-1/g)).toHaveLength(1);
    expect(lineWith(request, 'goblin-1')).toContain('0/20 HP | action:available DEAD');
    // The reader of the request still knows his name, from the turn order the route wrote.
    const digest = parseTacticalDigest(`<tactical_context>${request}</tactical_context>`)!;
    expect([...digest.dead]).toEqual([['goblin-1', 'Goblin']]);
    expect([...digest.entities.keys()]).toEqual(['esme', 'goblin-2']);
  });

  test('the hero walks onto the body, and the client still gets both tokens', async () => {
    await seat([
      { name: 'Goblin', x: 6, y: 4, hp: 1 },
      { name: 'Goblin', x: 9, y: 9 },
    ]);
    await strike(1);
    const moved = await intent({ type: 'move', actorId: ids[0], x: 6, y: 4 });
    expect(moved.status).toBe(200);

    const response = await app!.handle(
      new Request(`http://localhost/v1/sessions/${sessionId}/tactical-map`, { headers }),
    );
    const { entities } = (await response.json()) as TacticalMap;
    expect(entities.slice(0, 2)).toEqual([
      expect.objectContaining({ slug: 'esme', x: 6, y: 4 }),
      expect.objectContaining({ slug: 'goblin-1', x: 6, y: 4, isLiving: false }),
    ]);
    expect(entities.filter((entity) => 'isLiving' in entity)).toHaveLength(1);
    expect(lineWith(await context(), '04 ')).toBe('04 ......P...');
  });

  test.each([
    { size: 'medium' as const, body: { x: 6, y: 4 } },
    { size: 'large' as const, body: { x: 6, y: 3 } },
  ])('a $size body on the only path of a corridor is no wall', async ({ size, body }) => {
    // Rows 3 and 4 are open; for the medium body only row 4 is.
    const open = size === 'large' ? [3, 4] : [4];
    await seat(
      [
        { name: 'Ogre', ...body, hp: 1, size },
        { name: 'Goblin', x: 9, y: 4 },
      ],
      (_x, y) => !open.includes(y),
    );
    const refused = await intent({ type: 'move', actorId: ids[0], x: 8, y: 4 });
    expect(refused.status).toBe(422);
    await poison(1);
    const moved = await intent({ type: 'move', actorId: ids[0], x: 8, y: 4 });
    expect(moved.status).toBe(200);
    expect(await token(0)).toMatchObject({ x: 8, y: 4 });
  });

  test('an attack or a spell on a body is refused, and costs nothing', async () => {
    await seat([
      { name: 'Goblin', x: 6, y: 4, hp: 1 },
      { name: 'Orc', x: 7, y: 4 },
    ]);
    await poison(1);
    const spent = async () => {
      const [row] = await db
        .select({ action: combatParticipants.actionUsed })
        .from(combatParticipants)
        .where(eq(combatParticipants.id, ids[0]!));
      const [slots] = await db
        .select({ used: characterSpellSlots.usedSlots })
        .from(characterSpellSlots)
        .where(eq(characterSpellSlots.characterId, characterId))
        .orderBy(characterSpellSlots.spellLevel);
      return { ...row, ...slots };
    };
    const before = await spent();
    const missile = {
      type: 'spell',
      actorId: ids[0],
      targetIds: [ids[1]],
      spellId: 'magic-missile',
      spellName: 'Magic Missile',
      slotLevel: 1,
    };
    for (const response of [
      await strike(1),
      await intent(missile),
      await intent({ type: 'attack', actorId: ids[0], targetId: ids[1] }, 'propose'),
      await intent(missile, 'propose'),
    ]) {
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        error: 'Goblin is already dead. Choose another target.',
        details: { reason: 'target_dead' },
      });
    }
    expect(await spent()).toEqual(before);
    expect(before.action).toBe(false);
    // The living one beside him can still be struck with the same action.
    await intent({ type: 'move', actorId: ids[0], x: 6, y: 4 });
    expect((await strike(2)).status).toBe(200);
  });

  // Only the model is a stub: the board is the real context route's, the reply goes through the
  // real generate route.
  const typed = async (playerInput: string) => {
    const gameState = {
      isInCombat: true,
      encounterId,
      currentTurnPlayerId: ids[0],
      participants: [{ id: ids[0], name: 'Esme', type: 'player' }],
    };
    const request = await context();
    const model = spyOn(LLMProviderService, 'generate').mockImplementation((async () => ({
      text: JSON.stringify({
        text: 'Esme raises her blade.',
        options: [],
        map_actions: [],
        combat_transition: 'none',
        roll_requests: [],
        combat_actions: [],
      }),
      provider: 'openrouter',
      model: 't/m',
    })) as never);
    try {
      const response = await app!.handle(
        new Request('http://localhost/v1/llm/generate', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            prompt:
              `<tactical_context>\n${request}\n</tactical_context>\n` +
              `<immutable_game_state>${JSON.stringify(gameState)}</immutable_game_state>\n\n` +
              `<player_input>\n${playerInput}\n</player_input>`,
            sessionId,
            provider: 'openrouter',
            requestType: 'user',
            dmReply: { messageId: crypto.randomUUID(), inCombat: true, narrationGated: true },
          }),
        }),
      );
      expect(response.status).toBe(200);
      const { text } = (await response.json()) as { text: string };
      return JSON.parse(text) as { text: string; combat_actions: Array<{ target_ids: string[] }> };
    } finally {
      model.mockRestore();
    }
  };

  test('typed words for a dead foe ask the player, and never go to a living one', async () => {
    await seat([
      { name: 'Dutch Pellam', x: 6, y: 4, hp: 1 },
      { name: 'Orc', x: 9, y: 4 },
    ]);
    await poison(1);
    expect(await typed('I attack Dutch')).toMatchObject({
      text: 'Dutch Pellam is already dead. Who do you aim at?',
      combat_actions: [],
    });
    await seat([
      { name: 'Goblin', x: 6, y: 4, hp: 1 },
      { name: 'Goblin', x: 7, y: 4 },
    ]);
    await poison(1);
    expect(await typed('I attack the dead goblin')).toMatchObject({
      text: 'Goblin 1 is already dead. Who do you aim at?',
      combat_actions: [],
    });
    expect((await typed('I attack the goblin')).combat_actions[0]!.target_ids).toEqual([
      'goblin-2',
    ]);
    const clicked = await strike(1);
    expect((await clicked.json()).error).toBe('Goblin 1 is already dead. Choose another target.');
    // One name inside the other, a creature with no name, and the cap of the route.
    await seat([
      { name: 'Dire Wolf', x: 6, y: 4, hp: 1 },
      { name: 'Wolf', x: 7, y: 4 },
    ]);
    await poison(1);
    for (const words of ['I attack the dire wolf', 'I attack the corpse']) {
      expect(await typed(words)).toMatchObject({
        text: 'Dire Wolf is already dead. Who do you aim at?',
        combat_actions: [],
      });
    }
    const started = performance.now();
    const long = `${'I walk on, '.repeat(1800)}I attack the dire wolf.`;
    expect((await typed(long)).text).toBe('Dire Wolf is already dead. Who do you aim at?');
    expect(performance.now() - started).toBeLessThan(3000);
  });

  test('the DM cannot walk a body across the board, and is told that he is dead', async () => {
    await seat([
      { name: 'Goblin', x: 6, y: 4, hp: 1 },
      { name: 'Orc', x: 9, y: 9 },
    ]);
    await poison(1);
    const response = await app!.handle(
      new Request(`http://localhost/v1/sessions/${sessionId}/tactical-map/dm-actions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          actions: ['goblin', 'orc'].map((entityId) => ({
            action: 'move',
            entityId,
            x: 8,
            y: entityId === 'orc' ? 8 : 4,
            changes: null,
          })),
        }),
      }),
    );
    expect(response.status).toBe(200);
    expect(((await response.json()) as { degraded: unknown[] }).degraded).toEqual([
      { reason: 'actor_dead', entityId: 'goblin', message: 'goblin is dead and cannot move' },
    ]);
    expect(await token(1)).toMatchObject({ x: 6, y: 4 });
    expect(await token(2)).toMatchObject({ x: 8, y: 8 });
    expect(await context()).toContain('goblin is dead and cannot move');
  });

  test('healing makes him living again with no extra step, and he can leave a shared square', async () => {
    await seat([
      { name: 'Goblin', x: 6, y: 4, hp: 1 },
      { name: 'Goblin', x: 9, y: 9 },
    ]);
    await strike(1);
    // This save writes `isLiving: false` into the row: the next read must not believe it.
    await intent({ type: 'move', actorId: ids[0], x: 6, y: 4 });
    await CombatHPService.healDamage(ids[1]!, encounterId, 5, 'a cure', userId);

    expect(await token(1)).not.toHaveProperty('isLiving');
    expect(digestOf(await context()).map((line) => line.split('|')[0])).toEqual([
      'esme',
      'goblin-1',
      'goblin-2',
    ]);
    const moved = await intent({ type: 'move', actorId: ids[0], x: 5, y: 4 });
    expect(moved.status).toBe(200);
    // He is living, so his square is his own again.
    expect((await intent({ type: 'move', actorId: ids[0], x: 6, y: 4 })).status).toBe(422);
  });

  test("a hero put down by a creature's own turn is dying, not dead: he stays in the digest", async () => {
    await seat([{ name: 'Goblin', x: 6, y: 4 }]);
    await db
      .update(combatParticipants)
      .set({
        monsterAttack: {
          source: 'authored',
          attacks: [
            {
              name: 'Scimitar',
              attackBonus: 20,
              damageDice: '1d1',
              damageBonus: 2,
              damageType: 'slashing',
              ranged: false,
              normalRange: 5,
            },
          ],
        },
      })
      .where(eq(combatParticipants.id, ids[1]!));
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: 1 })
      .where(eq(combatParticipantStatus.participantId, ids[0]!));
    spyOn(Math, 'random').mockReturnValue(0.8);
    expect((await intent({ type: 'end_turn', actorId: ids[0] })).status).toBe(200);

    const request = await context();
    expect(lineWith(request, '| Esme |')).toContain('0/30 HP');
    expect(lineWith(request, '| Esme |')).toContain('UNCONSCIOUS and DYING');
    expect(digestOf(request)[0]).toStartWith('esme|Esme@5,4');
    expect(await token(0)).not.toHaveProperty('isLiving');
  });

  test('a knocked-out foe and one that fled stay on the board as before', async () => {
    await seat([
      { name: 'Sleeper', x: 6, y: 4 },
      { name: 'Runner', x: 7, y: 4 },
    ]);
    // What a melee knockout writes: 0 HP and a full success tally.
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: 0, isConscious: false, deathSavesSuccesses: 3 })
      .where(eq(combatParticipantStatus.participantId, ids[1]!));
    await db
      .update(combatParticipants)
      .set({ isActive: false })
      .where(eq(combatParticipants.id, ids[2]!));

    expect(digestOf(await context()).map((line) => line.split('|')[0])).toEqual([
      'esme',
      'sleeper',
      'runner',
    ]);
    expect((await intent({ type: 'move', actorId: ids[0], x: 6, y: 4 })).status).toBe(422);
  });

  test('an area spell lists the living only, and one that covers only a body is refused', async () => {
    await seat([
      { name: 'Goblin', x: 5, y: 5, hp: 1 },
      { name: 'Orc', x: 5, y: 6 },
    ]);
    await poison(1);
    spyOn(Math, 'random').mockReturnValue(0.01);
    const both = await burningHands();
    expect(both.status).toBe(200);
    expect((await both.json()).delta.targets).toEqual([
      expect.objectContaining({ entityId: ids[2] }),
    ]);

    // Down the cone lies the body alone; the orc stands beside the caster, outside it.
    await seat([
      { name: 'Goblin', x: 5, y: 5, hp: 1 },
      { name: 'Orc', x: 4, y: 3 },
    ]);
    await poison(1);
    const onlyBody = await burningHands();
    expect(onlyBody.status).toBe(422);
    expect((await onlyBody.json()).details.reason).toBe('aoe_no_targets');
  });

  test('the last foe dies: the fight ends, the board goes, and the kill is still told', async () => {
    await seat([{ name: 'Goblin', x: 6, y: 4, hp: 1 }]);
    expect((await strike(1)).status).toBe(200);
    expect(await loadActiveTacticalMap(sessionId)).toBeNull();
    const request = await context();
    expect(request).toContain('Goblin is now at 0 HP and is DEAD');
    expect(request).not.toContain('TACTICAL DIGEST');
  });

  // The telling is a second reader of the board (#2236): it is asked right after the kill.
  test('the telling of the turn that killed him does not list him either', async () => {
    await seat([
      { name: 'Goblin', x: 6, y: 4, hp: 1 },
      { name: 'Goblin', x: 7, y: 4 },
    ]);
    await context();
    await strike(1);
    const telling = await context('?telling=1');
    expect(digestOf(telling)).toEqual([
      'esme|Esme@5,4 mv30/30 vs[goblin-2:10ft/LoS/c0/range]',
      'goblin-2|Goblin@7,4 mv30/30 vs[esme:10ft/LoS/c0/range]',
    ]);
    expect(lineWith(telling, '04 ')).toBe('04 .....P.M..');
    expect(lineWith(telling, 'Scene anchor')).toEndWith('esme@(5,4) mv30/30; goblin-2 10ft.');
  });

  const cast = (spellName: string, targets: number[], slotLevel?: number) =>
    intent({
      type: 'spell',
      actorId: ids[0],
      targetIds: targets.map((target) => ids[target]),
      spellId: spellName.toLowerCase().replaceAll(' ', '-'),
      spellName,
      ...(slotLevel ? { slotLevel } : {}),
    });

  test.each([
    { how: 'a beam', kill: () => cast('Eldritch Blast', [1, 2]), random: 0.9 },
    { how: 'a dart', kill: () => cast('Magic Missile', [1, 2], 1), random: 0.9 },
    { how: 'a failed save', kill: () => cast('Sacred Flame', [1]), random: 0.01 },
    {
      how: 'a burst',
      kill: () => castArea('fireball', { origin: { x: 9, y: 9 }, direction: null }, 3),
      random: 0.01,
    },
  ])('$how that kills takes him off the list', async ({ kill, random }) => {
    await seat([
      { name: 'Goblin', x: 9, y: 8, hp: 1 },
      { name: 'Orc', x: 8, y: 9 },
    ]);
    spyOn(Math, 'random').mockReturnValue(random);
    expect((await kill()).status).toBe(200);
    expect(await token(1)).toMatchObject({ isLiving: false });
    expect(await token(2)).not.toHaveProperty('isLiving');
    expect(digestOf(await context()).map((line) => line.split('|')[0])).toEqual(['esme', 'orc']);
  });

  test('a burst names the living only on its card, and one over a body alone is refused', async () => {
    await seat([
      { name: 'Goblin', x: 9, y: 8, hp: 1 },
      { name: 'Orc', x: 9, y: 9 },
    ]);
    await poison(1);
    const aim = { origin: { x: 9, y: 9 }, direction: null };
    const card = await castArea('fireball', aim, 3, 'propose');
    expect(card.status).toBe(200);
    expect((await card.json()).preview.targets).toEqual([
      expect.objectContaining({ id: ids[2], name: 'Orc' }),
    ]);
    const map = (await loadActiveTacticalMap(sessionId))!;
    map.entities.find((entity) => entity.id === ids[2])!.y = 0;
    await saveTacticalMap(map);
    const onlyBody = await castArea('fireball', aim, 3, 'propose');
    expect(onlyBody.status).toBe(422);
    expect((await onlyBody.json()).details.reason).toBe('aoe_no_targets');
  });

  test('Thunderwave pushes the living one over the body that the same cast made', async () => {
    await seat([
      { name: 'Orc', x: 5, y: 5 },
      { name: 'Goblin', x: 5, y: 6, hp: 1 },
    ]);
    // Damage and saves are low: the goblin has 1 hit point and dies, the orc is pushed.
    spyOn(Math, 'random').mockReturnValue(0.01);
    expect((await castArea('thunderwave')).status).toBe(200);
    expect(await token(2)).toMatchObject({ x: 5, y: 6, isLiving: false });
    expect(await token(1)).toMatchObject({ x: 5, y: 7 });
  });

  test.each([
    { checkKind: 'shove', shoveOutcome: 'push' },
    { checkKind: 'shove', shoveOutcome: 'prone' },
    { checkKind: 'grapple' },
    { checkKind: 'parley' },
  ])('a $checkKind of a body is refused, and costs nothing', async (check) => {
    await seat([
      { name: 'Goblin', x: 6, y: 4, hp: 1 },
      { name: 'Orc', x: 5, y: 5 },
    ]);
    await poison(1);
    const attempt = (target: number) =>
      intent({ type: 'check', actorId: ids[0], targetId: ids[target], d20: 20, ...check });
    const refused = await attempt(1);
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({
      error: 'Goblin is already dead. Choose another target.',
      details: { reason: 'target_dead' },
    });
    expect(await token(1)).toMatchObject({ x: 6, y: 4 });
    // The action is still there for the living one.
    expect((await attempt(2)).status).toBe(200);
  });

  test('a healing word wakes a dying companion, who was never off the list', async () => {
    await seat([
      { name: 'Bram', x: 6, y: 4, companion: true },
      { name: 'Orc', x: 9, y: 9 },
    ]);
    const list = async () => digestOf(await context()).map((line) => line.split('|')[0]);
    await poison(1, 20);
    expect(await token(1)).not.toHaveProperty('isLiving');
    expect(await list()).toEqual(['esme', 'bram', 'orc']);
    expect((await cast('Healing Word', [1], 1)).status).toBe(200);
    expect(await list()).toEqual(['esme', 'bram', 'orc']);
    expect(lineWith(await context(), '| Bram |')).not.toContain('UNCONSCIOUS');
  });

  test('a healing spell keeps its own words for the dead, and a group one passes over him', async () => {
    await seat([
      { name: 'Bram', x: 6, y: 4, companion: true, hp: 5 },
      { name: 'Cole', x: 5, y: 5, companion: true, hp: 5 },
      { name: 'Orc', x: 9, y: 9 },
    ]);
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: 0, isConscious: false, deathSavesFailures: 3 })
      .where(eq(combatParticipantStatus.participantId, ids[1]!));
    const alone = await cast('Healing Word', [1], 1);
    expect(alone.status).toBe(422);
    expect((await alone.json()).details.reason).toBe('heal_target_dead');
    expect((await cast('Mass Healing Word', [1, 2], 3)).status).toBe(200);
    expect(await token(1)).toMatchObject({ isLiving: false });
    expect(digestOf(await context()).map((line) => line.split('|')[0])).toEqual([
      'esme',
      'cole',
      'orc',
    ]);
  });

  test('the Move chip goes to the nearest living foe, and the body beside the hero does not strike', async () => {
    await seat([
      { name: 'Goblin', x: 6, y: 4, hp: 1 },
      { name: 'Orc', x: 1, y: 4 },
    ]);
    await poison(1);
    const response = await app!.handle(
      new Request(`http://localhost/v1/combat/${encounterId}/legal-actions`, { headers }),
    );
    const { actions } = (await response.json()) as { actions: Array<Record<string, unknown>> };
    expect(actions.find((action) => action.type === 'move')).toMatchObject({ x: 2 });

    spyOn(Math, 'random').mockReturnValue(0.9);
    expect((await intent({ type: 'move', actorId: ids[0], x: 3, y: 4 })).status).toBe(200);
    expect(lineWith(await context(), '| Esme |')).toContain('30/30 HP');
  });

  test('a thing with no combatant row keeps what it was placed with', async () => {
    await seat([{ name: 'Goblin', x: 9, y: 9 }]);
    const map = (await loadActiveTacticalMap(sessionId))!;
    map.entities.push({
      id: 'statue',
      name: 'Statue',
      x: 6,
      y: 4,
      size: 'medium',
      type: 'object',
      speedFeet: 0,
      movementRemaining: 0,
      isLiving: false,
    });
    await saveTacticalMap(map);
    expect((await intent({ type: 'move', actorId: ids[0], x: 6, y: 4 })).status).toBe(422);
    expect(lineWith(await context(), '04 ')).toBe('04 .....PX...');
  });
});
