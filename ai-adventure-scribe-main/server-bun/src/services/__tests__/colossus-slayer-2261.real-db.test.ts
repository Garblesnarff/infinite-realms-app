/**
 * Colossus Slayer through the real intent route (#2261, 2014 SRD 5.1): a Hunter's weapon hit on a
 * creature below its hit point maximum does 1d8 more, one time in each turn. The hero, the pick, the
 * weapons and the foe are rows in a real Postgres; the body is what the action bar posts.
 */
import { afterAll, beforeAll, beforeEach, expect, mock, test } from 'bun:test';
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
  campaigns,
  characterLevelChoices,
  characterSubclasses,
  characterStats,
  characters,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  gameSessions,
  inventoryItems,
} from '../../../../db/schema/index';
import { formatCombatEngineParts } from '../../../../shared/combat-outcome-transcript';
import { setRngSeed } from '../../lib/rng.js';
import { describeResolvedAttack } from '../combat/attack-narration.js';

const userId = `colossus-slayer-${process.pid}`;

mock.module('../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) =>
    request.headers.get('authorization') === `Bearer ${userId}`
      ? { user: { userId, email: 'hunter@example.test', plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' },
}));

const { createRequestPipelineApp } = await importWithRealDb(() => import('../../http-pipeline.js'));
const { intentRoutes } = await importWithRealDb(() => import('../../routes/v1/combat/intents.js'));
const { clearFightFlags, markHiddenAttacker } = await importWithRealDb(
  () => import('../combat/combat-turn-flags.js'),
);

const app = hasRealDb
  ? createRequestPipelineApp().use(new Elysia({ prefix: '/v1/combat' }).use(intentRoutes))
  : null;

const FOE_HP = 900;
const HURT = FOE_HP - 1;

describeWithDb('Colossus Slayer (#2261)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  let campaignId: string;
  let characterId: string;
  let sessionId: string;
  let encounterId: string;
  let heroId: string;
  let foeId: string;
  let foeHp = HURT;
  let round = 1;
  const weaponIds: Record<string, string> = {};

  const nextTurn = () =>
    db
      .update(combatEncounters)
      .set({ currentRound: ++round })
      .where(eq(combatEncounters.id, encounterId));

  beforeAll(async () => {
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('hunter-camp') })
      .returning({ id: campaigns.id });
    [{ id: characterId }] = await db
      .insert(characters)
      .values({ userId, campaignId, name: 'Bram', level: 5, class: 'Ranger' })
      .returning({ id: characters.id });
    await db.insert(characterStats).values({
      characterId,
      strength: 16,
      dexterity: 14,
      charisma: 16,
      armorClass: 16,
      maxHitPoints: 30,
      currentHitPoints: 30,
    });
    for (const [name, itemType] of [
      ['Longsword', 'weapon'],
      ['Shortsword', 'weapon'],
      ['Dagger', 'weapon'],
      ['Crossbow, light', 'weapon'],
      ['Crossbow bolts', 'ammunition'],
    ] as const) {
      const [row] = await db
        .insert(inventoryItems)
        .values({
          characterId,
          name,
          itemType,
          isEquipped: itemType === 'weapon',
          quantity: itemType === 'weapon' ? 1 : 50,
        })
        .returning({ id: inventoryItems.id });
      weaponIds[name] = row.id;
    }
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const inserted = await db
      .insert(combatParticipants)
      .values([
        {
          encounterId,
          characterId,
          name: 'Bram',
          participantType: 'player',
          turnOrder: 0,
          initiative: 18,
          armorClass: 16,
          maxHp: 30,
          speed: 30,
        },
        {
          encounterId,
          name: 'Practice Dummy',
          participantType: 'monster',
          turnOrder: 1,
          initiative: 1,
          armorClass: 10,
          maxHp: FOE_HP,
          speed: 0,
        },
      ])
      .returning({ id: combatParticipants.id, turnOrder: combatParticipants.turnOrder });
    heroId = inserted.find((row) => row.turnOrder === 0)!.id;
    foeId = inserted.find((row) => row.turnOrder === 1)!.id;
    await db.insert(combatParticipantStatus).values([
      { participantId: heroId, currentHp: 30, maxHp: 30, isConscious: true },
      { participantId: foeId, currentHp: FOE_HP, maxHp: FOE_HP, isConscious: true },
    ]);
  });

  afterAll(async () => {
    if (!hasRealDb || !characterId) return;
    await db.delete(combatParticipants).where(eq(combatParticipants.encounterId, encounterId));
    await db.delete(combatEncounters).where(eq(combatEncounters.id, encounterId));
    await db.delete(gameSessions).where(eq(gameSessions.id, sessionId));
    await db.delete(inventoryItems).where(eq(inventoryItems.characterId, characterId));
    await db.delete(characters).where(eq(characters.id, characterId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  beforeEach(async () => {
    setRngSeed(undefined);
    foeHp = HURT;
    await db
      .update(combatParticipants)
      .set({ damageResistances: null, damageImmunities: null })
      .where(eq(combatParticipants.id, foeId));
    await nextTurn();
    await hero({ class: 'Ranger', level: 5, recorded: 'Hunter', pick: 'colossus-slayer' });
  });

  interface Hero {
    class: string;
    level: number;
    classLevels?: Array<{ className: string; level: number }>;
    recorded?: string;
    pick?: string;
    classFeatures?: Record<string, unknown>;
  }

  /** The hero's class, level, the place that holds the subclass, and the stored pick. */
  async function hero(input: Hero): Promise<void> {
    await db
      .update(characters)
      .set({
        class: input.class,
        level: input.level,
        classLevels: input.classLevels ?? null,
        classFeatures: input.classFeatures ?? null,
      })
      .where(eq(characters.id, characterId));
    await db.delete(characterSubclasses).where(eq(characterSubclasses.characterId, characterId));
    if (input.recorded) {
      await db.insert(characterSubclasses).values({
        characterId,
        className: 'Ranger',
        subclassName: input.recorded,
        chosenAtLevel: 3,
      });
    }
    await db
      .delete(characterLevelChoices)
      .where(eq(characterLevelChoices.characterId, characterId));
    if (input.pick) {
      await db.insert(characterLevelChoices).values({
        characterId,
        className: 'Ranger',
        classLevel: 3,
        kind: 'hunters-prey',
        choice: { option: input.pick },
      });
    }
  }

  async function act(intent: Record<string, unknown>): Promise<Record<string, any>> {
    await db
      .update(combatParticipants)
      .set({ actionUsed: false, bonusActionUsed: false, reactionUsed: false })
      .where(eq(combatParticipants.id, heroId));
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: foeHp, isConscious: true })
      .where(eq(combatParticipantStatus.participantId, foeId));
    const [{ version }] = await db
      .select({ version: combatEncounters.version })
      .from(combatEncounters)
      .where(eq(combatEncounters.id, encounterId));
    const response = await app!.handle(
      new Request(`http://localhost/v1/combat/${encounterId}/intent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${userId}` },
        body: JSON.stringify({
          origin: 'action_bar',
          intent: {
            actorId: heroId,
            expectedVersion: version,
            actionId: testId('colossus'),
            ...intent,
          },
        }),
      }),
    );
    const payload = (await response.json()) as Record<string, any>;
    expect(response.status, JSON.stringify(payload)).toBe(200);
    return payload.result;
  }

  const swing = (d20: number, extra: Record<string, unknown> = {}) =>
    act({ type: 'attack', targetId: foeId, weaponId: weaponIds.Longsword, d20, ...extra });

  const engineCard = (result: Record<string, any>) =>
    formatCombatEngineParts(
      { action_type: 'attack', actor_id: heroId, target_ids: [foeId] },
      result,
      [
        { id: heroId, name: 'Bram' },
        { id: foeId, name: 'Practice Dummy' },
      ],
    )[0]!;

  const HUNTER: Hero = {
    class: 'Ranger',
    level: 5,
    recorded: 'Hunter',
    pick: 'colossus-slayer',
  };
  const rider = (result: Record<string, any>) =>
    (result.damageParts ?? []).find((part: any) => part.source === 'Colossus Slayer');

  test('a hurt creature takes 1d8 more, and every surface names it', async () => {
    const result = await swing(15);
    const part = rider(result);
    expect(part).toMatchObject({ damageType: 'slashing', dice: '1d8' });
    expect(part.amount).toBeGreaterThanOrEqual(1);
    expect(part.amount).toBeLessThanOrEqual(8);
    expect(result.finalDamage).toBe(result.damageParts[0].amount + part.amount);
    expect(result.targetNewHp).toBe(HURT - result.finalDamage);
    const { line, card } = engineCard(result);
    expect(line).toContain(`${part.amount} slashing (Colossus Slayer 1d8) = ${result.finalDamage}`);
    expect(card.damageRolls?.map((roll) => roll.source)).toEqual([undefined, 'Colossus Slayer']);
    expect(describeResolvedAttack('Bram', 'Practice Dummy', result, 'Longsword')).toContain(
      'Colossus Slayer 1d8',
    );
    expect(result.transcriptLines).toContain(
      `Colossus Slayer: 1d8 slashing, ${part.amount} damage.`,
    );
  });

  test('a creature at its maximum takes nothing more, and that hit does not use the turn', async () => {
    foeHp = FOE_HP;
    expect(rider(await swing(15))).toBeUndefined();
    foeHp = HURT;
    expect(rider(await swing(15))).toBeDefined();
  });

  test('a miss does not use the turn; a second hit in the turn gives nothing; the next turn does', async () => {
    expect((await swing(2)).hit).toBe(false);
    expect(rider(await swing(15))).toBeDefined();
    expect(rider(await swing(15))).toBeUndefined();
    await nextTurn();
    expect(rider(await swing(15))).toBeDefined();
  });

  test('the end of the fight drops the mark of the turn', async () => {
    await swing(15);
    const marks = async () => {
      const [{ state }] = await db
        .select({ state: gameSessions.sessionState })
        .from(gameSessions)
        .where(eq(gameSessions.id, sessionId));
      return (state as Record<string, unknown>).colossusSlayerSpent;
    };
    expect(await marks()).toHaveProperty(heroId);
    await clearFightFlags(db as never, encounterId);
    expect(await marks()).toEqual({});
  });

  test('a critical hit doubles the die', async () => {
    const result = await swing(20);
    expect(rider(result)).toMatchObject({ dice: '2d8' });
    expect(result.damageRolls[1].faces).toHaveLength(2);
  });

  test('a bow, an unarmed strike and the off-hand weapon count; a spell does not', async () => {
    expect(rider(await swing(15, { weaponId: weaponIds['Crossbow, light'] }))).toMatchObject({
      damageType: 'piercing',
    });
    await nextTurn();
    expect(rider(await swing(15, { weaponId: 'unarmed-strike' }))).toMatchObject({
      damageType: 'bludgeoning',
    });
    await nextTurn();
    foeHp = FOE_HP;
    await swing(15, { weaponId: weaponIds.Shortsword });
    foeHp = HURT;
    expect(rider(await swing(15, { weaponId: weaponIds.Dagger, offHand: true }))).toBeDefined();
    await nextTurn();
    await db
      .update(characters)
      .set({ cantrips: 'fire-bolt' })
      .where(eq(characters.id, characterId));
    const cast = await act({
      type: 'spell',
      targetIds: [foeId],
      spellId: 'fire-bolt',
      spellName: 'Fire Bolt',
      d20: 15,
    });
    expect(cast.results[0].hit).toBe(true);
    expect(JSON.stringify(cast)).not.toContain('Colossus');
  });

  test('resistance halves the sum one time, and an immune creature takes nothing', async () => {
    await db
      .update(combatParticipants)
      .set({ damageResistances: ['slashing'] })
      .where(eq(combatParticipants.id, foeId));
    const result = await swing(15);
    const rolled = result.damageRolls.reduce(
      (sum: number, roll: any) =>
        sum + roll.modifier + roll.faces.reduce((a: number, b: number) => a + b, 0),
      0,
    );
    expect(result.finalDamage).toBe(Math.floor(rolled / 2));
    expect(result.damageRolls[0].changes).toBeUndefined();
    expect(result.damageRolls[1].changes[0]).toBe(`together ${rolled}`);
    await nextTurn();
    await db
      .update(combatParticipants)
      .set({ damageResistances: null, damageImmunities: ['slashing'] })
      .where(eq(combatParticipants.id, foeId));
    expect((await swing(15)).finalDamage).toBe(0);
  });

  test('Sneak Attack and Colossus Slayer both count on one hit', async () => {
    await hero({
      ...HUNTER,
      level: 6,
      classLevels: [
        { className: 'Ranger', level: 3 },
        { className: 'Rogue', level: 3 },
      ],
    });
    await db
      .update(combatParticipants)
      .set({ damageResistances: ['piercing'] })
      .where(eq(combatParticipants.id, foeId));
    await markHiddenAttacker(encounterId, heroId);
    const result = await swing(15, { weaponId: weaponIds.Shortsword });
    expect(result.damageParts.map((part: any) => part.source)).toEqual([
      undefined,
      'Sneak Attack',
      'Colossus Slayer',
    ]);
    const rolled = result.damageRolls.reduce(
      (sum: number, roll: any) =>
        sum + roll.modifier + roll.faces.reduce((a: number, b: number) => a + b, 0),
      0,
    );
    expect(result.finalDamage).toBe(Math.floor(rolled / 2));
    expect(result.damageRolls.map((roll: any) => Boolean(roll.changes))).toEqual([
      false,
      false,
      true,
    ]);
  });

  test.each<[string, Hero, boolean]>([
    ['level 3', { ...HUNTER, level: 3 }, true],
    ['level 2', { ...HUNTER, level: 2 }, false],
    ['no pick', { ...HUNTER, pick: undefined }, false],
    ['Giant Killer', { ...HUNTER, pick: 'giant-killer' }, false],
    ['a pick without the subclass', { ...HUNTER, recorded: undefined }, false],
    [
      'the choice text of a wizard-made Hunter',
      {
        ...HUNTER,
        recorded: undefined,
        classFeatures: { 'ranger-archetype': { choice: 'Hunter: A warrior of the wild.' } },
      },
      true,
    ],
    [
      'Ranger 2 and Fighter 7',
      {
        ...HUNTER,
        level: 9,
        classLevels: [
          { className: 'Ranger', level: 2 },
          { className: 'Fighter', level: 7 },
        ],
      },
      false,
    ],
  ])('%s: %p', async (_name, input, applies) => {
    await hero(input);
    expect(rider(await swing(15)) !== undefined).toBe(applies);
  });

  test('the creature that hits a hurt hero gets nothing', async () => {
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: 20 })
      .where(eq(combatParticipantStatus.participantId, heroId));
    const { CombatAttackService } = await import('../combat/combat-attack-service.js');
    await db
      .update(combatEncounters)
      .set({ currentTurnOrder: 1 })
      .where(eq(combatEncounters.id, encounterId));
    const [{ version }] = await db
      .select({ version: combatEncounters.version })
      .from(combatEncounters)
      .where(eq(combatEncounters.id, encounterId));
    const result = (await new CombatAttackService().resolveAttack(
      encounterId,
      { attackerId: foeId, targetId: heroId, expectedVersion: version, providedD20: 19 } as never,
      userId,
    )) as Record<string, any>;
    await db
      .update(combatEncounters)
      .set({ currentTurnOrder: 0 })
      .where(eq(combatEncounters.id, encounterId));
    expect(result.hit).toBe(true);
    expect(rider(result)).toBeUndefined();
  });
});
