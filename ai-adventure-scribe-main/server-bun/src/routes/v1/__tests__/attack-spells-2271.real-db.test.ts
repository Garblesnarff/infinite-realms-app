/**
 * #2271, groups A and B: the attack and save spells that a fight could not cast, through the real
 * intent route against a real database, with real dice. One table holds the numbers of the 2014
 * SRD 5.1 for each spell; the tests after it hold what a spell does beside its damage.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL — see services/__tests__/fixtures/real-db.ts.
 */
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { and, eq } from 'drizzle-orm';

import {
  campaigns,
  characterConcentration,
  characters,
  characterSpellSlots,
  characterStats,
  combatBossState,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  gameSessions,
  tacticalMaps,
} from '../../../../../db/schema/index';
import { formatCombatEngineParts } from '../../../../../shared/combat-outcome-transcript';
import { PLAYER_COMBAT_SELF_SPELLS } from '../../../../../shared/player-combat-spells';
import { selfSpellChipIntent } from '../../../../../shared/test-fixtures/spell-chip-casts';
import { getSpellById } from '../../../data/spellData.js';
import { mulberry32, setRngSeed } from '../../../lib/rng.js';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

import type { TacticalMap } from '../../../tactical/types.js';

process.env.PORT ??= '8894';
process.env.CORS_ORIGIN ??= 'http://localhost:8891';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';
process.env.NODE_ENV ??= 'test';

const USER_PREFIX = 'attack-spells-user-';
const userId = `${USER_PREFIX}${process.pid}`;

// Only authentication is replaced: a bearer of `Bearer <userId>` is that user.
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => {
    const token = request.headers.get('authorization')?.replace(/^Bearer /, '');
    return token?.startsWith(USER_PREFIX)
      ? { user: { userId: token, email: 'player@example.test', plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' };
  },
}));

const { createRequestPipelineApp } = await importWithRealDb(
  () => import('../../../http-pipeline.js'),
);
const { tacticalMapRoutes } = await importWithRealDb(() => import('../tactical-maps.js'));
const { combatRoutes } = await importWithRealDb(() => import('../combat/index.js'));
const { combatAttackService } = await importWithRealDb(
  () => import('../../../services/combat/combat-attack-service.js'),
);

const { markNextAttack } = await importWithRealDb(
  () => import('../../../services/combat/next-attack-store.js'),
);
const { runBossMoveWindow } = await importWithRealDb(
  () => import('../../../services/combat/boss-move-window.js'),
);
const { getLegalCombatActions } = await importWithRealDb(
  () => import('../../../services/combat/combat-intent-service.js'),
);
const { CombatEncounterService } = await importWithRealDb(
  () => import('../../../services/combat/combat-encounter-service.js'),
);

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** An armor class that every roll but a 1 hits, and one that every roll but a 20 misses. */
const EASY = 2;
const HARD = 45;

describeWithDb('attack and save spells through the real routes (#2271)', () => {
  const app = hasRealDb
    ? createRequestPipelineApp().use(tacticalMapRoutes).use(combatRoutes)
    : (null as never);
  const seeded: Array<{ campaignId: string; characterId: string; sessionId: string }> = [];

  const call = async (path: string, body: unknown) => {
    const response = await app.handle(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${userId}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    return { status: response.status, json: (await response.json()) as Json };
  };

  /** The hero holds the turn. The wolves stand two and three squares away, in the open. */
  const seedFight = async (
    hero: { class: string; level: number; cantrips?: string; preparedSpells?: string },
    wolves: Array<{ ac?: number; hp?: number; type?: string; x?: number }>,
  ) => {
    const db = realDb();
    const [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('2271-attack-spells') })
      .returning({ id: campaigns.id });
    const [{ id: characterId }] = await db
      .insert(characters)
      .values({ userId, campaignId, name: 'Adda', ...hero })
      .returning({ id: characters.id });
    await db.insert(characterStats).values({
      characterId,
      intelligence: 16,
      wisdom: 16,
      charisma: 16,
      currentHitPoints: 30,
      maxHitPoints: 30,
      armorClass: 12,
      speed: 30,
    });
    await db.insert(characterSpellSlots).values(
      [1, 2, 3, 4, 5].map((spellLevel) => ({
        characterId,
        spellLevel,
        totalSlots: 3,
        usedSlots: 0,
      })),
    );
    const [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    seeded.push({ campaignId, characterId, sessionId });
    const [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const rows = await db
      .insert(combatParticipants)
      .values([
        {
          encounterId,
          characterId,
          name: 'Adda',
          participantType: 'player' as const,
          turnOrder: 0,
          initiative: 20,
          armorClass: 12,
          maxHp: 30,
          speed: 30,
        },
        ...wolves.map(({ ac = EASY, hp = 200, type }, index) => ({
          encounterId,
          name: `Wolf ${index + 1}`,
          participantType: 'monster' as const,
          turnOrder: index + 1,
          initiative: 10 - index,
          armorClass: ac,
          creatureType: type ?? 'beast',
          maxHp: hp,
          speed: 30,
        })),
      ])
      .returning({
        id: combatParticipants.id,
        turnOrder: combatParticipants.turnOrder,
        maxHp: combatParticipants.maxHp,
      });
    rows.sort((left, right) => left.turnOrder - right.turnOrder);
    await db.insert(combatParticipantStatus).values(
      rows.map((row) => ({
        participantId: row.id,
        currentHp: row.maxHp,
        maxHp: row.maxHp,
        isConscious: true,
      })),
    );
    const [heroId, ...wolfIds] = rows.map((row) => row.id);
    const mapId = crypto.randomUUID();
    const state: TacticalMap = {
      id: mapId,
      sessionId,
      width: 40,
      height: 10,
      round: 1,
      sceneDescription: 'A field',
      cells: Array.from({ length: 10 }, () =>
        Array.from({ length: 40 }, () => ({
          terrain: 'floor' as const,
          blocksMovement: false,
          blocksSight: false,
          cover: 0 as const,
          elevation: 0,
        })),
      ),
      entities: rows.map((row, index) => ({
        id: row.id,
        slug: index === 0 ? 'adda' : `wolf-${index}`,
        x: index === 0 ? 3 : (wolves[index - 1].x ?? 5),
        y: index === 0 ? 3 : 2 + ((index - 1) % 3),
        size: 'medium' as const,
        type: index === 0 ? ('pc' as const) : ('monster' as const),
        speedFeet: 30,
        movementRemaining: 30,
      })),
      pendingDmCorrection: '',
      pendingDmFacts: [],
      pendingDmFactActions: [],
      dmSilentTurns: 0,
    };
    await db.insert(tacticalMaps).values({ id: mapId, sessionId, state, active: true });
    return { characterId, sessionId, encounterId, heroId, wolfIds };
  };

  type Fight = Awaited<ReturnType<typeof seedFight>>;

  const cast = async (
    fight: Fight,
    spellId: string,
    spellName: string,
    targetIds: string[],
    extra: Record<string, unknown> = {},
  ) =>
    call(`/v1/combat/${fight.encounterId}/intent`, {
      source: 'dm',
      intent: { type: 'spell', actorId: fight.heroId, targetIds, spellId, spellName, ...extra },
      origin: 'action_bar',
    });

  const resultsOf = (answer: { status: number; json: Json }): Json[] => {
    expect(answer.status, JSON.stringify(answer.json)).toBe(200);
    return answer.json.result.results as Json[];
  };

  const hpOf = async (participantId: string) => {
    const [row] = await realDb()
      .select({ hp: combatParticipantStatus.currentHp })
      .from(combatParticipantStatus)
      .where(eq(combatParticipantStatus.participantId, participantId));
    return row.hp;
  };

  const usedSlots = async (fight: Fight, spellLevel: number) => {
    const [row] = await realDb()
      .select({ used: characterSpellSlots.usedSlots })
      .from(characterSpellSlots)
      .where(
        and(
          eq(characterSpellSlots.characterId, fight.characterId),
          eq(characterSpellSlots.spellLevel, spellLevel),
        ),
      );
    return row.used;
  };

  /** The refusal costs nothing: no slot and no action. */
  const expectRefusal = async (
    fight: Fight,
    answer: { status: number; json: Json },
    words: string,
  ) => {
    expect(answer.status, JSON.stringify(answer.json)).toBe(422);
    expect(JSON.stringify(answer.json)).toContain(words);
    for (const level of [1, 2, 3, 4, 5]) expect(await usedSlots(fight, level)).toBe(0);
    const [row] = await realDb()
      .select({ actionUsed: combatParticipants.actionUsed })
      .from(combatParticipants)
      .where(eq(combatParticipants.id, fight.heroId));
    expect(row.actionUsed).toBe(false);
  };

  const dmFacts = async (fight: Fight) => {
    const [{ state }] = await realDb()
      .select({ state: tacticalMaps.state })
      .from(tacticalMaps)
      .where(eq(tacticalMaps.sessionId, fight.sessionId));
    return ((state as TacticalMap).pendingDmFacts ?? []).join('\n');
  };

  const linesOf = (fight: Fight, targetIds: string[], results: Json[]) =>
    formatCombatEngineParts(
      { action_type: 'cast_spell', actor_id: fight.heroId, target_ids: targetIds },
      { results },
      [
        { id: fight.heroId, name: 'Adda', participantType: 'player' },
        ...fight.wolfIds.map((id, index) => ({ id, name: `Wolf ${index + 1}` })),
      ],
    ).map((part) => part.line);

  const diceOf = (result: Json) => result.damageRolls[0].dice as string;

  afterEach(() => setRngSeed(undefined));

  afterAll(async () => {
    if (!hasRealDb) return;
    const db = realDb();
    for (const row of seeded) {
      await db.delete(tacticalMaps).where(eq(tacticalMaps.sessionId, row.sessionId));
      await db.delete(gameSessions).where(eq(gameSessions.id, row.sessionId));
      await db.delete(characters).where(eq(characters.id, row.characterId));
      await db.delete(campaigns).where(eq(campaigns.id, row.campaignId));
    }
    await closeRealDb();
  });

  const heroFor = (className: string, level: number, spell: string) => ({
    class: className,
    level,
    cantrips: spell,
    preparedSpells: spell,
  });

  interface Row {
    id: string;
    name: string;
    hero: string;
    level: number;
    slot?: number;
    dice: string;
    type: string;
    /** The farthest square that the spell reaches, in feet. */
    reach: number;
    save?: string;
    half?: true;
  }

  const TABLE: Row[] = [
    {
      id: 'guiding-bolt',
      name: 'Guiding Bolt',
      hero: 'Cleric',
      level: 1,
      slot: 1,
      dice: '4d6',
      type: 'radiant',
      reach: 120,
    },
    {
      id: 'guiding-bolt',
      name: 'Guiding Bolt',
      hero: 'Cleric',
      level: 5,
      slot: 3,
      dice: '6d6',
      type: 'radiant',
      reach: 120,
    },
    {
      id: 'inflict-wounds',
      name: 'Inflict Wounds',
      hero: 'Cleric',
      level: 1,
      slot: 1,
      dice: '3d10',
      type: 'necrotic',
      reach: 5,
    },
    {
      id: 'inflict-wounds',
      name: 'Inflict Wounds',
      hero: 'Cleric',
      level: 3,
      slot: 2,
      dice: '4d10',
      type: 'necrotic',
      reach: 5,
    },
    {
      id: 'produce-flame',
      name: 'Produce Flame',
      hero: 'Druid',
      level: 1,
      dice: '1d8',
      type: 'fire',
      reach: 30,
    },
    {
      id: 'produce-flame',
      name: 'Produce Flame',
      hero: 'Druid',
      level: 5,
      dice: '2d8',
      type: 'fire',
      reach: 30,
    },
    {
      id: 'shocking-grasp',
      name: 'Shocking Grasp',
      hero: 'Wizard',
      level: 1,
      dice: '1d8',
      type: 'lightning',
      reach: 5,
    },
    {
      id: 'shocking-grasp',
      name: 'Shocking Grasp',
      hero: 'Wizard',
      level: 11,
      dice: '3d8',
      type: 'lightning',
      reach: 5,
    },
    {
      id: 'vampiric-touch',
      name: 'Vampiric Touch',
      hero: 'Wizard',
      level: 5,
      slot: 3,
      dice: '3d6',
      type: 'necrotic',
      reach: 5,
    },
    {
      id: 'poison-spray',
      name: 'Poison Spray',
      hero: 'Druid',
      level: 1,
      dice: '1d12',
      type: 'poison',
      reach: 10,
      save: 'constitution',
    },
    {
      id: 'poison-spray',
      name: 'Poison Spray',
      hero: 'Druid',
      level: 17,
      dice: '4d12',
      type: 'poison',
      reach: 10,
      save: 'constitution',
    },
    {
      id: 'vicious-mockery',
      name: 'Vicious Mockery',
      hero: 'Bard',
      level: 1,
      dice: '1d4',
      type: 'psychic',
      reach: 60,
      save: 'wisdom',
    },
    {
      id: 'vicious-mockery',
      name: 'Vicious Mockery',
      hero: 'Bard',
      level: 5,
      dice: '2d4',
      type: 'psychic',
      reach: 60,
      save: 'wisdom',
    },
    {
      id: 'blight',
      name: 'Blight',
      hero: 'Druid',
      level: 7,
      slot: 4,
      dice: '8d8',
      type: 'necrotic',
      reach: 30,
      save: 'constitution',
      half: true,
    },
    {
      id: 'blight',
      name: 'Blight',
      hero: 'Druid',
      level: 9,
      slot: 5,
      dice: '9d8',
      type: 'necrotic',
      reach: 30,
      save: 'constitution',
      half: true,
    },
  ];

  const castRow = (fight: Fight, row: Pick<Row, 'id' | 'name' | 'slot'>, extra = {}) =>
    cast(fight, row.id, row.name, [fight.wolfIds[0]], {
      ...(row.slot ? { slotLevel: row.slot } : {}),
      ...extra,
    });

  const sumOf = (faces: number[]) => faces.reduce((total, face) => total + face, 0);

  /** A seed whose first d20 is this face: the target's save, or the engine's own attack roll. */
  const seedD20 = (face: number): void => {
    for (let seed = 1; ; seed += 1) {
      if (Math.floor(mulberry32(seed)() * 20) + 1 === face) return setRngSeed(seed);
    }
  };

  test.each(TABLE)(
    '$name, hero level $level, slot $slot: $dice $type at $reach ft',
    async (row) => {
      const x = 3 + row.reach / 5;
      const fight = await seedFight(heroFor(row.hero, row.level, row.id), [{ x }]);
      seedD20(2);
      const [result] = resultsOf(await castRow(fight, row, row.save ? {} : { d20: 10 }));
      const total = sumOf(result.damageRolls[0].faces);
      expect(result).toMatchObject({
        hit: true,
        damageType: row.type,
        finalDamage: total,
        ...(row.save ? { saveAbility: row.save, saved: false } : { d20: 10 }),
      });
      expect(diceOf(result)).toBe(row.dice);
      expect(await hpOf(fight.wolfIds[0])).toBe(200 - total);
      if (row.slot) expect(await usedSlots(fight, row.slot)).toBe(1);
    },
  );

  test.each(TABLE.filter((row, index) => TABLE.findIndex(({ id }) => id === row.id) === index))(
    '$name: a miss or a save, and one square too far',
    async (row) => {
      const far = await seedFight(heroFor(row.hero, row.level, row.id), [{ x: 4 + row.reach / 5 }]);
      await expectRefusal(far, await castRow(far, row, { d20: 10 }), `${row.reach}-foot reach`);

      const fight = await seedFight(heroFor(row.hero, row.level, row.id), [
        { x: 3 + row.reach / 5, ac: HARD },
      ]);
      seedD20(20);
      const [result] = resultsOf(await castRow(fight, row, row.save ? {} : { d20: 10 }));
      const full = row.half ? sumOf(result.damageRolls[0].faces) : 0;
      expect(result).toMatchObject({ hit: false, finalDamage: Math.floor(full / 2) });
      expect(result.spellNote).toBeUndefined();
      expect(await hpOf(fight.wolfIds[0])).toBe(200 - Math.floor(full / 2));
    },
  );

  test.each([
    { slot: 2, rays: 3 },
    { slot: 3, rays: 4 },
  ])('Scorching Ray, level $slot slot: $rays rays of 2d6, each with its own roll', async (row) => {
    const fight = await seedFight(heroFor('Wizard', 5, 'scorching-ray'), [{}, {}]);
    setRngSeed(11);
    const results = resultsOf(
      await cast(fight, 'scorching-ray', 'Scorching Ray', fight.wolfIds, {
        slotLevel: row.slot,
        d20: 12,
      }),
    );
    const rays = results.flatMap((result) => (result.strikes ?? [result]) as Json[]);
    expect(rays.map((ray) => ray.strikeLabel).sort()).toEqual(
      Array.from({ length: row.rays }, (_, index) => `ray ${index + 1} of ${row.rays}`),
    );
    for (const ray of rays.filter((each) => each.hit && !each.isCritical)) {
      expect(diceOf(ray)).toBe('2d6');
    }
    expect(await usedSlots(fight, row.slot)).toBe(1);
  });

  /** What the next attack would be, from the same code that rolls it. */
  const nextAttack = (fight: Fight, attackerId: string, targetId: string) =>
    combatAttackService.proposeAttack(
      fight.encounterId,
      { attackerId, targetId, attackType: 'melee', expectedVersion: 0, isReaction: true },
      userId,
    );

  const turnTo = (fight: Fight, currentRound: number, currentTurnOrder: number) =>
    realDb()
      .update(combatEncounters)
      .set({ currentRound, currentTurnOrder })
      .where(eq(combatEncounters.id, fight.encounterId));

  const GUIDING = { id: 'guiding-bolt', name: 'Guiding Bolt', slot: 1 };

  test('Guiding Bolt: the next attack against the target has advantage, one time', async () => {
    const fight = await seedFight(heroFor('Cleric', 1, 'guiding-bolt'), [{ x: 4 }, { x: 4 }]);
    const [wolf, other] = fight.wolfIds;
    const [result] = resultsOf(await castRow(fight, GUIDING, { d20: 10 }));
    expect(result.spellNote).toBe('The next attack against Wolf 1 has advantage.');
    expect(linesOf(fight, [wolf], [result])[0]).toContain(result.spellNote);
    expect(await dmFacts(fight)).toContain(result.spellNote);
    expect((await nextAttack(fight, other, wolf)).advantageSources).toEqual(['Guiding Bolt']);
    expect((await nextAttack(fight, fight.heroId, other)).advantageSources).toEqual([]);

    // Asking changes nothing; the attack that is rolled uses it up.
    const { version } = await versionOf(fight);
    await combatAttackService.resolveAttack(
      fight.encounterId,
      {
        attackerId: other,
        targetId: wolf,
        attackType: 'melee',
        expectedVersion: version,
        isReaction: true,
      },
      userId,
    );
    expect((await nextAttack(fight, fight.heroId, wolf)).advantageSources).toEqual([]);
  });

  test.each([
    { round: 1, order: 1, live: true },
    { round: 2, order: 0, live: true },
    { round: 2, order: 1, live: false },
    { round: 3, order: 0, live: false },
  ])('Guiding Bolt, round $round turn $order: $live', async ({ round, order, live }) => {
    const fight = await seedFight(heroFor('Cleric', 1, 'guiding-bolt'), [{ x: 4 }]);
    resultsOf(await castRow(fight, GUIDING, { d20: 10 }));
    await turnTo(fight, round, order);
    expect((await nextAttack(fight, fight.heroId, fight.wolfIds[0])).advantage).toBe(live);
  });

  test('a second Guiding Bolt has the advantage of the first, and leaves its own', async () => {
    const fight = await seedFight(heroFor('Cleric', 1, 'guiding-bolt'), [{}]);
    resultsOf(await castRow(fight, GUIDING, { d20: 10 }));
    await realDb()
      .update(combatParticipants)
      .set({ actionUsed: false })
      .where(eq(combatParticipants.id, fight.heroId));
    await turnTo(fight, 2, 0);
    const [second] = resultsOf(await castRow(fight, GUIDING));
    expect(second.advantage).toBe(true);
    expect(second.d20Rolls).toHaveLength(2);
  });

  test('Scorching Ray after Guiding Bolt: only the first ray at that target has advantage', async () => {
    const fight = await seedFight(
      { ...heroFor('Cleric', 5, 'guiding-bolt'), preparedSpells: 'Guiding Bolt, Scorching Ray' },
      [{}, {}],
    );
    const [wolf, other] = fight.wolfIds;
    resultsOf(await castRow(fight, GUIDING, { d20: 10 }));
    await realDb()
      .update(combatParticipants)
      .set({ actionUsed: false })
      .where(eq(combatParticipants.id, fight.heroId));
    await turnTo(fight, 2, 0);
    // The marked wolf is named second: the first ray, at the other wolf, does not use the mark.
    const results = resultsOf(
      await cast(fight, 'scorching-ray', 'Scorching Ray', [other, wolf], { slotLevel: 3 }),
    );
    expect(results.map((result) => result.strikes.map((ray: Json) => ray.advantage))).toEqual([
      [false, false],
      [true, false],
    ]);
  });

  test('Vicious Mockery: the target has disadvantage on its next attack, one time', async () => {
    const fight = await seedFight(heroFor('Bard', 1, 'vicious-mockery'), [{ x: 4 }, { x: 4 }]);
    const [wolf, other] = fight.wolfIds;
    seedD20(2);
    const [result] = resultsOf(
      await castRow(fight, { id: 'vicious-mockery', name: 'Vicious Mockery' }),
    );
    expect(result.spellNote).toBe('Wolf 1 has disadvantage on its next attack.');
    expect((await nextAttack(fight, wolf, fight.heroId)).disadvantageSources).toEqual([
      'Vicious Mockery',
    ]);
    expect((await nextAttack(fight, other, fight.heroId)).disadvantage).toBe(false);
    // It lasts through the wolf's own turn, and no longer.
    await turnTo(fight, 1, 2);
    expect((await nextAttack(fight, wolf, fight.heroId)).disadvantage).toBe(false);
  });

  test('Shocking Grasp takes the reaction of the target', async () => {
    const fight = await seedFight(heroFor('Wizard', 1, 'shocking-grasp'), [{ x: 4 }, { x: 4 }]);
    const [result] = resultsOf(
      await castRow(fight, { id: 'shocking-grasp', name: 'Shocking Grasp' }, { d20: 10 }),
    );
    expect(result.spellNote).toBe('Wolf 1 cannot take reactions until its next turn starts.');
    const rows = await realDb()
      .select({ id: combatParticipants.id, reactionUsed: combatParticipants.reactionUsed })
      .from(combatParticipants)
      .where(eq(combatParticipants.encounterId, fight.encounterId));
    expect(rows.filter((row) => row.reactionUsed).map((row) => row.id)).toEqual([fight.wolfIds[0]]);
  });

  test('Vampiric Touch heals the caster by half, never above the maximum', async () => {
    for (const { before, room } of [
      { before: 5, room: 25 },
      { before: 29, room: 1 },
    ]) {
      const fight = await seedFight(heroFor('Wizard', 5, 'vampiric-touch'), [{ x: 4 }]);
      await realDb()
        .update(combatParticipantStatus)
        .set({ currentHp: before })
        .where(eq(combatParticipantStatus.participantId, fight.heroId));
      await realDb()
        .update(characterStats)
        .set({ currentHitPoints: before })
        .where(eq(characterStats.characterId, fight.characterId));
      const [result] = resultsOf(
        await castRow(
          fight,
          { id: 'vampiric-touch', name: 'Vampiric Touch', slot: 3 },
          { d20: 10 },
        ),
      );
      const healed = Math.min(room, Math.floor(result.finalDamage / 2));
      expect(await hpOf(fight.heroId)).toBe(before + healed);
      expect(result.spellNote).toMatch(new RegExp(`^Adda regains ${healed} hit points?\\.$`));
      expect(await concentrationOf(fight)).toEqual([]);
    }
  });

  test.each([
    ['blight', 'Blight', 'Druid', 4],
    ['poison-spray', 'Poison Spray', 'Druid', undefined],
    ['vicious-mockery', 'Vicious Mockery', 'Bard', undefined],
    ['sacred-flame', 'Sacred Flame', 'Cleric', undefined],
    ['inflict-wounds', 'Inflict Wounds', 'Cleric', 1],
  ])('%s hits one creature: two are refused, and one named twice is hit once', async (...row) => {
    const [id, name, hero, slotLevel] = row;
    const extra = slotLevel ? { slotLevel } : {};
    const fight = await seedFight(heroFor(hero, 7, id), [{ x: 4 }, { x: 4 }]);
    const [wolf, other] = fight.wolfIds;
    await expectRefusal(
      fight,
      await cast(fight, id, name, [wolf, other], extra),
      'it hits one target, so name one target',
    );
    const results = resultsOf(await cast(fight, id, name, [wolf, wolf], extra));
    expect(results).toHaveLength(1);
    expect(await hpOf(wolf)).toBe(200 - results[0].finalDamage);
  });

  test('Acid Splash hits two creatures that stand within 5 feet of each other, with one roll', async () => {
    const splash = (fight: Fight, targets: string[]) =>
      cast(fight, 'acid-splash', 'Acid Splash', targets);
    const near = await seedFight(heroFor('Wizard', 1, 'acid-splash'), [{}, {}, {}]);
    await expectRefusal(near, await splash(near, near.wolfIds), 'name at most 2 targets');
    await expectRefusal(
      near,
      await splash(near, [near.wolfIds[0], near.wolfIds[2]]),
      'within 5 feet of each other',
    );
    const results = resultsOf(await splash(near, near.wolfIds.slice(0, 2)));
    expect(results).toHaveLength(2);
    const rolled = results.filter((result) => !result.saved).map((result) => result.finalDamage);
    expect(new Set(rolled).size).toBeLessThanOrEqual(1);
  });

  test("a Boss Move's strike follows Blur and Vicious Mockery, and uses up the mark", async () => {
    const fight = await seedFight(heroFor('Wizard', 3, 'blur'), [{ x: 4 }]);
    const [wolf] = fight.wolfIds;
    const strike = async () => {
      await realDb()
        .update(combatParticipants)
        .set({
          bossMoves: [
            {
              slot: 'Opener',
              name: 'Slam',
              effect: { kind: 'strike', ability: 'dex' },
              tell: 'The wolf coils.',
              telegraph: null,
              counterplay: 'none',
            },
          ],
          monsterAttack: {
            source: 'authored',
            attacks: [
              {
                name: 'Slam',
                attackBonus: 5,
                damageDice: '1d4',
                damageBonus: 0,
                damageType: 'bludgeoning',
                reachFeet: 5,
              },
            ],
          },
        } as never)
        .where(eq(combatParticipants.id, wolf));
      await realDb()
        .delete(combatBossState)
        .where(eq(combatBossState.encounterId, fight.encounterId));
      const { lines } = await runBossMoveWindow({
        encounterId: fight.encounterId,
        userId,
        state: await CombatEncounterService.getCombatState(fight.encounterId, userId),
      });
      return lines.join(' ');
    };
    const plain = await strike();
    expect(plain).toContain('Boss Move: Slam (Opener)');
    expect(plain).not.toContain('advantage');
    await markNextAttack({
      encounterId: fight.encounterId,
      side: 'by',
      participantId: wolf,
      spellName: 'Vicious Mockery',
      untilTurnOf: wolf,
    });
    expect(await strike()).toContain('(disadvantage: Vicious Mockery)');
    expect(await strike()).not.toContain('advantage');
    resultsOf(await cast(fight, 'blur', 'Blur', [fight.heroId], { slotLevel: 2 }));
    expect(await strike()).toContain('(disadvantage: target is blurred)');
  });

  test('Blight: refused free on undead and constructs; a plant takes the maximum', async () => {
    const blight = { id: 'blight', name: 'Blight', slot: 4 };
    for (const type of ['undead', 'Construct']) {
      const fight = await seedFight(heroFor('Druid', 7, 'blight'), [{ type }]);
      await expectRefusal(fight, await castRow(fight, blight), 'it does nothing to Wolf 1');
    }
    const fight = await seedFight(heroFor('Druid', 7, 'blight'), [{ type: 'plant' }]);
    const [result] = resultsOf(await castRow(fight, blight));
    expect(result.damageRolls[0].faces).toEqual(Array.from({ length: 8 }, () => 8));
    expect(result.finalDamage).toBe(result.saved ? 32 : 64);
  });

  const concentrationOf = (fight: Fight) =>
    realDb()
      .select({ spellName: characterConcentration.spellName })
      .from(characterConcentration)
      .where(eq(characterConcentration.characterId, fight.characterId));

  const versionOf = async (fight: Fight) => {
    const [row] = await realDb()
      .select({ version: combatEncounters.version })
      .from(combatEncounters)
      .where(eq(combatEncounters.id, fight.encounterId));
    return row;
  };

  test('Blur: attacks against the hero have disadvantage while the hero concentrates', async () => {
    const fight = await seedFight(heroFor('Wizard', 3, 'blur'), [{ x: 4 }]);
    const [wolf] = fight.wolfIds;
    expect((await nextAttack(fight, wolf, fight.heroId)).disadvantage).toBe(false);
    resultsOf(await cast(fight, 'blur', 'Blur', [fight.heroId], { slotLevel: 2 }));
    expect(await concentrationOf(fight)).toEqual([{ spellName: 'Blur' }]);
    for (let times = 0; times < 2; times += 1) {
      expect((await nextAttack(fight, wolf, fight.heroId)).disadvantageSources).toEqual([
        'target is blurred',
      ]);
    }
    expect((await nextAttack(fight, fight.heroId, wolf)).disadvantage).toBe(false);
    await realDb()
      .delete(characterConcentration)
      .where(eq(characterConcentration.characterId, fight.characterId));
    expect((await nextAttack(fight, wolf, fight.heroId)).disadvantage).toBe(false);
  });

  test.each([
    ['holy-aura', 'Holy Aura'],
    ['globe-of-invulnerability', 'Globe of Invulnerability'],
  ])('%s is refused until it has a rule, at no cost', async (id, name) => {
    const fight = await seedFight(heroFor('Cleric', 17, id), [{}]);
    await expectRefusal(
      fight,
      await cast(fight, id, name, [fight.heroId], { slotLevel: 8 }),
      `${name} has no rule in a fight yet, so nothing is spent`,
    );
    expect(await concentrationOf(fight)).toEqual([]);
  });

  const heroRow = async (fight: Fight) => {
    const [row] = await realDb()
      .select({
        actionUsed: combatParticipants.actionUsed,
        bonusActionUsed: combatParticipants.bonusActionUsed,
      })
      .from(combatParticipants)
      .where(eq(combatParticipants.id, fight.heroId));
    return row;
  };

  const movementOf = async (fight: Fight) => {
    const [{ state }] = await realDb()
      .select({ state: tacticalMaps.state })
      .from(tacticalMaps)
      .where(eq(tacticalMaps.sessionId, fight.sessionId));
    return (state as TacticalMap).entities.find((entity) => entity.id === fight.heroId)!
      .movementRemaining;
  };

  /** The hero's next turn: the actions are back. */
  const freshTurn = (fight: Fight) =>
    realDb()
      .update(combatParticipants)
      .set({ actionUsed: false, bonusActionUsed: false })
      .where(eq(combatParticipants.id, fight.heroId));

  const act = (fight: Fight, intent: Json) =>
    call(`/v1/combat/${fight.encounterId}/intent`, {
      source: 'dm',
      intent: { actorId: fight.heroId, ...intent },
      origin: 'typed',
    });

  const offered = async (fight: Fight) =>
    (await getLegalCombatActions(fight.encounterId, userId)).actions as Json[];

  const loseConcentration = (fight: Fight) =>
    realDb()
      .delete(characterConcentration)
      .where(eq(characterConcentration.characterId, fight.characterId));

  test.each(PLAYER_COMBAT_SELF_SPELLS.map(({ id, name, note }) => [name, id, note] as const))(
    '%s: the chip casts it, and the player and the DM read what it does',
    async (name, id, note) => {
      const spell = getSpellById(id)!;
      const fight = await seedFight(heroFor('Wizard', 9, id), [{ x: 4 }]);
      const chip = (await offered(fight)).find((action) => action.spellId === id);
      expect(chip).toMatchObject({ label: `Cast ${name}`, groupTargetIds: [fight.heroId] });
      expect(chip).not.toHaveProperty('narrated');
      const body = selfSpellChipIntent(fight.heroId, { id, name }, spell.level);
      const results = resultsOf(await act(fight, body));
      const cost = spell.castingTime === '1 bonus action' ? 'bonus action' : 'action';
      expect(linesOf(fight, [fight.heroId], results)).toEqual([
        `⚙️ Engine: Adda casts ${name}. The ${cost} is spent. No roll, no damage, no wound. ${note}`,
      ]);
      expect(await dmFacts(fight)).toContain(
        `Adda casts ${name}. The ${cost} is spent. No roll, no damage, no wound. ${note} Narrate`,
      );
      expect(await heroRow(fight)).toEqual({
        actionUsed: cost === 'action',
        bonusActionUsed: cost !== 'action',
      });
      if (spell.level) expect(await usedSlots(fight, spell.level)).toBe(1);
      expect(await concentrationOf(fight)).toEqual(
        spell.concentration ? [{ spellName: name }] : [],
      );
      expect(await hpOf(fight.wolfIds[0])).toBe(200);
    },
  );

  test.each([
    ['alter-self', 2, 'has no rule in a fight yet'],
    ['antilife-shell', 5, 'has no rule in a fight yet'],
    ['antimagic-field', 5, 'has no rule in a fight yet'],
    ['control-weather', 5, 'takes 10 minutes to cast, too long for a fight'],
    ['find-the-path', 5, 'takes 1 minute to cast, too long for a fight'],
    ['friends', undefined, 'has no rule in a fight yet'],
    ['mislead', 5, 'has no rule in a fight yet'],
    ['shapechange', 5, 'has no rule in a fight yet'],
    ['tree-stride', 5, 'has no rule in a fight yet'],
  ])('%s took a slot and did nothing: refused at no cost', async (id, slotLevel, why) => {
    const { name } = getSpellById(id)!;
    const fight = await seedFight(heroFor('Druid', 9, id), [{}]);
    const answer = await cast(fight, id, name, [fight.heroId], { slotLevel });
    await expectRefusal(fight, answer, `${name} ${why}, so nothing is spent`);
    const asArea = await call(`/v1/sessions/${fight.sessionId}/tactical-map/aoe-cast`, {
      phase: 'propose',
      actorId: fight.heroId,
      spellId: id,
      origin: { x: 3, y: 3 },
      direction: null,
      slotLevel: slotLevel ?? null,
    });
    await expectRefusal(
      fight,
      asArea,
      `it ${why} — cast another spell or take another action; no slot was spent`,
    );
    expect(await concentrationOf(fight)).toEqual([]);
  });

  test('Expeditious Retreat: a Dash with the cast, then one for the bonus action each turn', async () => {
    const fight = await seedFight(heroFor('Wizard', 3, 'expeditious-retreat'), [{ x: 9 }]);
    const dash = { type: 'cunning_action', mode: 'dash' };
    const dashChip = async () =>
      (await offered(fight)).find((action) => action.label === 'Dash (Expeditious Retreat)');
    expect(await dashChip()).toBeUndefined();
    expect((await act(fight, dash)).status).toBe(422);
    resultsOf(
      await cast(fight, 'expeditious-retreat', 'Expeditious Retreat', [fight.heroId], {
        slotLevel: 1,
      }),
    );
    expect(await movementOf(fight)).toBe(60);
    // The cast took the bonus action of this turn.
    expect(await dashChip()).toBeUndefined();
    expect((await act(fight, dash)).status).toBe(422);
    await freshTurn(fight);
    expect(await dashChip()).toMatchObject(dash);
    const again = await act(fight, dash);
    expect(again.status, JSON.stringify(again.json)).toBe(200);
    expect(await movementOf(fight)).toBe(90);
    expect(await heroRow(fight)).toEqual({ actionUsed: false, bonusActionUsed: true });
    await freshTurn(fight);
    // Only the Dash: Disengage and Hide stay the Rogue's.
    expect((await act(fight, { ...dash, mode: 'disengage' })).status).toBe(422);
    await loseConcentration(fight);
    expect(await dashChip()).toBeUndefined();
    expect((await act(fight, dash)).status).toBe(422);
  });

  test('Pass Without Trace: +10 to the Hide check while the hero concentrates', async () => {
    const fight = await seedFight(heroFor('Druid', 3, 'pass-without-trace'), [{ x: 9 }]);
    const hideChip = async () =>
      (await offered(fight)).find((action) => action.checkKind === 'hide')!.checkModifier as number;
    const hide = async () => {
      const answer = await act(fight, { type: 'check', checkKind: 'hide', d20: 5 });
      expect(answer.status, JSON.stringify(answer.json)).toBe(200);
      return answer.json.result as Json;
    };
    const before = await hideChip();
    resultsOf(
      await cast(fight, 'pass-without-trace', 'Pass Without Trace', [fight.heroId], {
        slotLevel: 2,
      }),
    );
    await freshTurn(fight);
    expect(await hideChip()).toBe(before + 10);
    const result = await hide();
    expect(result.actorRoll).toMatchObject({ d20: 5, modifier: before + 10 });
    expect(result.engineLine).toContain('with Pass Without Trace');
    await loseConcentration(fight);
    await freshTurn(fight);
    expect((await hide()).actorRoll.modifier).toBe(before);
  });

  test('a self spell with no slot left has no chip, and no grey row that says "describe it"', async () => {
    const fight = await seedFight(heroFor('Wizard', 3, 'blur'), [{}]);
    await realDb()
      .update(characterSpellSlots)
      .set({ usedSlots: 3 })
      .where(eq(characterSpellSlots.characterId, fight.characterId));
    expect((await offered(fight)).filter((action) => action.spellId === 'blur')).toEqual([]);
  });

  test('a self spell with odd input: a foe as its target, a loose name, no slot, twice, two spells', async () => {
    const fight = await seedFight(
      heroFor('Wizard', 5, 'blur, detect-magic, expeditious-retreat, scorching-ray'),
      [{ x: 4 }],
    );
    const [wolf] = fight.wolfIds;
    const noSlot = await cast(fight, 'detect-magic', 'Detect Magic', [fight.heroId]);
    await expectRefusal(fight, noSlot, 'needs a spell slot level');

    // The wolf is named, and the spell is written loosely: the hero is the one who gets it.
    const [result] = resultsOf(
      await cast(fight, 'DETECT_MAGIC', 'detect magic', [wolf, wolf], { slotLevel: 3 }),
    );
    expect(result).toMatchObject({ spellName: 'Detect Magic', utilityCast: true });
    expect(await usedSlots(fight, 3)).toBe(1);

    const again = await cast(fight, 'blur', 'Blur', [fight.heroId], { slotLevel: 2 });
    expect(again.status).toBe(422);
    expect(await concentrationOf(fight)).toEqual([{ spellName: 'Detect Magic' }]);

    // A bonus-action spell and a spell with a slot do not fit in one turn (2014 rules).
    await freshTurn(fight);
    await turnTo(fight, 2, 0);
    resultsOf(
      await cast(fight, 'expeditious-retreat', 'Expeditious Retreat', [wolf], { slotLevel: 1 }),
    );
    expect(await concentrationOf(fight)).toEqual([{ spellName: 'Expeditious Retreat' }]);
    const ray = await cast(fight, 'scorching-ray', 'Scorching Ray', [wolf], { slotLevel: 2 });
    expect(ray.status).toBe(422);
    expect(await usedSlots(fight, 2)).toBe(0);
  });

  test('Expeditious Retreat works in a fight with no board', async () => {
    const fight = await seedFight(heroFor('Wizard', 3, 'expeditious-retreat'), [{}]);
    await realDb().delete(tacticalMaps).where(eq(tacticalMaps.sessionId, fight.sessionId));
    resultsOf(
      await cast(fight, 'expeditious-retreat', 'Expeditious Retreat', [fight.heroId], {
        slotLevel: 1,
      }),
    );
    expect(await usedSlots(fight, 1)).toBe(1);
  });
});
