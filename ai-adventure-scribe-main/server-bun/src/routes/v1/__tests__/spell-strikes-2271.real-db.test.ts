/**
 * #2271: the spells that worked in a fight and did the wrong thing, through the real routes against
 * a real database, with real dice: Magic Missile's darts and Eldritch Blast's beams are shared
 * between the targets, an area has one damage roll, Acid Arrow does half on a miss, and Spirit
 * Guardians no longer takes a slot for nothing.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL — see services/__tests__/fixtures/real-db.ts.
 */
import { afterAll, afterEach, expect, mock, spyOn, test } from 'bun:test';
import { and, eq } from 'drizzle-orm';

import {
  campaigns,
  characterConcentration,
  characterLevelChoices,
  characters,
  characterSpellSlots,
  characterStats,
  characterSubclasses,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  gameSessions,
  tacticalMaps,
} from '../../../../../db/schema/index';
import { formatCombatEngineParts } from '../../../../../shared/combat-outcome-transcript';
import { setRngSeed } from '../../../lib/rng.js';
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

const USER_PREFIX = 'spell-strikes-user-';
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
const { markHiddenAttacker } = await importWithRealDb(
  () => import('../../../services/combat/combat-turn-flags.js'),
);

const { CombatHPService } = await importWithRealDb(
  () => import('../../../services/combat-hp-service.js'),
);

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** An armor class that every roll but a 1 hits, and one that every roll but a 20 misses. */
const EASY = 2;
const HARD = 45;

describeWithDb('beams, darts and one damage roll through the real routes (#2271)', () => {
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
    wolves: Array<{ ac?: number; hp?: number }>,
  ) => {
    const db = realDb();
    const [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('2271-strikes') })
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
    await db
      .insert(characterSpellSlots)
      .values(
        [1, 2, 3].map((spellLevel) => ({ characterId, spellLevel, totalSlots: 3, usedSlots: 0 })),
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
        ...wolves.map(({ ac = EASY, hp = 200 }, index) => ({
          encounterId,
          name: `Wolf ${index + 1}`,
          participantType: 'monster' as const,
          turnOrder: index + 1,
          initiative: 10 - index,
          armorClass: ac,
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
      width: 12,
      height: 10,
      round: 1,
      sceneDescription: 'A field',
      cells: Array.from({ length: 10 }, () =>
        Array.from({ length: 12 }, () => ({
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
        x: index === 0 ? 3 : 5,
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
    for (const level of [1, 2, 3]) expect(await usedSlots(fight, level)).toBe(0);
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

  const WIZARD = {
    class: 'Wizard',
    level: 5,
    preparedSpells: 'Magic Missile, Burning Hands, Acid Arrow',
  };
  const warlock = (level: number) => ({ class: 'Warlock', level, cantrips: 'eldritch-blast' });
  const missile = (fight: Fight, targetIds: string[], slotLevel = 1) =>
    cast(fight, 'magic-missile', 'Magic Missile', targetIds, { slotLevel });
  const blast = (fight: Fight, targetIds: string[], extra: Record<string, unknown> = {}) =>
    cast(fight, 'eldritch-blast', 'Eldritch Blast', targetIds, extra);

  test.each([
    { slot: 1, targets: 1, dice: ['3d4'] },
    { slot: 1, targets: 2, dice: ['2d4', '1d4'] },
    { slot: 1, targets: 3, dice: ['1d4', '1d4', '1d4'] },
    { slot: 2, targets: 2, dice: ['2d4', '2d4'] },
    { slot: 3, targets: 3, dice: ['2d4', '2d4', '1d4'] },
  ])(
    'Magic Missile, level $slot slot, $targets targets: $dice',
    async ({ slot, targets, dice }) => {
      const fight = await seedFight(
        WIZARD,
        Array.from({ length: targets }, () => ({})),
      );
      const results = resultsOf(await missile(fight, fight.wolfIds, slot));
      expect(results.map(diceOf)).toEqual([...dice]);
      for (const [index, result] of results.entries()) {
        // Each dart keeps its own +1.
        expect(result.damageRolls[0].modifier).toBe(Number(dice[index][0]));
        expect(await hpOf(fight.wolfIds[index])).toBe(200 - result.finalDamage);
      }
      expect(await usedSlots(fight, slot)).toBe(1);
    },
  );

  test('the line says how many darts each creature takes, and the DM reads the same', async () => {
    const fight = await seedFight(WIZARD, [{}, {}]);
    const results = resultsOf(await missile(fight, fight.wolfIds));
    const lines = linesOf(fight, fight.wolfIds, results);
    expect(lines[0]).toContain('Adda cast Magic Missile at Wolf 1 (2 darts) — AUTO-HIT.');
    expect(lines[1]).toContain('Adda cast Magic Missile at Wolf 2 (1 dart) — AUTO-HIT.');
    const facts = await dmFacts(fight);
    expect(facts).toContain('at Wolf 1 (2 darts) — AUTO-HIT.');
    expect(facts).toContain('at Wolf 2 (1 dart) — AUTO-HIT.');
  });

  test('more targets than darts, or a target named twice beside another: refused, at no cost', async () => {
    const fight = await seedFight(WIZARD, [{}, {}, {}, {}]);
    const [first, second] = fight.wolfIds;
    await expectRefusal(fight, await missile(fight, fight.wolfIds), 'it has 3 darts');
    await expectRefusal(
      fight,
      await missile(fight, [first, first, second]),
      'name each target one time',
    );
    // One creature three times is one creature: three darts, not nine.
    const results = resultsOf(await missile(fight, [first, first, first]));
    expect(results.map(diceOf)).toEqual(['3d4']);
  });

  test.each([
    { level: 4, beams: 1 },
    { level: 5, beams: 2 },
    { level: 11, beams: 3 },
    { level: 17, beams: 4 },
  ])('Eldritch Blast at level $level: $beams attack rolls', async ({ level, beams }) => {
    const fight = await seedFight(warlock(level), [{}]);
    setRngSeed(11);
    const [result] = resultsOf(await blast(fight, fight.wolfIds, { d20: 15 }));
    const strikes: Json[] = result.strikes ?? [result];
    expect(strikes).toHaveLength(beams);
    // The player's die is the first beam's only.
    expect(strikes[0].d20).toBe(15);
    expect(strikes.slice(1).some((strike) => strike.d20 !== 15)).toBe(beams > 1);
    for (const strike of strikes.filter((each) => each.hit && !each.isCritical)) {
      expect(diceOf(strike)).toBe('1d10');
    }
    const total = strikes.reduce((sum, strike) => sum + strike.finalDamage, 0);
    expect(result.finalDamage).toBe(total);
    expect(await hpOf(fight.wolfIds[0])).toBe(200 - total);
    expect(result.targetNewHp).toBe(200 - total);

    const lines = linesOf(fight, fight.wolfIds, [result]);
    expect(lines).toHaveLength(beams);
    if (beams > 1) {
      expect(lines[1]).toContain(`at Wolf 1 (beam 2 of ${beams}) — spell attack`);
      expect(await dmFacts(fight)).toContain(`at Wolf 1 (beam 2 of ${beams}) — spell attack`);
    } else {
      expect(lines[0]).not.toContain('beam');
    }
  });

  test('three beams at two targets: two and one, each with its own roll and armor class', async () => {
    const fight = await seedFight(warlock(11), [{}, { ac: HARD }]);
    setRngSeed(11);
    const results = resultsOf(await blast(fight, fight.wolfIds, { d20: 12 }));
    expect(results).toHaveLength(2);
    expect(results[0].strikes.map((strike: Json) => strike.strikeLabel)).toEqual([
      'beam 1 of 3',
      'beam 2 of 3',
    ]);
    expect(results[1]).toMatchObject({ strikeLabel: 'beam 3 of 3', hit: false, targetAC: HARD });
    expect(await hpOf(fight.wolfIds[1])).toBe(200);
  });

  test('a beam is not spent on a dead creature: it goes to the next target', async () => {
    const fight = await seedFight(warlock(11), [{ hp: 1 }, {}]);
    setRngSeed(11);
    const results = resultsOf(await blast(fight, fight.wolfIds, { d20: 12 }));
    expect(results[0]).toMatchObject({ strikeLabel: 'beam 1 of 3', targetIsDead: true });
    expect(results[1].strikes.map((strike: Json) => strike.strikeLabel)).toEqual([
      'beam 2 of 3',
      'beam 3 of 3',
    ]);
  });

  test('the beam of a dead creature goes back to a target that was named before it', async () => {
    const fight = await seedFight(warlock(17), [{}, { hp: 1 }]);
    setRngSeed(11);
    const results = resultsOf(await blast(fight, fight.wolfIds, { d20: 12 }));
    expect(results[0].strikes.map((strike: Json) => strike.strikeLabel)).toEqual([
      'beam 1 of 4',
      'beam 2 of 4',
      'beam 4 of 4',
    ]);
    expect(results[1]).toMatchObject({ strikeLabel: 'beam 3 of 4', targetIsDead: true });
    expect(await hpOf(fight.wolfIds[0])).toBe(200 - results[0].finalDamage);
  });

  test('when every named creature is down, the line says how many beams were not used', async () => {
    const fight = await seedFight(warlock(17), [{ hp: 1 }, { hp: 1 }, {}]);
    setRngSeed(11);
    const targets = fight.wolfIds.slice(0, 2);
    const results = resultsOf(await blast(fight, targets, { d20: 12 }));
    const lines = linesOf(fight, targets, results);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('2 beams not used: no named target is left.');
    expect(await dmFacts(fight)).toContain('2 beams not used: no named target is left.');
  });

  test('the result shows the first beam as the die, not the last one (the roll tray reads it)', async () => {
    const fight = await seedFight(warlock(5), [{ ac: 13 }]);
    setRngSeed(11);
    const [result] = resultsOf(await blast(fight, fight.wolfIds, { d20: 2 }));
    expect(result).toMatchObject({ d20: 2, totalAttackRoll: 2 + result.attackBonus });
    expect(result.strikes[0]).toMatchObject({ d20: 2, hit: false });
  });

  test('a failure in the second beam leaves nothing behind, with an id and without one', async () => {
    const fight = await seedFight(warlock(5), [{}]);
    const applyDamage = CombatHPService.applyDamage.bind(CombatHPService);
    for (const extra of [{}, { actionId: crypto.randomUUID() }]) {
      let hits = 0;
      const spy = spyOn(CombatHPService, 'applyDamage').mockImplementation((...args) => {
        hits += 1;
        if (hits === 2) throw new Error('the database went away');
        return applyDamage(...args);
      });
      setRngSeed(11);
      const answer = await blast(fight, fight.wolfIds, { d20: 12, ...extra });
      spy.mockRestore();
      expect(hits).toBe(2);
      expect(answer.status).toBe(500);
      expect(await hpOf(fight.wolfIds[0])).toBe(200);
      const [row] = await realDb()
        .select({ actionUsed: combatParticipants.actionUsed })
        .from(combatParticipants)
        .where(eq(combatParticipants.id, fight.heroId));
      expect(row.actionUsed).toBe(false);
    }
    // The same cast can be made after it.
    expect(resultsOf(await blast(fight, fight.wolfIds, { d20: 12 }))).toHaveLength(1);
  });

  test('two posts of one cast with the same id are one cast', async () => {
    const fight = await seedFight(warlock(5), [{}]);
    const actionId = crypto.randomUUID();
    const answers = await Promise.all(
      [1, 2].map(() => blast(fight, fight.wolfIds, { d20: 12, actionId })),
    );
    const [first, second] = answers.map((answer) => resultsOf(answer)[0]);
    expect(second).toEqual(first);
    expect(await hpOf(fight.wolfIds[0])).toBe(200 - first.finalDamage);
  });

  test("Agonizing Blast is on both beams, and Dark One's Blessing comes one time", async () => {
    const fight = await seedFight(warlock(5), [{}, { hp: 1 }]);
    const db = realDb();
    await db.insert(characterLevelChoices).values({
      characterId: fight.characterId,
      className: 'Warlock',
      classLevel: 2,
      kind: 'invocations',
      choice: { options: ['agonizing-blast'] },
    });
    await db.insert(characterSubclasses).values({
      characterId: fight.characterId,
      className: 'Warlock',
      subclassName: 'The Fiend',
      chosenAtLevel: 1,
    });
    setRngSeed(11);
    const results = resultsOf(await blast(fight, fight.wolfIds, { d20: 12 }));
    for (const result of results) {
      expect(result).toMatchObject({ hit: true, isCritical: false });
      expect(result.damageRolls[0]).toMatchObject({ dice: '1d10', modifier: 3 });
    }
    const blessings = linesOf(fight, fight.wolfIds, results)
      .join(' ')
      .match(/Dark One's Blessing/g);
    expect(blessings).toHaveLength(1);
    expect(results[1].targetIsDead).toBe(true);
  });

  test('Agonizing Blast adds Charisma to each of two beams at one creature', async () => {
    const fight = await seedFight(warlock(5), [{}]);
    await realDb()
      .insert(characterLevelChoices)
      .values({
        characterId: fight.characterId,
        className: 'Warlock',
        classLevel: 2,
        kind: 'invocations',
        choice: { options: ['agonizing-blast'] },
      });
    setRngSeed(11);
    const [result] = resultsOf(await blast(fight, fight.wolfIds, { d20: 12 }));
    const faces = result.strikes.map((strike: Json) => strike.damageRolls[0].faces[0] as number);
    expect(faces).toHaveLength(2);
    expect(result.finalDamage).toBe(faces[0] + faces[1] + 6);
    for (const line of linesOf(fight, fight.wolfIds, [result])) {
      expect(line).toContain('3 force (Agonizing Blast)');
    }
  });

  test('the caster is not a target of the beams', async () => {
    const fight = await seedFight(warlock(5), [{}]);
    await expectRefusal(
      fight,
      await blast(fight, [fight.wolfIds[0], fight.heroId]),
      'it does not aim at its caster',
    );
  });

  test('only the first beam has the advantage of a hidden caster', async () => {
    const fight = await seedFight(warlock(5), [{}]);
    await markHiddenAttacker(fight.encounterId, fight.heroId);
    const [result] = resultsOf(await blast(fight, fight.wolfIds));
    expect(result.strikes.map((strike: Json) => strike.advantage)).toEqual([true, false]);
  });

  test('more targets than beams: refused, at no cost', async () => {
    const fight = await seedFight(warlock(4), [{}, {}]);
    await expectRefusal(
      fight,
      await blast(fight, fight.wolfIds),
      'it has 1 beam, so name one target',
    );
  });

  test('Burning Hands has one damage roll for every creature in it', async () => {
    const fight = await seedFight(WIZARD, [{}, {}, {}]);
    const answer = await call(`/v1/sessions/${fight.sessionId}/tactical-map/aoe-cast`, {
      phase: 'propose',
      actorId: fight.heroId,
      spellId: 'burning-hands',
      origin: { x: 5, y: 3 },
      direction: null,
      slotLevel: 3,
      actionOrigin: 'action_bar',
    });
    expect(answer.status, JSON.stringify(answer.json)).toBe(200);
    const results = answer.json.result.results as Json[];
    expect(results).toHaveLength(3);
    const [faces] = results.map((result) => result.damageRolls[0].faces as number[]);
    expect(faces).toHaveLength(5);
    const total = faces.reduce((sum, face) => sum + face, 0);
    for (const result of results) {
      expect(result.damageRolls[0].faces).toEqual(faces);
      expect(result.finalDamage).toBe(result.saved ? Math.floor(total / 2) : total);
    }
  });

  test.each([
    { slotLevel: 2, dice: '4d4' },
    { slotLevel: 3, dice: '5d4' },
  ])('Acid Arrow that misses does half of $dice', async ({ slotLevel, dice }) => {
    const fight = await seedFight(WIZARD, [{ ac: HARD }]);
    const [result] = resultsOf(
      await cast(fight, 'acid-arrow', 'Acid Arrow', fight.wolfIds, { slotLevel, d20: 10 }),
    );
    const [roll] = result.damageRolls;
    const total = roll.faces.reduce((sum: number, face: number) => sum + face, 0);
    expect(result).toMatchObject({ hit: false, isCritical: false });
    expect(roll).toMatchObject({ dice, changes: ['halved by the miss'] });
    expect(result.finalDamage).toBe(Math.floor(total / 2));
    expect(await hpOf(fight.wolfIds[0])).toBe(200 - result.finalDamage);
    const words = `MISS (half damage). ${result.finalDamage} acid damage.`;
    expect(linesOf(fight, fight.wolfIds, [result])[0]).toContain(words);
    expect(await dmFacts(fight)).toContain(
      `MISS (half damage on a miss). ${result.finalDamage} acid damage.`,
    );
  });

  test('Acid Arrow that hits does all of it', async () => {
    const fight = await seedFight(WIZARD, [{}]);
    const [result] = resultsOf(
      await cast(fight, 'acid-arrow', 'Acid Arrow', fight.wolfIds, { slotLevel: 2, d20: 10 }),
    );
    const total = result.damageRolls[0].faces.reduce((sum: number, face: number) => sum + face, 0);
    expect(result).toMatchObject({ hit: true, finalDamage: total });
  });

  test('Spirit Guardians is refused on both routes: no slot, no action, no concentration', async () => {
    const fight = await seedFight(
      { class: 'Cleric', level: 5, preparedSpells: 'Spirit Guardians' },
      [{}],
    );
    await expectRefusal(
      fight,
      await cast(fight, 'spirit-guardians', 'Spirit Guardians', [fight.heroId], { slotLevel: 3 }),
      'Spirit Guardians has no rule in a fight yet, so nothing is spent',
    );
    await expectRefusal(
      fight,
      await call(`/v1/sessions/${fight.sessionId}/tactical-map/aoe-cast`, {
        phase: 'propose',
        actorId: fight.heroId,
        spellId: 'spirit-guardians',
        origin: { x: 3, y: 3 },
        direction: null,
        slotLevel: 3,
        actionOrigin: 'action_bar',
      }),
      'no slot was spent',
    );
    expect(
      await realDb()
        .select()
        .from(characterConcentration)
        .where(eq(characterConcentration.characterId, fight.characterId)),
    ).toEqual([]);
  });
});
