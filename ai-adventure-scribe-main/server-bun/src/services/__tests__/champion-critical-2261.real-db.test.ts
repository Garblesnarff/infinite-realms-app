/**
 * The Champion's Improved Critical through the real intent route (#2261, 2014 SRD 5.1): a weapon
 * hit on a 19 is critical from Fighter level 3, and on an 18 from level 15. The hero, his subclass,
 * his weapons and the foe are rows in a real Postgres; the body is what the action bar posts.
 */
import { afterAll, beforeAll, beforeEach, expect, mock, test } from 'bun:test';
import { eq, sql } from 'drizzle-orm';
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
  characterSubclasses,
  characterStats,
  characters,
  combatEncounters,
  combatParticipantConditions,
  combatParticipants,
  combatParticipantStatus,
  conditionsLibrary,
  gameSessions,
  inventoryItems,
} from '../../../../db/schema/index';
import { formatCombatEngineParts } from '../../../../shared/combat-outcome-transcript';
import { rollDie, setRngSeed } from '../../lib/rng.js';
import { describeResolvedAttack } from '../combat/attack-narration.js';

const userId = `champion-critical-${process.pid}`;

mock.module('../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) =>
    request.headers.get('authorization') === `Bearer ${userId}`
      ? { user: { userId, email: 'champion@example.test', plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' },
}));

const { createRequestPipelineApp } = await importWithRealDb(() => import('../../http-pipeline.js'));
const { intentRoutes } = await importWithRealDb(() => import('../../routes/v1/combat/intents.js'));
const { markHiddenAttacker } = await importWithRealDb(
  () => import('../combat/combat-turn-flags.js'),
);
const { SpellSlotsService } = await importWithRealDb(() => import('../spell-slots-service.js'));

const app = hasRealDb
  ? createRequestPipelineApp().use(new Elysia({ prefix: '/v1/combat' }).use(intentRoutes))
  : null;

const FOE_HP = 900;

describeWithDb('Champion: Improved Critical (#2261)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  let campaignId: string;
  let characterId: string;
  let sessionId: string;
  let encounterId: string;
  let heroId: string;
  let foeId: string;
  const weaponIds: Record<string, string> = {};

  beforeAll(async () => {
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('champion-camp') })
      .returning({ id: campaigns.id });
    [{ id: characterId }] = await db
      .insert(characters)
      .values({ userId, campaignId, name: 'Bram', level: 3, class: 'Fighter' })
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
    await db
      .delete(combatParticipantConditions)
      .where(eq(combatParticipantConditions.participantId, foeId));
    await db
      .update(combatParticipants)
      .set({ armorClass: 10 })
      .where(eq(combatParticipants.id, foeId));
    await hero({ class: 'Fighter', level: 3, recorded: 'Champion' });
  });

  interface Hero {
    class: string;
    level: number;
    classLevels?: Array<{ className: string; level: number }>;
    recorded?: string;
    classFeatures?: Record<string, unknown>;
  }

  /** The hero's class, level and the place that holds his subclass. */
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
        className: 'Fighter',
        subclassName: input.recorded,
        chosenAtLevel: 3,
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
      .set({ currentHp: FOE_HP, isConscious: true })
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
            actionId: testId('champion'),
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

  async function foeIs(condition: string): Promise<void> {
    await db
      .insert(conditionsLibrary)
      .values({ name: condition, description: condition, mechanicalEffects: condition })
      .onConflictDoNothing({ target: conditionsLibrary.name });
    const [{ id }] = await db
      .select({ id: conditionsLibrary.id })
      .from(conditionsLibrary)
      .where(sql`lower(${conditionsLibrary.name}) = ${condition.toLowerCase()}`)
      .limit(1);
    await db.insert(combatParticipantConditions).values({
      participantId: foeId,
      conditionId: id,
      durationType: 'permanent',
      appliedAtRound: 1,
      isActive: true,
    });
  }

  test.each([
    [2, 19, false],
    [3, 18, false],
    [3, 19, true],
    [3, 20, true],
    [14, 18, false],
    [14, 19, true],
    [15, 17, false],
    [15, 18, true],
    [15, 19, true],
  ])('Champion level %i, die %i: critical %p', async (level, d20, critical) => {
    await hero({ class: 'Fighter', level, recorded: 'Champion' });
    const result = await swing(d20);
    expect(result.hit).toBe(true);
    expect(result.isCritical).toBe(critical);
    expect(result.criticalBy).toBe(critical && d20 < 20 ? 'Champion' : undefined);
    expect(result.isNaturalTwenty).toBe(d20 === 20);
  });

  test('a critical 19 rolls the weapon dice twice, and every surface says why', async () => {
    const totals = new Set<number>();
    for (let seed = 1; seed <= 40; seed += 1) {
      setRngSeed(seed);
      const { finalDamage } = await swing(19);
      expect(finalDamage).toBeGreaterThanOrEqual(5);
      totals.add(finalDamage);
    }
    // 1d8 + 3 stops at 11; 2d8 + 3 does not.
    expect(Math.max(...totals)).toBeGreaterThan(11);

    const result = await swing(19);
    const { line, card } = engineCard(result);
    expect(line).toContain('CRITICAL HIT (critical on 19: Champion).');
    expect(card.badge?.word).toBe('CRITICAL HIT');
    expect(card.detail).toBe('Critical on 19: Champion');
    expect(describeResolvedAttack('Bram', 'Practice Dummy', result, 'Longsword')).toContain(
      'CRITICAL HIT (critical on 19: Champion)',
    );
  });

  test('a natural 20 keeps its plain words', async () => {
    const { line, card } = engineCard(await swing(20));
    expect(line).toContain('— CRITICAL HIT.');
    expect(card.detail).toBeUndefined();
  });

  test('a 19 that does not reach the armor class is a miss; a 20 still hits', async () => {
    await db
      .update(combatParticipants)
      .set({ armorClass: 40 })
      .where(eq(combatParticipants.id, foeId));
    const miss = await swing(19);
    expect(miss).toMatchObject({ hit: false, isCritical: false, finalDamage: 0 });
    expect(miss.criticalBy).toBeUndefined();
    expect(await swing(20)).toMatchObject({ hit: true, isCritical: true });
  });

  test.each<[string, Hero, boolean]>([
    ['no subclass', { class: 'Fighter', level: 5 }, false],
    ['a Battle Master', { class: 'Fighter', level: 5, recorded: 'Battle Master' }, false],
    [
      'the choice text of a wizard-made hero, with no recorded row',
      {
        class: 'Fighter',
        level: 5,
        classFeatures: {
          'martial-archetype': { name: 'Martial Archetype', choice: 'Champion: Raw power.' },
        },
      },
      true,
    ],
    [
      'a recorded row that differs from the choice text',
      {
        class: 'Fighter',
        level: 5,
        recorded: 'Battle Master',
        classFeatures: { 'martial-archetype': { choice: 'Champion: Raw power.' } },
      },
      false,
    ],
    [
      'only the Fighter levels of a multiclass hero count',
      {
        class: 'Fighter',
        level: 9,
        recorded: 'Champion',
        classLevels: [
          { className: 'Fighter', level: 2 },
          { className: 'Rogue', level: 7 },
        ],
      },
      false,
    ],
  ])('%s: a 19 is critical %p', async (_name, input, critical) => {
    await hero(input);
    expect((await swing(19)).isCritical).toBe(critical);
  });

  test('the kept die of an advantage roll decides', async () => {
    expect(await swing(19, { advantage: true, d20Rolls: [19, 4] })).toMatchObject({
      isCritical: true,
      d20Rolls: [19, 4],
      criticalBy: 'Champion',
    });
  });

  test('a die that the engine rolls counts too', async () => {
    let seed = 1;
    for (; ; seed += 1) {
      setRngSeed(seed);
      if (rollDie(20) === 19) break;
    }
    setRngSeed(seed);
    expect(
      await act({ type: 'attack', targetId: foeId, weaponId: weaponIds.Longsword }),
    ).toMatchObject({ d20: 19, autoRolled: true, criticalBy: 'Champion' });
  });

  test('a ranged weapon, an unarmed strike and the off-hand weapon count', async () => {
    expect(await swing(19, { weaponId: weaponIds['Crossbow, light'] })).toMatchObject({
      criticalBy: 'Champion',
    });
    // Flat unarmed damage has no die to double: 1 + 3.
    expect(await swing(19, { weaponId: 'unarmed-strike' })).toMatchObject({
      criticalBy: 'Champion',
      finalDamage: 4,
    });
    await swing(10, { weaponId: weaponIds.Shortsword });
    expect(await swing(19, { weaponId: weaponIds.Dagger, offHand: true })).toMatchObject({
      criticalBy: 'Champion',
    });
  });

  test('Sneak Attack dice double on a 19', async () => {
    await hero({
      class: 'Fighter',
      level: 6,
      recorded: 'Champion',
      classLevels: [
        { className: 'Fighter', level: 3 },
        { className: 'Rogue', level: 3 },
      ],
    });
    await markHiddenAttacker(encounterId, heroId);
    const result = await swing(19, { weaponId: weaponIds.Shortsword });
    expect(result).toMatchObject({ criticalBy: 'Champion', sneakAttackDice: '4d6' });
  });

  test('Divine Smite dice double on a 19', async () => {
    await hero({
      class: 'Paladin',
      level: 5,
      recorded: 'Champion',
      classLevels: [
        { className: 'Paladin', level: 2 },
        { className: 'Fighter', level: 3 },
      ],
    });
    await SpellSlotsService.ensureSpellSlotRow(characterId, userId, 1);
    const result = await swing(19, { divineSmiteSlotLevel: 1 });
    expect(result.criticalBy).toBe('Champion');
    expect(result.transcriptLines.join('\n')).toContain('Divine Smite: 4d8 radiant');
  });

  test('a spell attack on a 19 is an ordinary hit', async () => {
    await db
      .update(characters)
      .set({ cantrips: 'fire-bolt' })
      .where(eq(characters.id, characterId));
    const cast = await act({
      type: 'spell',
      targetIds: [foeId],
      spellId: 'fire-bolt',
      spellName: 'Fire Bolt',
      d20: 19,
    });
    expect(cast.results[0]).toMatchObject({ d20: 19, hit: true, isCritical: false });
  });

  test('an unconscious foe keeps its own reason in reach, and gives none to an arrow', async () => {
    await foeIs('Unconscious');
    expect(await swing(19)).toMatchObject({ isCritical: true, autoCritReason: 'unconscious' });
    const shot = await swing(19, { weaponId: weaponIds['Crossbow, light'] });
    expect(shot).toMatchObject({ isCritical: true, criticalBy: 'Champion' });
    expect(shot.autoCritReason).toBeUndefined();
  });
});
