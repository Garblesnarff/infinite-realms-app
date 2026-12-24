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
const app = hasRealDb
  ? createRequestPipelineApp()
      .group('/v1/combat', (group) => group.use(intentRoutes))
      .use(createTacticalMapRoutes())
  : null;
const { loadActiveTacticalMap, saveTacticalMap } = await importWithRealDb(
  () => import('../combat/tactical-map-store.js'),
);
const { CombatHPService } = await importWithRealDb(() => import('../combat-hp-service.js'));

type Foe = { name: string; x: number; y: number; hp?: number; size?: MapEntity['size'] };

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
          participantType: 'monster',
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
          type: 'monster' as const,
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
  /** Esme's Burning Hands, aimed at the row below her. */
  const burningHands = () =>
    app!.handle(
      new Request(`http://localhost/v1/sessions/${sessionId}/tactical-map/aoe-cast`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          phase: 'resolve',
          actorId: ids[0],
          spellId: 'burning-hands',
          origin: { x: 5, y: 4 },
          direction: { x: 0, y: 1 },
          slotLevel: 1,
        }),
      }),
    );
  const context = async (): Promise<string> => {
    const response = await app!.handle(
      new Request(`http://localhost/v1/sessions/${sessionId}/tactical-map/context/${ids[0]}`, {
        headers,
      }),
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
        level: 3,
        class: 'Wizard',
        preparedSpells: 'Burning Hands, Magic Missile',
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
      .values({ characterId, spellLevel: 1, totalSlots: 4, usedSlots: 0 });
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
        .where(eq(characterSpellSlots.characterId, characterId));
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
