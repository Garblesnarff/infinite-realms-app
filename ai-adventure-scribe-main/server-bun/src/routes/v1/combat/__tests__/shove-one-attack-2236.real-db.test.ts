/**
 * #2236: a shove and a grapple take ONE attack of the Attack action (SRD 5.1), through the real
 * intent and legal-actions routes and a real database. Only the sign-in is stubbed.
 */
import { afterAll, beforeAll, beforeEach, expect, it, mock } from 'bun:test';
import { and, eq, sql } from 'drizzle-orm';
import { Elysia } from 'elysia';

import {
  campaigns,
  characterFeatures,
  characters,
  characterStats,
  classFeaturesLibrary,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  gameSessions,
  inventoryItems,
  tacticalMaps,
} from '../../../../../../db/schema/index';
import { combatCheckMenuIntentBody } from '../../../../../../shared/test-fixtures/combat-check-menu-intent';
import { HERO_AFTER_SURGE_SHOVE_WIRE } from '../../../../../../shared/test-fixtures/hero-after-surge-shove';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../../services/__tests__/fixtures/real-db.js';

const userId = testId('shove-one-attack');
mock.module('../../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId, email: 'user@example.test', plan: 'free' },
    error: null,
  }),
}));

const { createRequestPipelineApp } = await importWithRealDb(
  () => import('../../../../http-pipeline.js'),
);
const { intentRoutes } = await importWithRealDb(() => import('../intents.js'));
const { heroAttacksLeft } = await importWithRealDb(
  () => import('../../../../services/dm/hero-attacks-left.js'),
);
const app = hasRealDb
  ? createRequestPipelineApp().use(new Elysia({ prefix: '/v1/combat' }).use(intentRoutes))
  : null;

interface MenuAction {
  type: string;
  checkKind?: string;
  weaponId?: string;
  label?: string;
}

describeWithDb('#2236 a shove takes one attack of the Attack action', () => {
  const db = hasRealDb ? realDb() : (null as never);
  let campaignId = '';
  let characterId = '';
  let sessionId = '';
  let encounterId = '';
  let heroId = '';
  let goblinId = '';

  const request = async (path: string, body?: unknown): Promise<Response> =>
    app!.handle(
      new Request(`http://localhost/v1/combat/${encounterId}/${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
  const menu = async (): Promise<MenuAction[]> =>
    ((await (await request('legal-actions')).json()) as { actions: MenuAction[] }).actions;
  const types = async (): Promise<string[]> => [
    ...new Set((await menu()).map((action) => action.checkKind ?? action.type)),
  ];
  const intent = async (body: Record<string, unknown>): Promise<number> =>
    (
      await request('intent', {
        intent: { actorId: heroId, ...body },
        source: 'dm',
        origin: 'typed',
      })
    ).status;
  const shove = async (kind: 'shove' | 'grapple' = 'shove', d20 = 20): Promise<number> => {
    const { status } = await request(
      'intent',
      combatCheckMenuIntentBody(kind, {
        actorId: heroId,
        targetId: goblinId,
        d20,
        ...(kind === 'shove' ? { shoveOutcome: 'prone' as const } : {}),
      }),
    );
    return status;
  };
  const weaponId = async (name: string): Promise<string> =>
    (await menu()).find((action) => action.type === 'attack' && action.label?.includes(name))!
      .weaponId!;
  const attack = (weapon: string, offHand = false): Promise<number> =>
    intent({ type: 'attack', targetId: goblinId, weaponId: weapon, d20: 15, offHand });
  const turn = async () => {
    const [row] = await db
      .select({
        action: combatParticipants.actionUsed,
        bonus: combatParticipants.bonusActionUsed,
      })
      .from(combatParticipants)
      .where(eq(combatParticipants.id, heroId));
    return row;
  };
  const isLevel = (level: number) =>
    db
      .update(characters)
      .set({ level, classLevels: [{ className: 'Fighter', level }] })
      .where(eq(characters.id, characterId));

  beforeAll(async () => {
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('shove-one-attack') })
      .returning({ id: campaigns.id });
  });
  beforeEach(async () => {
    [{ id: characterId }] = await db
      .insert(characters)
      .values({
        userId,
        ownerId: userId,
        campaignId,
        name: 'Hero',
        class: 'Fighter',
        level: 5,
        classLevels: [{ className: 'Fighter', level: 5 }],
      })
      .returning({ id: characters.id });
    await db.insert(characterStats).values({
      characterId,
      strength: 16,
      dexterity: 12,
      maxHitPoints: 40,
      currentHitPoints: 40,
      speed: 30,
      armorClass: 16,
    });
    await db.insert(inventoryItems).values(
      ['Shortsword', 'Dagger'].map((name) => ({
        characterId,
        name,
        itemType: 'weapon',
        isEquipped: true,
      })),
    );
    const [surge] = await db
      .select({ id: classFeaturesLibrary.id })
      .from(classFeaturesLibrary)
      .where(
        and(
          eq(classFeaturesLibrary.className, 'Fighter'),
          eq(classFeaturesLibrary.featureName, 'Action Surge'),
        ),
      );
    await db
      .insert(characterFeatures)
      .values({ characterId, featureId: surge.id, usesRemaining: 1, acquiredAtLevel: 2 });
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const seat = { encounterId, speed: 30 };
    [{ id: heroId }, { id: goblinId }] = await db
      .insert(combatParticipants)
      .values([
        {
          ...seat,
          characterId,
          name: 'Hero',
          participantType: 'player',
          turnOrder: 0,
          initiative: 20,
          armorClass: 16,
          maxHp: 40,
        },
        {
          ...seat,
          name: 'Goblin',
          participantType: 'monster',
          turnOrder: 1,
          initiative: 5,
          armorClass: 1,
          maxHp: 500,
        },
      ])
      .returning({ id: combatParticipants.id });
    await db.insert(combatParticipantStatus).values([
      { participantId: heroId, currentHp: 40, maxHp: 40, isConscious: true },
      { participantId: goblinId, currentHp: 500, maxHp: 500, isConscious: true },
    ]);
    const token = { y: 4, size: 'medium', speedFeet: 30, movementRemaining: 30 };
    await db.insert(tacticalMaps).values({
      sessionId,
      state: {
        id: testId('shove-map'),
        sessionId,
        width: 12,
        height: 10,
        cells: Array.from({ length: 10 }, () =>
          Array.from({ length: 12 }, () => ({
            terrain: 'floor',
            blocksMovement: false,
            blocksSight: false,
            cover: 0,
            elevation: 0,
          })),
        ),
        entities: [
          { ...token, id: heroId, name: 'Hero', type: 'pc', x: 4 },
          { ...token, id: goblinId, name: 'Goblin', type: 'monster', x: 5 },
        ],
        round: 1,
        sceneDescription: 'shove fixture',
      },
      active: true,
    });
  });
  afterAll(async () => {
    await db.delete(characters).where(eq(characters.campaignId, campaignId));
    if (campaignId) await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  it.each(['shove', 'grapple'] as const)(
    'Extra Attack: a %s, then one attack, and then the action is done',
    async (kind) => {
      const sword = await weaponId('Shortsword');
      expect(await shove(kind)).toBe(200);
      expect(await turn()).toEqual({ action: true, bonus: false });
      expect(await heroAttacksLeft(sessionId, userId)).toBe(1);
      // An attack, a grapple or a shove is left, and nothing that takes the whole action.
      const left = await types();
      expect(left).toEqual(expect.arrayContaining(['attack', 'shove', 'grapple']));
      for (const whole of ['dash', 'dodge', 'disengage', 'hide']) expect(left).not.toContain(whole);
      expect(await attack(sword)).toBe(200);
      expect(await heroAttacksLeft(sessionId, userId)).toBe(0);
      expect(await shove()).toBe(422);
      expect(await attack(sword)).toBe(422);
      expect(await types()).not.toContain('shove');
    },
  );

  it('an attack and then a shove; two shoves; a lost shove takes its attack too', async () => {
    const sword = await weaponId('Shortsword');
    expect([await attack(sword), await shove(), await shove()]).toEqual([200, 200, 422]);
    await db
      .update(combatEncounters)
      .set({ currentRound: 2 })
      .where(eq(combatEncounters.id, encounterId));
    await db
      .update(combatParticipants)
      .set({ actionUsed: false })
      .where(eq(combatParticipants.id, heroId));
    expect([await shove('shove', 1), await shove('shove', 1), await shove()]).toEqual([
      200, 200, 422,
    ]);
  });

  it('with no Extra Attack a shove is the whole action, as before', async () => {
    await isLevel(1);
    const sword = await weaponId('Shortsword');
    expect([await shove(), await attack(sword), await shove()]).toEqual([200, 422, 422]);
    expect(await types()).not.toContain('shove');
  });

  it('three attacks at Fighter 11', async () => {
    await isLevel(11);
    const sword = await weaponId('Shortsword');
    expect([
      await shove(),
      await attack(sword),
      await shove('grapple'),
      await attack(sword),
    ]).toEqual([200, 200, 200, 422]);
  });

  it('another action first: no shove is left', async () => {
    expect(await intent({ type: 'dash' })).toBe(200);
    expect([await shove(), await shove('grapple')]).toEqual([422, 422]);
  });

  it('after a shove the hero cannot Dash with the attack that is left', async () => {
    await shove();
    expect(await intent({ type: 'dash' })).toBe(422);
    expect(await heroAttacksLeft(sessionId, userId)).toBe(1);
  });

  it.each([
    ['after the shove', async () => [await shove(), await intent({ type: 'action_surge' })]],
    ['before the shove', async () => [await intent({ type: 'action_surge' }), await shove()]],
  ])('Action Surge %s: four attacks in all, and the first action loses none', async (_n, start) => {
    const sword = await weaponId('Shortsword');
    expect(await start()).toEqual([200, 200]);
    expect(await heroAttacksLeft(sessionId, userId)).toBe(3);
    expect([await attack(sword), await shove(), await attack(sword), await shove()]).toEqual([
      200, 200, 200, 422,
    ]);
  });

  it('Action Surge after a shove: the new action can be a Dash, and the attack is still there', async () => {
    const sword = await weaponId('Shortsword');
    await shove();
    await intent({ type: 'action_surge' });
    expect(await intent({ type: 'dash' })).toBe(200);
    expect([await attack(sword), await attack(sword)]).toEqual([200, 422]);
  });

  it('an attack, Action Surge, a shove: the reply says that the action is free, with no count', async () => {
    const sword = await weaponId('Shortsword');
    expect([await attack(sword), await intent({ type: 'action_surge' }), await shove()]).toEqual([
      200, 200, 200,
    ]);
    const response = await app!.handle(
      new Request(`http://localhost/v1/combat/sessions/${sessionId}/active`, {
        headers: { authorization: 'Bearer t' },
      }),
    );
    const { combat } = (await response.json()) as {
      combat: { participants: Record<string, unknown>[] };
    };
    const hero = combat.participants.find((participant) => participant.id === heroId)!;
    expect(hero).toMatchObject(HERO_AFTER_SURGE_SHOVE_WIRE);
    expect(hero).not.toHaveProperty('attackSwingsRemaining');
    expect(await heroAttacksLeft(sessionId, userId)).toBe(2);
    expect([await attack(sword), await attack(sword), await attack(sword)]).toEqual([
      200, 200, 422,
    ]);
  });

  it('a light attack and then Action Surge: the off-hand attack is still offered', async () => {
    const [sword, dagger] = [await weaponId('Shortsword'), await weaponId('Dagger')];
    await attack(sword);
    await intent({ type: 'action_surge' });
    expect(await types()).toContain('off_hand_attack');
    expect(await attack(dagger, true)).toBe(200);
    expect(await turn()).toEqual({ action: false, bonus: true });
    expect(await types()).not.toContain('off_hand_attack');
  });

  it('two weapons: a shove alone opens no off-hand attack, a light attack beside it does', async () => {
    const [sword, dagger] = [await weaponId('Shortsword'), await weaponId('Dagger')];
    await shove();
    expect(await types()).not.toContain('off_hand_attack');
    expect(await attack(dagger, true)).toBe(422);
    expect(await turn()).toEqual({ action: true, bonus: false });
    expect(await attack(sword)).toBe(200);
    expect(await types()).toContain('off_hand_attack');
    expect(await attack(dagger, true)).toBe(200);
    expect(await turn()).toEqual({ action: true, bonus: true });
  });

  it('a refused shove and two at the same moment: nothing is taken twice', async () => {
    await db
      .update(tacticalMaps)
      .set({
        state: sql`jsonb_set(${tacticalMaps.state}, '{entities,1,x}', '9')`,
      })
      .where(eq(tacticalMaps.sessionId, sessionId));
    expect(await shove()).toBe(422);
    expect(await heroAttacksLeft(sessionId, userId)).toBe(2);
    await db
      .update(tacticalMaps)
      .set({
        state: sql`jsonb_set(${tacticalMaps.state}, '{entities,1,x}', '5')`,
      })
      .where(eq(tacticalMaps.sessionId, sessionId));
    expect(await turn()).toEqual({ action: false, bonus: false });
    const both = await Promise.all([shove(), shove()]);
    const done = both.filter((status) => status === 200).length;
    expect(done).toBeGreaterThan(0);
    expect(await heroAttacksLeft(sessionId, userId)).toBe(2 - done);
  });
});
