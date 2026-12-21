/* eslint-disable max-lines -- one fixture (campaign -> character -> session -> encounter ->
   board) rebuilt per test, because every assertion below is about a fight that ENDS, and each
   ending destroys the encounter and the board it ends. Splitting the file would mean standing
   the same chain up twice. */
/**
 * #2580: a player has a way out of a fight the end guard holds open.
 *
 * Before this, the guard from #2524 refused a DM scene end while a hostile stood, and the only
 * exits it honoured were the DM's own `combat_exits`. So a fight the player wanted out of could
 * only end by killing everything: the Disengage chip moved the token and recorded nothing, and
 * no control produced an exit for the player's own side. The player was stuck in initiative with
 * a 409 on every `end`.
 *
 * Real database throughout, through `executeCombatIntent` and `concludeEncounter` — the two
 * functions the intent and end routes call — not through the HTTP route itself (the wire body is
 * pinned separately: intent-schema.test.ts and the client pipeline test). The failure this has
 * to not have again lives in the seam between the intent that records the exit, the participant
 * row that leaves the turn order, and the guard that reads both back — a mocked `db` papers over
 * exactly that seam (fixtures/real-db.ts explains why, at length).
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL — see fixtures/real-db.ts.
 */
import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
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
  characterStats,
  characters,
  combatEncounters,
  combatParticipantStatus,
  combatParticipantConditions,
  conditionsLibrary,
  combatParticipants,
  gameSessions,
  narrativeFacts,
  tacticalMaps,
} from '../../../../db/schema/index';
import { playerExitDmEnvelope } from '../../../../shared/test-fixtures/player-exit-intent';

import type { MonsterAttackProfile } from '../combat/monster-attack-profile.js';

const { consumeDmTacticalFacts } = await importWithRealDb(
  () => import('../combat/tactical-action-service.js'),
);
const { saveTacticalMap, loadActiveTacticalMap } = await importWithRealDb(
  () => import('../combat/tactical-map-store.js'),
);
const { concludeEncounter } = await importWithRealDb(() => import('../combat/combat-ending.js'));
const { executeCombatIntent } = await importWithRealDb(
  () => import('../combat/combat-intent-service.js'),
);
const { CombatEncounterService } = await importWithRealDb(
  () => import('../combat/combat-encounter-service.js'),
);
const { buildTurnOrderBlock } = await importWithRealDb(
  () => import('../combat/turn-order-block.js'),
);
const { enforceCombatTransitionContract } = await importWithRealDb(
  () => import('../combat-transition-enforcement.js'),
);

if (!hasRealDb) {
  console.warn('[player-exit] SKIPPED: set TEST_DATABASE_URL to a scratch Postgres to run these.');
}

const HERO_MAX_HP = 7;

describeWithDb('a player can leave a fight the end guard is holding open (#2580)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const userId = testId('player-exit-user');

  let campaignId: string;
  let characterId: string;
  let sessionId: string;
  let encounterId: string;
  let heroId: string;
  let swarmId: string;
  /** Distance in cells between the two tokens: one cell is five feet. */
  let gap: number;
  const createdSessionIds: string[] = [];

  const heroRow = async () => {
    const [row] = await db
      .select()
      .from(combatParticipants)
      .where(eq(combatParticipants.id, heroId));
    return row;
  };

  const heroHp = async (): Promise<number | null> => {
    const [row] = await db
      .select({ currentHp: combatParticipantStatus.currentHp })
      .from(combatParticipantStatus)
      .where(eq(combatParticipantStatus.participantId, heroId));
    return row?.currentHp ?? null;
  };

  const encounterRow = async () => {
    const [row] = await db
      .select({ status: combatEncounters.status, endedReason: combatEncounters.endedReason })
      .from(combatEncounters)
      .where(eq(combatEncounters.id, encounterId));
    return row;
  };

  beforeEach(async () => {
    if (!hasRealDb) return;
    if (!campaignId) {
      [{ id: campaignId }] = await db
        .insert(campaigns)
        .values({ userId, name: testId('exit-camp') })
        .returning({ id: campaigns.id });
      [{ id: characterId }] = await db
        .insert(characters)
        .values({ userId, campaignId, name: 'The Scholar', level: 3, class: 'Wizard' })
        .returning({ id: characters.id });
      await db.insert(characterStats).values({
        characterId,
        strength: 8,
        armorClass: 11,
        maxHitPoints: HERO_MAX_HP,
        currentHitPoints: HERO_MAX_HP,
        speed: 30,
      });
    }

    // A fresh SESSION per test: #1954 allows one ACTIVE encounter per session, and each test
    // here ends its encounter differently, so a shared session would collide with the row the
    // previous test left behind.
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    createdSessionIds.push(sessionId);

    [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 2, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });

    // The D5 fixture, in shape: the Scholar holds the turn at 5/7 and a Light-Eater Swarm is
    // alive at 4/4. Nothing here has been fought — that is the point.
    const inserted = await db
      .insert(combatParticipants)
      .values([
        {
          encounterId,
          characterId,
          name: 'The Scholar',
          participantType: 'player',
          turnOrder: 0,
          initiative: 19,
          armorClass: 11,
          maxHp: HERO_MAX_HP,
          speed: 30,
        },
        {
          encounterId,
          name: 'Light-Eater Swarm 1',
          participantType: 'monster',
          turnOrder: 1,
          initiative: 7,
          armorClass: 12,
          maxHp: 4,
          speed: 30,
        },
      ])
      .returning({ id: combatParticipants.id, turnOrder: combatParticipants.turnOrder });
    heroId = inserted.find((row) => row.turnOrder === 0)!.id;
    swarmId = inserted.find((row) => row.turnOrder === 1)!.id;
    await db.insert(combatParticipantStatus).values([
      { participantId: heroId, currentHp: 5, maxHp: HERO_MAX_HP, isConscious: true },
      { participantId: swarmId, currentHp: 4, maxHp: 4, isConscious: true },
    ]);

    // Adjacent, one cell apart: five feet, inside the reach of the unarmed strike this Swarm
    // fights with. The opportunity-attack case is the one that has to hold, and a fixture at
    // ten feet would have passed by never drawing one.
    gap = 1;
    await saveTacticalMap({
      id: crypto.randomUUID(),
      sessionId,
      width: 12,
      height: 10,
      cells: Array.from({ length: 10 }, () =>
        Array.from({ length: 12 }, () => ({
          terrain: 'floor' as const,
          blocksMovement: false,
          blocksSight: false,
          cover: 0 as const,
          elevation: 0,
        })),
      ),
      entities: [
        {
          id: heroId,
          slug: 'the-scholar',
          x: 4,
          y: 4,
          size: 'medium',
          type: 'pc',
          speedFeet: 30,
          movementRemaining: 30,
        },
        {
          id: swarmId,
          slug: 'light-eater-swarm-1',
          x: 4 + gap,
          y: 4,
          size: 'medium',
          type: 'monster',
          speedFeet: 30,
          movementRemaining: 30,
        },
      ],
      round: 2,
      sceneDescription: 'D5 gallery',
    });
    await consumeDmTacticalFacts(sessionId);
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    const rows = await db
      .select({ id: combatParticipants.id })
      .from(combatParticipants)
      .innerJoin(combatEncounters, eq(combatParticipants.encounterId, combatEncounters.id))
      .where(inArray(combatEncounters.sessionId, createdSessionIds));
    await db.delete(combatParticipantStatus).where(
      inArray(
        combatParticipantStatus.participantId,
        rows.map((row) => row.id),
      ),
    );
    await db.delete(narrativeFacts).where(inArray(narrativeFacts.sessionId, createdSessionIds));
    await db.delete(tacticalMaps).where(inArray(tacticalMaps.sessionId, createdSessionIds));
    for (const row of await db
      .select({ id: combatEncounters.id })
      .from(combatEncounters)
      .where(inArray(combatEncounters.sessionId, createdSessionIds))) {
      await db.delete(combatParticipants).where(eq(combatParticipants.encounterId, row.id));
    }
    await db.delete(combatEncounters).where(inArray(combatEncounters.sessionId, createdSessionIds));
    await db.delete(gameSessions).where(inArray(gameSessions.id, createdSessionIds));
    await db.delete(characterStats).where(eq(characterStats.characterId, characterId));
    await db.delete(characters).where(eq(characters.id, characterId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  const flee = (type: 'flee' | 'yield' = 'flee') =>
    executeCombatIntent(
      encounterId,
      { type, actorId: heroId, expectedVersion: 1 },
      userId,
      'player',
      Date.now(),
      'action_bar',
    );

  /**
   * #749: an exit the DM declared for the player. The client sends source 'dm' (the DM's batch),
   * the origin of the turn's player input, and the player's own words as `playerInput`.
   */
  const declaredExit = (type: 'flee' | 'yield' | 'disengage', playerInput: string) =>
    executeCombatIntent(
      encounterId,
      { type, actorId: heroId, expectedVersion: 1 },
      userId,
      'dm',
      Date.now(),
      'typed',
      playerInput,
    );

  const currentParticipantId = async (): Promise<string | null> =>
    (await CombatEncounterService.getCombatState(encounterId, userId)).currentParticipant?.id ??
    null;

  /** Move the Swarm to `cells` away, so a case can choose whether it can reach the hero. */
  const setGap = async (cells: number): Promise<void> => {
    const map = await loadActiveTacticalMap(sessionId);
    if (!map) throw new Error('fixture board missing');
    const swarm = map.entities.find((entity) => entity.id === swarmId)!;
    const hero = map.entities.find((entity) => entity.id === heroId)!;
    swarm.x = hero.x + cells;
    await saveTacticalMap(map);
  };

  /**
   * Widen the board with floor cells so a wide gap stays on-board with clear line of
   * sight: coordinates past the board's edge are persisted unchecked and kill line of
   * sight, which would suppress the opportunity attack for the wrong reason (#1199).
   */
  const widenBoard = async (width: number): Promise<void> => {
    const map = await loadActiveTacticalMap(sessionId);
    if (!map) throw new Error('fixture board missing');
    const floorCell = () => ({
      terrain: 'floor' as const,
      blocksMovement: false,
      blocksSight: false,
      cover: 0 as const,
      elevation: 0,
    });
    for (const row of map.cells) {
      while (row.length < width) row.push(floorCell());
    }
    map.width = width;
    await saveTacticalMap(map);
  };

  /** The Swarm's attack as `MonsterAttackProfile` stores it on the participant row. */
  const setSwarmAttack = async (attack: MonsterAttackProfile['attacks'][number]): Promise<void> => {
    const profile: MonsterAttackProfile = { source: 'authored', attacks: [attack] };
    await db
      .update(combatParticipants)
      .set({ monsterAttack: profile })
      .where(eq(combatParticipants.id, swarmId));
  };

  const swarmRow = async () => {
    const [row] = await db
      .select({
        actionUsed: combatParticipants.actionUsed,
        reactionUsed: combatParticipants.reactionUsed,
      })
      .from(combatParticipants)
      .where(eq(combatParticipants.id, swarmId));
    return row;
  };

  const encounterVersion = async (): Promise<number> => {
    const [row] = await db
      .select({ version: combatEncounters.version })
      .from(combatEncounters)
      .where(eq(combatEncounters.id, encounterId));
    return row.version;
  };

  const partyLedgerState = async (): Promise<unknown> => {
    const rows = await db
      .select({ value: narrativeFacts.value, invalidatedAt: narrativeFacts.invalidatedAt })
      .from(narrativeFacts)
      .where(eq(narrativeFacts.sessionId, sessionId));
    return rows.find((row) => row.invalidatedAt === null)?.value;
  };

  const randomSpy = (value: number) => spyOn(Math, 'random').mockReturnValue(value);
  afterEach(() => {
    (Math.random as unknown as { mockRestore?: () => void }).mockRestore?.();
  });

  test('fleeing mid-combat records the exit and leaves HP untouched', async () => {
    // Out of reach, so this case measures the exit alone and nothing else. With a hostile
    // adjacent the hero can legitimately lose hit points to the opportunity attack, and a test
    // asserting "untouched" there would be asserting that the dice went their way.
    await setGap(3);
    await flee();

    // The exit is the engine's own: the participant row leaves the turn order and nothing else
    // about it moves. A fled player must never read back as a dead one.
    expect(await heroRow()).toMatchObject({ isActive: false, maxHp: HERO_MAX_HP });
    expect(await heroHp()).toBe(5);
    expect(await consumeDmTacticalFacts(sessionId)).toEqual([
      'The Scholar flees the fight.',
      expect.stringContaining('abandoned mid-fight'),
    ]);
    // #1169: the recorded flee now concludes the encounter as abandoned.
    expect(await encounterRow()).toMatchObject({ status: 'completed', endedReason: 'abandoned' });
  });

  test('fleeing out of every hostile’s reach provokes no attack at all', async () => {
    // The other half of the reach rule: the opportunity attack is provoked BY proximity, so a
    // flee into empty space must cost nothing and say nothing about an attack.
    await setGap(4);
    await flee();

    expect(await consumeDmTacticalFacts(sessionId)).toEqual([
      'The Scholar flees the fight.',
      expect.stringContaining('abandoned mid-fight'),
    ]);
    expect(await heroHp()).toBe(5);
  });

  test("the DM's next end is not 409-refused, and the encounter concludes", async () => {
    await flee();

    // The exact call the end route makes on `combat_transition: 'end'` (#2563). It returned false
    // before this change — the 409 the player was stuck behind.
    const concluded = await concludeEncounter(encounterId, sessionId, userId, 'dm_ended_scene', {
      exits: [{ participant_id: 'light-eater-swarm-1', exit: 'fled' }],
    });

    expect(concluded).toBe(true);
    expect(await encounterRow()).toMatchObject({ status: 'completed' });
    // The reason is the exit, not the DM declaring a scene over while a creature stood: a row
    // that said otherwise is exactly what #2524 was about.
    expect((await encounterRow()).endedReason).toBe('abandoned');
    // The DM's sentence is the abandonment one, not the DM-declared-scene one: it must not open
    // with "the last hostile has fallen" over a creature standing at 4/4.
    const facts = await consumeDmTacticalFacts(sessionId);
    expect(facts.at(-1)).toContain('abandoned mid-fight');
    // The Swarm was never killed, and the fact the DM reads says so.
    const [swarmStatus] = await db
      .select({ currentHp: combatParticipantStatus.currentHp })
      .from(combatParticipantStatus)
      .where(eq(combatParticipantStatus.participantId, swarmId));
    expect(swarmStatus.currentHp).toBe(4);
  });

  test('fleeing inside a hostile\u2019s reach resolves exactly one opportunity attack first', async () => {
    await flee();

    const facts = await consumeDmTacticalFacts(sessionId);
    const attacks = facts.filter((fact) => fact.includes('attacked The Scholar'));
    // Exactly one, never a round's worth, and it lands before the exit line — the ordering is
    // the rule's: the blow is struck while the player is still in reach.
    expect(attacks).toHaveLength(1);
    expect(facts.at(-2)).toBe('The Scholar flees the fight.');
    expect(facts.at(-1)).toContain('abandoned mid-fight');
    expect(facts.indexOf(attacks[0])).toBeLessThan(facts.length - 2);
    // The line must be a real resolution, not a sentence written because an attack was expected:
    // `describeResolvedAttack` says MISSED or reports the roll that hit, and either way it is a
    // die the engine threw. A refused reaction must leave no line at all, and this is the only
    // thing in the suite that would notice if one did.
    expect(attacks[0]).toMatch(/attacked The Scholar with Unarmed Strike/);
    expect(attacks[0]).toMatch(/MISS|for \d+ damage/);
    // The attack is the only thing in this flow that may cost the player hit points, and it
    // costs no more than the single blow it reports: a miss leaves them where they stood.
    const struck = /for (\d+) damage/.exec(attacks[0]);
    expect(await heroHp()).toBe(struck ? 5 - Number(struck[1]) : 5);
    // And the exit still stands, whatever the dice did.
    expect(await heroRow()).toMatchObject({ isActive: false });
    // The attacker spent its REACTION, not a second Action: a monster that still had its Action
    // for the round is the rule, and spending it here would rob the creature of its own turn.
    const [swarm] = await db
      .select({
        actionUsed: combatParticipants.actionUsed,
        reactionUsed: combatParticipants.reactionUsed,
      })
      .from(combatParticipants)
      .where(eq(combatParticipants.id, swarmId));
    expect(swarm).toMatchObject({ actionUsed: false, reactionUsed: true });
  });

  const addAdjacentHostile = async (): Promise<string> => {
    const [hostile] = await db
      .insert(combatParticipants)
      .values({
        encounterId,
        name: 'Light-Eater Swarm 2',
        participantType: 'monster',
        turnOrder: 2,
        initiative: 6,
        armorClass: 12,
        maxHp: 4,
        speed: 30,
      })
      .returning({ id: combatParticipants.id });
    await db.insert(combatParticipantStatus).values({
      participantId: hostile.id,
      currentHp: 4,
      maxHp: 4,
      isConscious: true,
    });
    const map = await loadActiveTacticalMap(sessionId);
    if (!map) throw new Error('fixture board missing');
    map.entities.push({
      id: hostile.id,
      slug: 'light-eater-swarm-2',
      x: 3,
      y: 4,
      size: 'medium',
      type: 'monster',
      speedFeet: 30,
      movementRemaining: 30,
    });
    await saveTacticalMap(map);
    return hostile.id;
  };

  test('each adjacent hostile gets its own opportunity reaction before a flee', async () => {
    const other = await addAdjacentHostile();
    randomSpy(0.01);
    await flee();
    const facts = await consumeDmTacticalFacts(sessionId);
    const attacks = facts.filter((fact) => fact.includes('attacked The Scholar'));
    expect(attacks).toHaveLength(2);
    expect(attacks.some((fact) => fact.includes('Light-Eater Swarm 1'))).toBe(true);
    expect(attacks.some((fact) => fact.includes('Light-Eater Swarm 2'))).toBe(true);
    expect(facts.indexOf(attacks[0])).toBeLessThan(facts.indexOf('The Scholar flees the fight.'));
    expect(facts.indexOf(attacks[1])).toBeLessThan(facts.indexOf('The Scholar flees the fight.'));
    const reactions = await db
      .select({ id: combatParticipants.id, used: combatParticipants.reactionUsed })
      .from(combatParticipants)
      .where(inArray(combatParticipants.id, [swarmId, other]));
    expect(reactions).toHaveLength(2);
    expect(reactions.every((row) => row.used)).toBe(true);
  });

  test('a first opportunity attack that drops the hero prevents the second and records no exit', async () => {
    const other = await addAdjacentHostile();
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: 1 })
      .where(eq(combatParticipantStatus.participantId, heroId));
    randomSpy(0.99);
    await flee();
    expect(await heroHp()).toBe(0);
    expect(await heroRow()).toMatchObject({ isActive: true });
    const facts = await consumeDmTacticalFacts(sessionId);
    const attacks = facts.filter((fact) => fact.includes('attacked The Scholar'));
    expect(attacks).toHaveLength(1);
    expect(facts.some((fact) => fact.includes('flees the fight'))).toBe(false);
    expect(await partyLedgerState()).toBeUndefined();
    expect(await encounterRow()).toMatchObject({ status: 'active', endedReason: null });
    const reactions = await db
      .select({ id: combatParticipants.id, used: combatParticipants.reactionUsed })
      .from(combatParticipants)
      .where(inArray(combatParticipants.id, [swarmId, other]));
    expect(reactions).toHaveLength(2);
    expect(reactions.filter((row) => row.used)).toHaveLength(1);
    const unusedId = reactions.find((row) => !row.used)!.id;
    const unusedName = unusedId === swarmId ? 'Light-Eater Swarm 1' : 'Light-Eater Swarm 2';
    expect(attacks[0]).not.toContain(unusedName);
  });

  test('a hostile with a spent reaction does not prevent another hostile attacking', async () => {
    const other = await addAdjacentHostile();
    await db
      .update(combatParticipants)
      .set({ reactionUsed: true })
      .where(eq(combatParticipants.id, swarmId));
    randomSpy(0.01);
    await flee();
    const attacks = (await consumeDmTacticalFacts(sessionId)).filter((fact) =>
      fact.includes('attacked The Scholar'),
    );
    expect(attacks).toHaveLength(1);
    expect(attacks[0]).toContain('Light-Eater Swarm 2');
    const [row] = await db
      .select({ used: combatParticipants.reactionUsed })
      .from(combatParticipants)
      .where(eq(combatParticipants.id, other));
    expect(row.used).toBe(true);
  });

  for (const condition of ['Incapacitated', 'Blinded', 'Paralyzed']) {
    test(`a ${condition.toLowerCase()} hostile cannot make an opportunity attack`, async () => {
      const other = await addAdjacentHostile();
      await db
        .insert(conditionsLibrary)
        .values({ name: condition, description: condition, mechanicalEffects: condition })
        .onConflictDoNothing();
      const [library] = await db
        .select({ id: conditionsLibrary.id })
        .from(conditionsLibrary)
        .where(eq(conditionsLibrary.name, condition));
      await db.insert(combatParticipantConditions).values({
        participantId: swarmId,
        conditionId: library.id,
        durationType: 'permanent',
        appliedAtRound: 2,
      });
      randomSpy(0.01);
      await flee();
      const attacks = (await consumeDmTacticalFacts(sessionId)).filter((fact) =>
        fact.includes('attacked The Scholar'),
      );
      expect(attacks).toHaveLength(1);
      expect(attacks[0]).toContain('Light-Eater Swarm 2');
      expect(await swarmRow()).toMatchObject({ reactionUsed: false });
      const [row] = await db
        .select({ used: combatParticipants.reactionUsed })
        .from(combatParticipants)
        .where(eq(combatParticipants.id, other));
      expect(row.used).toBe(true);
    });
  }

  test('Disengage suppresses both adjacent hostiles on a flee', async () => {
    const other = await addAdjacentHostile();
    await db
      .update(combatParticipants)
      .set({ isDisengaged: true })
      .where(eq(combatParticipants.id, heroId));
    await flee();
    const attacks = (await consumeDmTacticalFacts(sessionId)).filter((fact) =>
      fact.includes('attacked The Scholar'),
    );
    expect(attacks).toHaveLength(0);
    const reactions = await db
      .select({ used: combatParticipants.reactionUsed })
      .from(combatParticipants)
      .where(inArray(combatParticipants.id, [swarmId, other]));
    expect(reactions).toHaveLength(2);
    expect(reactions.every((row) => !row.used)).toBe(true);
  });

  const boardMove = (x: number, y: number) =>
    executeCombatIntent(
      encounterId,
      { type: 'move', actorId: heroId, x, y },
      userId,
      'player',
      Date.now(),
      'action_bar',
    );

  test('a hostile mover leaving the hero reach does not spend the hero reaction', async () => {
    await db
      .update(combatEncounters)
      .set({ currentTurnOrder: 1 })
      .where(eq(combatEncounters.id, encounterId));
    randomSpy(0.01);
    await executeCombatIntent(
      encounterId,
      { type: 'move', actorId: swarmId, x: 7, y: 4 },
      userId,
      'dm',
      Date.now(),
      'action_bar',
    );
    const map = await loadActiveTacticalMap(sessionId);
    expect(map?.entities.find((entity) => entity.id === swarmId)).toMatchObject({ x: 7, y: 4 });
    const [hero] = await db
      .select({ reactionUsed: combatParticipants.reactionUsed })
      .from(combatParticipants)
      .where(eq(combatParticipants.id, heroId));
    expect(hero.reactionUsed).toBe(false);
    const facts = await consumeDmTacticalFacts(sessionId);
    expect(facts.filter((fact) => fact.includes('attacked'))).toHaveLength(0);
  });

  test('a board step that stays within the same hostile reach provokes no reaction', async () => {
    await boardMove(4, 3);
    const map = await loadActiveTacticalMap(sessionId);
    expect(map?.entities.find((entity) => entity.id === heroId)).toMatchObject({ x: 4, y: 3 });
    expect(await swarmRow()).toMatchObject({ reactionUsed: false });
    const facts = await consumeDmTacticalFacts(sessionId);
    expect(facts.filter((fact) => fact.includes('attacked The Scholar'))).toHaveLength(0);
  });

  test('moving out of the reach of two hostiles provokes both reactions', async () => {
    const other = await addAdjacentHostile();
    randomSpy(0.01);
    await boardMove(4, 1);
    const attacks = (await consumeDmTacticalFacts(sessionId)).filter((fact) =>
      fact.includes('attacked The Scholar'),
    );
    expect(attacks).toHaveLength(2);
    expect(attacks.some((fact) => fact.includes('Light-Eater Swarm 1'))).toBe(true);
    expect(attacks.some((fact) => fact.includes('Light-Eater Swarm 2'))).toBe(true);
    const reactions = await db
      .select({ used: combatParticipants.reactionUsed })
      .from(combatParticipants)
      .where(inArray(combatParticipants.id, [swarmId, other]));
    expect(reactions).toHaveLength(2);
    expect(reactions.every((row) => row.used)).toBe(true);
    const map = await loadActiveTacticalMap(sessionId);
    expect(map?.entities.find((entity) => entity.id === heroId)).toMatchObject({ x: 4, y: 1 });
  });

  test('a spent reaction does not prevent another hostile reacting to board movement', async () => {
    const other = await addAdjacentHostile();
    await db
      .update(combatParticipants)
      .set({ reactionUsed: true })
      .where(eq(combatParticipants.id, swarmId));
    randomSpy(0.01);
    await boardMove(4, 1);
    const attacks = (await consumeDmTacticalFacts(sessionId)).filter((fact) =>
      fact.includes('attacked The Scholar'),
    );
    expect(attacks).toHaveLength(1);
    expect(attacks[0]).toContain('Light-Eater Swarm 2');
    const [row] = await db
      .select({ used: combatParticipants.reactionUsed })
      .from(combatParticipants)
      .where(eq(combatParticipants.id, other));
    expect(row.used).toBe(true);
  });

  test('Disengage prevents opportunity attacks during board movement', async () => {
    const other = await addAdjacentHostile();
    await db
      .update(combatParticipants)
      .set({ isDisengaged: true })
      .where(eq(combatParticipants.id, heroId));
    await boardMove(4, 1);
    const attacks = (await consumeDmTacticalFacts(sessionId)).filter((fact) =>
      fact.includes('attacked The Scholar'),
    );
    expect(attacks).toHaveLength(0);
    const reactions = await db
      .select({ used: combatParticipants.reactionUsed })
      .from(combatParticipants)
      .where(inArray(combatParticipants.id, [swarmId, other]));
    expect(reactions).toHaveLength(2);
    expect(reactions.every((row) => !row.used)).toBe(true);
  });

  test('forced board movement provokes no opportunity attack', async () => {
    const other = await addAdjacentHostile();
    const { applyTacticalMapAction } = await import('../combat/tactical-action-service.js');
    const moved = await applyTacticalMapAction(sessionId, {
      action: 'forced_move',
      target: heroId,
      mode: 'shove',
      origin: { x: 4, y: 5 },
      distance: 10,
      destination: null,
    });
    expect(moved.applied).toBe(true);
    const map = await loadActiveTacticalMap(sessionId);
    expect(map?.entities.find((entity) => entity.id === heroId)).toMatchObject({ x: 4, y: 2 });
    const attacks = (await consumeDmTacticalFacts(sessionId)).filter((fact) =>
      fact.includes('attacked The Scholar'),
    );
    expect(attacks).toHaveLength(0);
    const reactions = await db
      .select({ used: combatParticipants.reactionUsed })
      .from(combatParticipants)
      .where(inArray(combatParticipants.id, [swarmId, other]));
    expect(reactions).toHaveLength(2);
    expect(reactions.every((row) => !row.used)).toBe(true);
  });

  test('a knockout stops movement on the last square inside the first hostile reach', async () => {
    const other = await addAdjacentHostile();
    const map = await loadActiveTacticalMap(sessionId);
    if (!map) throw new Error('fixture board missing');
    const { findPath, getDistance } = await import('../../tactical/engine.js');
    const planned = findPath(map, heroId, 4, 1);
    if (!planned) throw new Error('fixture path missing');
    const hero = map.entities.find((entity) => entity.id === heroId)!;
    const enemies = map.entities.filter((entity) => [swarmId, other].includes(entity.id));
    const crossing = planned.path.findIndex(
      (point, index) =>
        index > 0 &&
        enemies.some(
          (enemy) =>
            getDistance({ ...hero, ...planned.path[index - 1]! }, enemy) <= 5 &&
            getDistance({ ...hero, ...point }, enemy) > 5,
        ),
    );
    expect(crossing).toBeGreaterThan(0);
    const stoppedAt = planned.path[crossing - 1]!;
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: 1 })
      .where(eq(combatParticipantStatus.participantId, heroId));
    randomSpy(0.99);
    await boardMove(4, 1);
    expect(await heroHp()).toBe(0);
    expect(await heroRow()).toMatchObject({ isActive: true });
    const after = await loadActiveTacticalMap(sessionId);
    expect(after?.entities.find((entity) => entity.id === heroId)).toMatchObject(stoppedAt);
    expect(stoppedAt).not.toEqual({ x: 4, y: 1 });
    const attacks = (await consumeDmTacticalFacts(sessionId)).filter((fact) =>
      fact.includes('attacked The Scholar'),
    );
    expect(attacks).toHaveLength(1);
    const reactions = await db
      .select({ used: combatParticipants.reactionUsed })
      .from(combatParticipants)
      .where(inArray(combatParticipants.id, [swarmId, other]));
    expect(reactions.filter((row) => row.used)).toHaveLength(1);
  });

  test('yielding records the surrender and provokes no attack', async () => {
    await flee('yield');

    expect(await heroRow()).toMatchObject({ isActive: false });
    expect(await heroHp()).toBe(5);
    // #262: the yield ends the fight with the surrender reason, so the surrender line is
    // followed by the engine end line — never a bare "Combat has ended." with no reason.
    expect(await consumeDmTacticalFacts(sessionId)).toEqual([
      'The Scholar yields.',
      expect.stringContaining('THE FIGHT IS OVER: the party has surrendered.'),
    ]);
    expect(await encounterRow()).toMatchObject({
      status: 'completed',
      endedReason: 'player_surrendered',
    });
  });

  test('#262: yielding ends the combat and the result tells the client', async () => {
    const result = (await flee('yield')) as {
      exit?: unknown;
      combatEnded?: boolean;
      endedReason?: string;
    };

    // The exit is recorded with the surrender slug ...
    expect(result.exit).toBe('surrendered');
    // ... and the fight is over on the player's terms: the row carries the reason, and the
    // client is told the action crossed combat's end — no stall, no phantom turn, no DM
    // end needed (NT-036/NT-113).
    expect(await encounterRow()).toMatchObject({
      status: 'completed',
      endedReason: 'player_surrendered',
    });
    expect(result.combatEnded).toBe(true);
    expect(result.endedReason).toBe('player_surrendered');
    // The ledger keeps the surrender slug, not a generic flight.
    expect(await partyLedgerState()).toMatchObject({ state: 'surrendered', encounterId });
    // The engine end line names the surrender — never a bare "Combat has ended." (CB-032).
    const facts = await consumeDmTacticalFacts(sessionId);
    expect(facts).toContain('The Scholar yields.');
    expect(
      facts.some(
        (fact) => fact.includes('THE FIGHT IS OVER') && fact.toLowerCase().includes('surrender'),
      ),
    ).toBe(true);
  });

  test('#262: attacks against a dodging hero are rolled at disadvantage', async () => {
    const { CombatAttackService } = await importWithRealDb(
      () => import('../combat/combat-attack-service.js'),
    );

    // The Dodge chip, exactly as the client sends it: the condition lands, the Action is spent.
    await executeCombatIntent(
      encounterId,
      { type: 'dodge', actorId: heroId, expectedVersion: 1 },
      userId,
      'player',
      Date.now(),
      'action_bar',
    );
    expect(await heroRow()).toMatchObject({ isDodging: true });

    // End the hero's turn so the Swarm holds it: the dodge must survive the turn boundary —
    // it lasts until the start of the hero's next turn, not until the action resolves.
    await executeCombatIntent(
      encounterId,
      { type: 'end_turn', actorId: heroId },
      userId,
      'player',
      Date.now(),
      'action_bar',
    );

    // The Swarm's attack against the dodging Scholar, proposed exactly as the engine would
    // resolve it: the disadvantage comes from the dodge, not from a supplied flag (CB-038/044).
    const attackService = new CombatAttackService();
    const proposal = await attackService.proposeAttack(
      encounterId,
      { attackerId: swarmId, targetId: heroId, attackType: 'melee', expectedVersion: 2 },
      userId,
    );
    expect(proposal.legal).toBe(true);
    expect(proposal.disadvantage).toBe(true);
  });

  test('the exit fact reaches the DM prompt the way a combat_exits fact does', async () => {
    await flee();

    // `combat_exits` reaches the DM through `recordDmTacticalFact`, which the tactical-context
    // route renders inside `<engine_resolved_outcomes>`. The player exit has to arrive the same
    // way or the DM narrates a fight the engine has already ended — which is the failure this
    // whole change exists to stop (#2524).
    const facts = await consumeDmTacticalFacts(sessionId);
    expect(facts.at(-2)).toBe('The Scholar flees the fight.');
    expect(facts.at(-1)).toContain('abandoned mid-fight');
    // It is one engine line the DM can read as narration, not a chat message the player typed:
    // the exit is the engine's decision and must never read back as the player's prose.
    expect(facts.some((fact) => fact.startsWith('⚙️ Engine:'))).toBe(false);
  });

  test('Disengage then moving off the board records the exit with no chip', async () => {
    // The Disengage chip first, exactly as the client sends it.
    await executeCombatIntent(
      encounterId,
      { type: 'disengage', actorId: heroId, expectedVersion: 1 },
      userId,
      'player',
      Date.now(),
      'action_bar',
    );
    await consumeDmTacticalFacts(sessionId);
    // Then the move off the board. x=0 is the map's outer ring, which is the engine's own
    // definition of having left (see `hasLeftTheBoard`).
    await executeCombatIntent(
      encounterId,
      { type: 'move', actorId: heroId, x: 0, y: 4 },
      userId,
      'player',
      Date.now(),
      'action_bar',
    );

    expect(await heroRow()).toMatchObject({ isActive: false });
    const facts = await consumeDmTacticalFacts(sessionId);
    expect(facts).toContain('The Scholar flees the fight.');
  });

  test('#262: a player dodge intent applies the Dodge condition and spends the turn action', async () => {
    // The Dodge chip / a typed "I dodge", exactly as the client sends it.
    await executeCombatIntent(
      encounterId,
      { type: 'dodge', actorId: heroId, expectedVersion: 1 },
      userId,
      'player',
      Date.now(),
      'action_bar',
    );

    // The engine applied Dodge (attacks against the Scholar now have disadvantage)
    // and the turn's Action is spent: a second dodge is refused, the turn is over.
    expect(await heroRow()).toMatchObject({ isDodging: true, actionUsed: true });
    await expect(
      executeCombatIntent(
        encounterId,
        { type: 'dodge', actorId: heroId, expectedVersion: 2 },
        userId,
        'player',
        Date.now(),
        'action_bar',
      ),
    ).rejects.toThrow('Action already used this turn');
  });

  test('an opportunity attack that downs the player records NO exit', async () => {
    // Hero at 1 HP, Math.random pinned high so the Swarm's d20 is a natural 20: the reaction hits.
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: 1 })
      .where(eq(combatParticipantStatus.participantId, heroId));
    randomSpy(0.99);

    await flee();

    // Dying, not gone: still in the turn order for the death-save flow, at 0 HP, unconscious.
    expect(await heroRow()).toMatchObject({ isActive: true });
    expect(await heroHp()).toBe(0);
    const [status] = await db
      .select({ isConscious: combatParticipantStatus.isConscious })
      .from(combatParticipantStatus)
      .where(eq(combatParticipantStatus.participantId, heroId));
    expect(status.isConscious).toBe(false);
    const facts = await consumeDmTacticalFacts(sessionId);
    expect(facts.some((fact) => fact.includes('UNCONSCIOUS'))).toBe(true);
    expect(facts.some((fact) => fact.includes('flees the fight'))).toBe(false);
    expect(await partyLedgerState()).toBeUndefined();
    // The guard still holds the fight open: a downed player has not left it.
    expect(await concludeEncounter(encounterId, sessionId, userId, 'dm_ended_scene')).toBe(false);
    expect(await encounterRow()).toMatchObject({ status: 'active', endedReason: null });
  });

  test('Flee does not spend the Action: it works with the Action already spent', async () => {
    await db
      .update(combatParticipants)
      .set({ actionUsed: true })
      .where(eq(combatParticipants.id, heroId));
    await setGap(3);

    await flee();

    expect(await heroRow()).toMatchObject({ isActive: false, actionUsed: true });
    expect(await consumeDmTacticalFacts(sessionId)).toEqual([
      'The Scholar flees the fight.',
      expect.stringContaining('abandoned mid-fight'),
    ]);
  });

  test('a stale expectedVersion is refused: no exit, no attack', async () => {
    await expect(
      executeCombatIntent(
        encounterId,
        { type: 'flee', actorId: heroId, expectedVersion: 0 },
        userId,
        'player',
        Date.now(),
        'action_bar',
      ),
    ).rejects.toThrow();

    expect(await heroRow()).toMatchObject({ isActive: true });
    expect(await heroHp()).toBe(5);
    expect(await consumeDmTacticalFacts(sessionId)).toEqual([]);
    expect(await swarmRow()).toMatchObject({ reactionUsed: false });
  });

  test('Disengage, then Flee with a hostile adjacent: the exit is recorded and no attack is made', async () => {
    await executeCombatIntent(
      encounterId,
      { type: 'disengage', actorId: heroId, expectedVersion: 1 },
      userId,
      'player',
      Date.now(),
      'action_bar',
    );
    await consumeDmTacticalFacts(sessionId);

    await executeCombatIntent(
      encounterId,
      { type: 'flee', actorId: heroId, expectedVersion: await encounterVersion() },
      userId,
      'player',
      Date.now(),
      'action_bar',
    );

    expect(await heroRow()).toMatchObject({ isActive: false });
    expect(await consumeDmTacticalFacts(sessionId)).toEqual([
      'The Scholar flees the fight.',
      expect.stringContaining('abandoned mid-fight'),
    ]);
    expect(await heroHp()).toBe(5);
    expect(await swarmRow()).toMatchObject({ actionUsed: false, reactionUsed: false });
  });

  test('a hostile archer has no opportunity attack at 30 ft', async () => {
    await setSwarmAttack({
      name: 'Shortbow',
      attackBonus: 4,
      damageDice: '1d6',
      damageBonus: 2,
      damageType: 'piercing',
      normalRange: 80,
      longRange: 320,
      ranged: true,
    });
    randomSpy(0.99);

    await setGap(6);
    await flee();

    expect(await consumeDmTacticalFacts(sessionId)).toEqual([
      'The Scholar flees the fight.',
      expect.stringContaining('abandoned mid-fight'),
    ]);
    expect(await heroHp()).toBe(5);
    expect(await swarmRow()).toMatchObject({ reactionUsed: false });
  });

  test('an adjacent hostile archer makes an unarmed opportunity attack', async () => {
    await setSwarmAttack({
      name: 'Shortbow',
      attackBonus: 4,
      damageDice: '1d6',
      damageBonus: 2,
      damageType: 'piercing',
      normalRange: 80,
      longRange: 320,
      ranged: true,
    });
    randomSpy(0.99);

    await flee();

    expect(await consumeDmTacticalFacts(sessionId)).toEqual([
      expect.stringContaining('with Unarmed Strike: CRITICAL HIT for 1 damage'),
      'The Scholar flees the fight.',
      expect.stringContaining('abandoned mid-fight'),
    ]);
    expect(await heroHp()).toBe(4);
    expect(await swarmRow()).toMatchObject({ actionUsed: false, reactionUsed: true });
  });

  test('a flee concludes the encounter as abandoned (never party_defeated); a following end_turn changes nothing', async () => {
    await setGap(3);
    await flee();
    await consumeDmTacticalFacts(sessionId);

    expect(await encounterRow()).toMatchObject({ status: 'completed', endedReason: 'abandoned' });

    // The fight is already closed: a following end_turn resolves nothing more.
    const result = await executeCombatIntent(
      encounterId,
      { type: 'end_turn', actorId: swarmId },
      userId,
      'dm',
      Date.now(),
    );
    expect(result).toMatchObject({ encounterAlreadyConcluded: true, status: 'completed' });
    expect(await encounterRow()).toMatchObject({ status: 'completed', endedReason: 'abandoned' });
  });

  test('yielding is recorded as surrendered in the ledger, and fleeing as fled', async () => {
    await flee('yield');
    await concludeEncounter(encounterId, sessionId, userId, 'dm_ended_scene');
    expect(await partyLedgerState()).toMatchObject({ state: 'surrendered', encounterId });

    // A fresh fight for the flee half: the first one concluded and tore its board down.
    await db.delete(narrativeFacts).where(eq(narrativeFacts.sessionId, sessionId));
    const [{ id: secondEncounter }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 2, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const [hero] = await db
      .insert(combatParticipants)
      .values({
        encounterId: secondEncounter,
        characterId,
        name: 'The Scholar',
        participantType: 'player',
        turnOrder: 0,
        initiative: 19,
        armorClass: 11,
        maxHp: HERO_MAX_HP,
        speed: 30,
      })
      .returning({ id: combatParticipants.id });
    await db.insert(combatParticipants).values({
      encounterId: secondEncounter,
      name: 'Light-Eater Swarm 1',
      participantType: 'monster',
      turnOrder: 1,
      initiative: 7,
      armorClass: 12,
      maxHp: 4,
      speed: 30,
    });
    const second = await db
      .select({ id: combatParticipants.id, turnOrder: combatParticipants.turnOrder })
      .from(combatParticipants)
      .where(eq(combatParticipants.encounterId, secondEncounter));
    await db.insert(combatParticipantStatus).values([
      { participantId: hero.id, currentHp: 5, maxHp: HERO_MAX_HP, isConscious: true },
      {
        participantId: second.find((row) => row.turnOrder === 1)!.id,
        currentHp: 4,
        maxHp: 4,
        isConscious: true,
      },
    ]);
    await executeCombatIntent(
      secondEncounter,
      { type: 'flee', actorId: hero.id, expectedVersion: 1 },
      userId,
      'player',
      Date.now(),
      'action_bar',
    );
    await concludeEncounter(secondEncounter, sessionId, userId, 'dm_ended_scene');
    expect(await partyLedgerState()).toMatchObject({ state: 'fled', encounterId: secondEncounter });
  });

  test('a refused reaction leaves no attack line, and the exit still stands', async () => {
    await db
      .update(combatParticipants)
      .set({ reactionUsed: true })
      .where(eq(combatParticipants.id, swarmId));

    await flee();

    expect(await consumeDmTacticalFacts(sessionId)).toEqual([
      'The Scholar flees the fight.',
      expect.stringContaining('abandoned mid-fight'),
    ]);
    expect(await heroHp()).toBe(5);
    expect(await heroRow()).toMatchObject({ isActive: false });
  });

  test('a move to the edge WITHOUT having Disengaged records no exit', async () => {
    await executeCombatIntent(
      encounterId,
      { type: 'move', actorId: heroId, x: 0, y: 4 },
      userId,
      'player',
      Date.now(),
      'action_bar',
    );

    expect(await heroRow()).toMatchObject({ isActive: true });
    expect(await consumeDmTacticalFacts(sessionId)).not.toContain('The Scholar flees the fight.');
  });

  test('a Disengaged move that stays on the interior of the board records no exit', async () => {
    await executeCombatIntent(
      encounterId,
      { type: 'disengage', actorId: heroId, expectedVersion: 1 },
      userId,
      'player',
      Date.now(),
      'action_bar',
    );
    await consumeDmTacticalFacts(sessionId);
    await executeCombatIntent(
      encounterId,
      { type: 'move', actorId: heroId, x: 3, y: 4 },
      userId,
      'player',
      Date.now(),
      'action_bar',
    );

    expect(await heroRow()).toMatchObject({ isActive: true });
    expect(await consumeDmTacticalFacts(sessionId)).not.toContain('The Scholar flees the fight.');
  });

  test('a DM-declared flee over free-text movement is a no-op, not an exit (#749)', async () => {
    for (const words of [
      'I back away slowly, keeping my dagger hand up, edging back toward Kaelen.',
      'I step back.',
      'I edge toward Kaelen.',
    ]) {
      await consumeDmTacticalFacts(sessionId);
      const result = await declaredExit('flee', words);

      // Nothing reached the engine: the result is the marker, not an exit.
      expect(result).toEqual({ skipped: 'exit_without_player_wording' });
      expect(await heroRow()).toMatchObject({ isActive: true });
      expect(await encounterRow()).toMatchObject({ status: 'active', endedReason: null });
      // The skipped exit spent no turn, so the player still holds it.
      expect(await currentParticipantId()).toBe(heroId);
      expect(await consumeDmTacticalFacts(sessionId)).toEqual([]);
    }
  });

  test('a typed step back in round 1 leaves the fight open on the player (#749)', async () => {
    // Hark P1016-028 typed this. The generate route does not resolve the turn, so this
    // drives executeCombatIntent, the function the intent route calls, with no mock of
    // the wording gate or the combat service. Round 1 of the fight: the hero still holds it.
    const words = 'I back away slowly, keeping my dagger hand up, edging back toward Kaelen.';
    const fled = await executeCombatIntent(
      encounterId,
      { type: 'flee', actorId: heroId, expectedVersion: 1 },
      userId,
      'player',
      Date.now(),
      'typed',
      words,
    );
    // Read as Flee, the words are movement, so nothing is recorded and the turn is unspent.
    expect(fled).toEqual({ skipped: 'exit_without_player_wording' });

    // The other recorder of "fled from combat" is a move onto the outer ring. The same
    // sentence, posted as that move, stays a move.
    await executeCombatIntent(
      encounterId,
      { type: 'move', actorId: heroId, x: 0, y: 4 },
      userId,
      'player',
      Date.now(),
      'typed',
      words,
    );

    expect(await heroRow()).toMatchObject({ isActive: true });
    expect(await encounterRow()).toMatchObject({ status: 'active', endedReason: null });
    expect(await currentParticipantId()).toBe(heroId);
    expect(await consumeDmTacticalFacts(sessionId)).not.toContain('The Scholar flees the fight.');
  });

  test('a DM-declared disengage over free-text movement is a no-op (#749)', async () => {
    const result = await declaredExit('disengage', 'I step back.');

    expect(result).toEqual({ skipped: 'exit_without_player_wording' });
    expect(await heroRow()).toMatchObject({ isActive: true });
    expect(await consumeDmTacticalFacts(sessionId)).toEqual([]);
  });

  test('typed "I disengage and step back" then a move to the edge records no exit (#749)', async () => {
    // A typed turn: the words name a disengage and a step, not a departure. (The inline chip
    // sends no words and keeps #2580 option 2 — see the test above.)
    await executeCombatIntent(
      encounterId,
      { type: 'disengage', actorId: heroId, expectedVersion: 1 },
      userId,
      'player',
      Date.now(),
      'action_bar',
    );
    await consumeDmTacticalFacts(sessionId);
    await executeCombatIntent(
      encounterId,
      { type: 'move', actorId: heroId, x: 0, y: 4 },
      userId,
      'player',
      Date.now(),
      'typed',
      'I disengage and step back',
    );

    expect(await heroRow()).toMatchObject({ isActive: true });
    expect(await encounterRow()).toMatchObject({ status: 'active', endedReason: null });
    expect(await consumeDmTacticalFacts(sessionId)).not.toContain('The Scholar flees the fight.');
  });

  test('Disengage then a move to the edge with explicit leaving words records the flee (#749)', async () => {
    await executeCombatIntent(
      encounterId,
      { type: 'disengage', actorId: heroId, expectedVersion: 1 },
      userId,
      'player',
      Date.now(),
      'action_bar',
    );
    await consumeDmTacticalFacts(sessionId);
    await executeCombatIntent(
      encounterId,
      { type: 'move', actorId: heroId, x: 0, y: 4 },
      userId,
      'player',
      Date.now(),
      'action_bar',
      'I disengage and run for the door',
    );

    expect(await heroRow()).toMatchObject({ isActive: false });
    expect(await consumeDmTacticalFacts(sessionId)).toContain('The Scholar flees the fight.');
  });

  test('#2047: a move that leaves the fight says so in its result, so the client ends the turn', async () => {
    await executeCombatIntent(
      encounterId,
      { type: 'disengage', actorId: heroId, expectedVersion: 1 },
      userId,
      'player',
      Date.now(),
      'action_bar',
    );
    const leaving = (await executeCombatIntent(
      encounterId,
      { type: 'move', actorId: heroId, x: 0, y: 4 },
      userId,
      'player',
      Date.now(),
      'action_bar',
      'I disengage and run for the door',
    )) as { applied?: boolean; exit?: unknown };
    expect(leaving).toMatchObject({ applied: true, exit: 'fled' });
  });

  test('#2047: a plain move on the board reports no exit, so the turn stays with the player', async () => {
    const step = (await executeCombatIntent(
      encounterId,
      { type: 'move', actorId: heroId, x: 3, y: 4 },
      userId,
      'player',
      Date.now(),
      'action_bar',
      'I step back',
    )) as { applied?: boolean; interrupted?: boolean; exit?: unknown };
    expect(step).toMatchObject({ applied: true });
    expect(step.exit).toBeUndefined();
  });

  test('an explicit player flee is recorded (#749)', async () => {
    // Out of reach, so the case measures the exit and not a dice-dependent opportunity attack.
    await setGap(3);
    await declaredExit('flee', 'I flee!');

    expect(await heroRow()).toMatchObject({ isActive: false });
    expect(await consumeDmTacticalFacts(sessionId)).toEqual([
      'The Scholar flees the fight.',
      expect.stringContaining('abandoned mid-fight'),
    ]);
  });

  // #1208: "I fled" / "I fled from the fight" are in the matrix too — the parser always
  // accepted them, and the shared flee vocabulary now lets the #749 gate accept them as well.
  // #1199 (Hark T2-003): the typed flee sentences go through the same `flee` intent
  // as the More -> Flee button, at any distance. The sentences differ only upstream: the
  // generate-route directive (detectDeclaredDefense) and the #749 wording gate
  // (playerTextDeclares). Down here the intent is identical, so the matrix pins the
  // distance half — an opportunity attack at 5 ft, none at 55 ft — for each sentence.
  // The dice are pinned low (0.01) at 5 ft, so the provoked attack misses deterministically
  // instead of the test asserting that the dice went the hero's way.
  const fleeSentences = [
    'I flee',
    'I run from the fight',
    'I flee from the fight',
    'I fled',
    'I fled from the fight',
  ] as const;
  for (const sentence of fleeSentences) {
    test(`typed "${sentence}" at 5 ft flees with a missed opportunity attack (#1199)`, async () => {
      randomSpy(0.01);
      const result = (await declaredExit('flee', sentence)) as Record<string, unknown>;

      expect(result.exit).toBe('fled');
      expect(result.combatEnded).toBe(true);
      expect(result.endedReason).toBe('abandoned');
      expect(result.opportunityAttack).toMatchObject({ hit: false });
      expect(await heroHp()).toBe(5);
      expect(await heroRow()).toMatchObject({ isActive: false });
      expect(await encounterRow()).toMatchObject({
        status: 'completed',
        endedReason: 'abandoned',
      });
      // The missed opportunity attack writes its own engine fact before the exit line,
      // so the facts are three lines, not two.
      const facts = await consumeDmTacticalFacts(sessionId);
      expect(facts).toHaveLength(3);
      expect(facts[0]).toMatch(/attacked The Scholar.*Unarmed Strike.*MISSED/);
      expect(facts[1]).toBe('The Scholar flees the fight.');
      expect(facts[2]).toContain('abandoned mid-fight');
    });

    test(`typed "${sentence}" at 55 ft flees with no opportunity attack (#1199)`, async () => {
      // Eleven cells at five feet a cell: Hark's 55 ft. Widen the board first so the
      // gap stays on-board with clear line of sight — distance alone, not a lost
      // line of sight, is what keeps the hostile out of melee reach.
      await widenBoard(16);
      await setGap(11);
      const result = (await declaredExit('flee', sentence)) as Record<string, unknown>;

      expect(result.exit).toBe('fled');
      expect(result.combatEnded).toBe(true);
      expect(result.endedReason).toBe('abandoned');
      expect(result.opportunityAttack).toBeNull();
      expect(await heroHp()).toBe(5);
      expect(await heroRow()).toMatchObject({ isActive: false });
      expect(await encounterRow()).toMatchObject({
        status: 'completed',
        endedReason: 'abandoned',
      });
      expect(await consumeDmTacticalFacts(sessionId)).toEqual([
        'The Scholar flees the fight.',
        expect.stringContaining('abandoned mid-fight'),
      ]);
    });
  }

  test('the generation-time guard lets the DM end stand once the player has left, and defers it before', async () => {
    // Two hostiles, so one is always OFF the current turn: the generation-time roster drops the
    // current-turn line, and with a single Swarm holding the turn nothing would be left to
    // block the end either way — the party-left rule would be untested.
    const [second] = await db
      .insert(combatParticipants)
      .values({
        encounterId,
        name: 'Light-Eater Swarm 2',
        participantType: 'monster',
        turnOrder: 2,
        initiative: 5,
        armorClass: 12,
        maxHp: 4,
        speed: 30,
      })
      .returning({ id: combatParticipants.id });
    await db
      .insert(combatParticipantStatus)
      .values({ participantId: second.id, currentHp: 4, maxHp: 4, isConscious: true });
    const board = await loadActiveTacticalMap(sessionId);
    board!.entities.push({
      id: second.id,
      slug: 'light-eater-swarm-2',
      x: 9,
      y: 4,
      size: 'medium',
      type: 'monster',
      speedFeet: 30,
      movementRemaining: 30,
    });
    await saveTacticalMap(board!);
    const enforce = (prompt: string) =>
      enforceCombatTransitionContract({
        result: {
          text: JSON.stringify(playerExitDmEnvelope({ combat_exits: [] })),
          provider: 'openrouter',
        },
        prompt,
        maxTokens: 4000,
        temperature: 0.9,
        provider: 'openrouter',
        responseSchema: { properties: { combat_transition: {}, roll_requests: {} } },
      });
    const promptWith = (block: string) =>
      `${block}\n<immutable_game_state>{"isInCombat":true,"encounterId":"${encounterId}"}</immutable_game_state>`;

    // Player still in the order: the standing Swarm holds the end, as #2524 requires.
    const before = await buildTurnOrderBlock(sessionId, userId);
    expect(before).toContain('role:player');
    const deferred = JSON.parse((await enforce(promptWith(before))).text) as {
      combat_transition: string;
    };
    expect(deferred.combat_transition).toBe('none');

    // After the exit the real block has no player line, and the end must reach the route. The
    // Swarms stay out of reach, so the exit is the only thing that changed.
    await setGap(3);
    await flee();
    const after = await buildTurnOrderBlock(sessionId, userId);
    expect(after).not.toContain('role:player');
    const accepted = JSON.parse((await enforce(promptWith(after))).text) as {
      combat_transition: string;
    };
    expect(accepted.combat_transition).toBe('end');
  });

  test('a second Flee after the fight closed returns encounterAlreadyConcluded and changes nothing', async () => {
    await setGap(3);
    await flee();
    const second = await executeCombatIntent(
      encounterId,
      { type: 'flee', actorId: heroId, expectedVersion: await encounterVersion() },
      userId,
      'player',
      Date.now(),
      'action_bar',
    );
    expect(second).toMatchObject({ encounterAlreadyConcluded: true, status: 'completed' });
    expect(await consumeDmTacticalFacts(sessionId)).toEqual([
      'The Scholar flees the fight.',
      expect.stringContaining('abandoned mid-fight'),
    ]);
  });

  test('a downed player cannot Flee: no exit is recorded', async () => {
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: 0, isConscious: false })
      .where(eq(combatParticipantStatus.participantId, heroId));
    await setGap(3);

    await expect(flee()).rejects.toThrow('Only a standing character can flee or yield');

    expect(await heroRow()).toMatchObject({ isActive: true });
    expect(await consumeDmTacticalFacts(sessionId)).toEqual([]);
  });

  test('with no player row, a live hostile still holds the DM end (#2524)', async () => {
    // The same roster shape as the no-player ending test, but the Swarm is alive: the guard has
    // to refuse, not read the missing player as a party that walked out.
    await db
      .update(combatParticipants)
      .set({ participantType: 'monster', isActive: false })
      .where(eq(combatParticipants.id, heroId));

    expect(await concludeEncounter(encounterId, sessionId, userId, 'dm_ended_scene')).toBe(false);
    expect(await encounterRow()).toMatchObject({ status: 'active', endedReason: null });
  });

  test('an encounter with no player row still ends when the last hostile is down', async () => {
    // Not a fled party: there was never a player in it. The party-left early return must not
    // hold such a fight open forever.
    await db
      .update(combatParticipants)
      .set({ participantType: 'monster', isActive: false })
      .where(eq(combatParticipants.id, heroId));
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: 0, isConscious: false })
      .where(eq(combatParticipantStatus.participantId, swarmId));

    await executeCombatIntent(
      encounterId,
      { type: 'end_turn', actorId: swarmId },
      userId,
      'dm',
      Date.now(),
    ).catch(() => undefined);

    expect(await encounterRow()).toMatchObject({ status: 'completed' });
  });

  /**
   * #2047: a level-1 hero fled The Jersey Devil and the parting blow read "The Jersey Devil
   * attacks The Furnace-Born" with no attack name, for 121. The creature's normal swing read
   * "attacks ... with strike".
   *
   * The seat is built by the real producers, in the order `startCombat` runs them: the bible's
   * stat block is parsed into the campaign index, the stat ladder resolves it, and the party
   * scaler sizes it. The block is The Jersey Devil's own (infinite-realms-clean,
   * campaign-ideas/Completed/Horror/curse-of-the-jersey-devil, stat block 10), cut to the lines the
   * seat reads. The seat is sized for a party of four, the size the bible writes for, so it keeps
   * the authored numbers as written. Since #2062 a smaller party gets a scaled seat; those numbers
   * are pinned in solo-survivability.real-db.test.ts and party-scaling.test.ts, not here.
   *
   * Then the same die, pinned, is rolled twice: once on the creature's own turn, once as the
   * reaction to the flee. Both must be the same attack: the same name, to-hit, dice and damage.
   */
  const JERSEY_DEVIL_BLOCK = [
    '### 10. The Jersey Devil (CR 12)',
    '(CR 12). Fiend. **HP:** 180, **AC:** 18.',
    '**Attack:** +7 to hit, 10d10 piercing',
    '**Speed:** 40',
    '**Size:** huge',
  ].join('\n');
  const HERO_LEVEL_ONE_MAX_HP = 40;
  const HERO_HP_WHEN_FLEEING = 34;

  /** Seat the fixture's hostile as The Jersey Devil, from the real producers (party of four by default). */
  const seatJerseyDevil = async (partySize = 4) => {
    const [{ buildCampaignMonsterIndex }, { resolveCombatantStats }, { scaleMonsterForParty }] =
      await Promise.all([
        importWithRealDb(() => import('../combat/campaign-monster-index.js')),
        importWithRealDb(() => import('../combat/combatant-stat-resolution.js')),
        importWithRealDb(() => import('../combat/party-scaling.js')),
      ]);
    const index = buildCampaignMonsterIndex(campaignId, [
      { entityName: 'The Jersey Devil', chunkType: 'monster', content: JERSEY_DEVIL_BLOCK },
    ]);
    const monster = resolveCombatantStats(index, null, 'The Jersey Devil');
    if (!monster?.attackProfile) throw new Error('the bible block did not resolve');
    // A party of four is the baseline: the scaler returns the authored numbers unchanged (#2062).
    const seat = scaleMonsterForParty({
      rawMaxHp: monster.maxHp,
      rawCurrentHp: monster.maxHp,
      attackProfile: monster.attackProfile,
      partySize,
    });
    await db
      .update(combatParticipants)
      .set({
        name: 'The Jersey Devil',
        armorClass: monster.armorClass,
        maxHp: seat.maxHp,
        speed: 40,
        monsterAttack: seat.attackProfile,
      })
      .where(eq(combatParticipants.id, swarmId));
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: seat.currentHp, maxHp: seat.maxHp })
      .where(eq(combatParticipantStatus.participantId, swarmId));
    // A level-1 hero, already hurt (34 of 40), as in the report. A blow at full HP is clamped.
    await db.update(characters).set({ level: 1 }).where(eq(characters.id, characterId));
    await db
      .update(characterStats)
      .set({ maxHitPoints: HERO_LEVEL_ONE_MAX_HP, currentHitPoints: HERO_HP_WHEN_FLEEING })
      .where(eq(characterStats.characterId, characterId));
    await db
      .update(combatParticipants)
      .set({ maxHp: HERO_LEVEL_ONE_MAX_HP })
      .where(eq(combatParticipants.id, heroId));
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: HERO_HP_WHEN_FLEEING, maxHp: HERO_LEVEL_ONE_MAX_HP })
      .where(eq(combatParticipantStatus.participantId, heroId));
    // The token stays the fixture's, five feet from the hero: size and speed are not inputs to
    // the attack, and reach is the stored attack's 5 ft either way.
    return seat;
  };

  /** The creature's own turn: the weapon the NPC turn runner picks, through the attack intent. */
  const devilTurnAttack = async () => {
    const { getDefaultCombatWeapon } = await importWithRealDb(
      () => import('../combat/equipped-loadout.js'),
    );
    await executeCombatIntent(
      encounterId,
      { type: 'end_turn', actorId: heroId },
      userId,
      'player',
      Date.now(),
      'action_bar',
    );
    const [devilRow] = await db
      .select()
      .from(combatParticipants)
      .where(eq(combatParticipants.id, swarmId));
    const weapon = await getDefaultCombatWeapon(devilRow);
    return (await executeCombatIntent(
      encounterId,
      {
        type: 'attack',
        actorId: swarmId,
        targetId: heroId,
        weaponId: weapon.id,
        expectedVersion: await encounterVersion(),
      },
      userId,
      'dm',
      Date.now(),
    )) as Record<string, unknown>;
  };

  /** The hero's character rows are shared by every test in this file: put them back. */
  const restoreHeroLevel = async () => {
    await db.update(characters).set({ level: 3 }).where(eq(characters.id, characterId));
    await db
      .update(characterStats)
      .set({ maxHitPoints: HERO_MAX_HP, currentHitPoints: HERO_MAX_HP })
      .where(eq(characterStats.characterId, characterId));
  };

  for (const [label, die] of [
    ['an ordinary hit', 0.5],
    ['a critical hit', 0.999],
  ] as const) {
    test(`#2047: The Jersey Devil's opportunity attack is its stored attack (${label})`, async () => {
      try {
        const seat = await seatJerseyDevil();
        const stored = seat.attackProfile!.attacks[0];
        // The seat itself: one authored attack, used as written for a party of four.
        expect(stored).toMatchObject({
          name: 'strike',
          attackBonus: 7,
          damageDice: '10d10',
          damageBonus: 0,
          damageType: 'piercing',
          ranged: false,
        });

        randomSpy(die);
        const fled = (await flee()) as {
          opportunityAttack: Record<string, unknown>;
          engineRows?: Array<{ text?: string }>;
        };
        const reaction = fled.opportunityAttack;
        // One melee attack, one damage roll: the stored attack, named, at its own to-hit.
        expect(reaction).toMatchObject({
          attackerName: 'The Jersey Devil',
          weaponName: 'strike',
          hit: true,
          attackBonus: 7,
          isCritical: die === 0.999,
        });
        const damage = Number(reaction.finalDamage);
        expect(await heroHp()).toBe(Math.max(0, HERO_HP_WHEN_FLEEING - damage));
        // Inside the range of the creature's normal attack: 10d10, doubled on a critical. An
        // ordinary hit on a player is also held to half the player's maximum per blow.
        if (die === 0.5) {
          expect(damage).toBe(Math.min(60, Math.floor(HERO_LEVEL_ONE_MAX_HP / 2)));
        } else {
          expect(damage).toBeGreaterThanOrEqual(20);
          expect(damage).toBeLessThanOrEqual(200);
        }
        // The flee's engine line names the attack and shows the roll, like any other attack line.
        const fleeText = JSON.stringify(fled.engineRows ?? []);
        expect(fleeText).toContain('The Jersey Devil rolled');
        expect(fleeText).toContain('against The Scholar with strike');
        expect(fleeText).toContain(die === 0.999 ? 'CRITICAL HIT' : '— HIT');
        if (die === 0.999) {
          // SRD 5.1 Instant Death: 200 at 34 HP leaves 166, past the 40 HP maximum. The line
          // has to say so, not only that the hero did not get away.
          expect(reaction).toMatchObject({ targetNewHp: 0, targetIsDead: true });
          expect(fleeText).toContain('The Scholar is now at 0 HP and is dead.');
          expect(fleeText).toContain('The Scholar did not get away; they are dead.');
          expect(fleeText).not.toContain('they are downed');
        } else {
          expect(reaction).toMatchObject({ targetIsDead: false, targetIsConscious: true });
        }
      } finally {
        await restoreHeroLevel();
      }
    });

    test(`#2047: the same die on The Jersey Devil's own turn does the same damage (${label})`, async () => {
      try {
        await seatJerseyDevil();
        randomSpy(die);
        const own = await devilTurnAttack();
        expect(own).toMatchObject({
          hit: true,
          attackBonus: 7,
          damageType: 'piercing',
          isCritical: die === 0.999,
        });
        const damage = Number(own.finalDamage);
        if (die === 0.5) {
          expect(damage).toBe(Math.min(60, Math.floor(HERO_LEVEL_ONE_MAX_HP / 2)));
        } else {
          // A critical on a hero below full HP is not held to half their maximum (hp-mechanics.ts):
          // that is the rule that let the reported parting blow reach 121. It is the same here.
          expect(damage).toBe(200);
        }
      } finally {
        await restoreHeroLevel();
      }
    });
  }

  /**
   * #2086: the four tests above seat the creature for a party of four. Nothing played a parting
   * attack against a SOLO hero's scaled boss. This seats The Jersey Devil for a party of one with
   * the same real producers (45 HP, 2d10+3, #2062) and flees at 34 of 40 HP.
   *
   * Pinned dice: Math.random 0.5 makes every d10 a 6, so an ordinary hit is 2d10+3 = 15 (under the
   * half-maximum cap of 20). 0.999 makes every d10 a 10 and the critical doubles the dice, so
   * 4d10+3 = 43: it is not capped (hp-mechanics.ts), it takes the 34 HP hero to 0, and the 9 HP
   * left over is under the 40 HP maximum, so the hero is downed and not dead (SRD 5.1 Instant Death).
   */
  for (const [label, die, expected] of [
    ['an ordinary hit', 0.5, 15],
    ['a critical hit', 0.999, 43],
  ] as const) {
    test(`#2086: a solo hero fleeing the party-of-one Jersey Devil takes its scaled stored attack (${label})`, async () => {
      try {
        const seat = await seatJerseyDevil(1);
        expect(seat.maxHp).toBe(45);
        const stored = seat.attackProfile!.attacks[0];
        expect(stored).toMatchObject({
          name: 'strike',
          attackBonus: 7,
          damageDice: '2d10',
          damageBonus: 3,
          damageType: 'piercing',
          ranged: false,
        });

        randomSpy(die);
        const fled = (await flee()) as {
          opportunityAttack: Record<string, unknown>;
          engineRows?: Array<{ text?: string }>;
        };
        const reaction = fled.opportunityAttack;
        expect(reaction).toMatchObject({
          attackerName: 'The Jersey Devil',
          weaponName: 'strike',
          hit: true,
          attackBonus: 7,
          isCritical: die === 0.999,
          finalDamage: expected,
        });
        expect(await heroHp()).toBe(Math.max(0, HERO_HP_WHEN_FLEEING - expected));
        const fleeText = JSON.stringify(fled.engineRows ?? []);
        expect(fleeText).toContain('against The Scholar with strike');
        if (die === 0.999) {
          expect(reaction).toMatchObject({ targetNewHp: 0, targetIsDead: false });
          expect(fleeText).toContain('they are downed');
          expect(fleeText).not.toContain('they are dead');
        } else {
          expect(reaction).toMatchObject({ targetIsDead: false, targetIsConscious: true });
        }
      } finally {
        await restoreHeroLevel();
      }
    });
  }
});
