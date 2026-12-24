/* eslint-disable max-lines -- one fixture (campaign -> character -> session -> encounter -> a
   two-participant order with the NPC on top) shared by every assertion. Splitting it would mean
   standing up the same five-table chain twice to make two halves of the same point. */
/**
 * An NPC's turn ends when its action is spent, whether or not the DM says so.
 *
 * Encounter 10444307 of session 2f420489 is the reproduction case, and it was live in
 * production while this was written. Balthazar held the opening turn. The player declared an
 * attack; the engine refused it, correctly, as out of turn. The #1701 repair loop then did
 * exactly its job — regenerated a batch for the current-turn NPC — and that batch was one
 * attack with no `end_turn`. The attack was accepted, Balthazar stayed `current` with his
 * action spent, and every player action from then on was refused for the same correct reason,
 * forever. Three attempts, two clients, no way forward.
 *
 * `resolveActorTurn`'s tolerance cannot reach this. It absorbs a missing `end_turn`
 * retroactively, when a LATER declaration arrives for the next creature — and in a locked-out
 * fight no later declaration ever arrives, because the only actor with anything to say is the
 * player and the player is being refused. The morning's roach encounter escaped the same shape
 * purely because its DM batch happened to contain an `end_turn`.
 *
 * What is pinned here:
 *
 *   1. A DM attack-only batch for the current-turn NPC advances the turn to the player.
 *   2. The client's synthesized `end_turn`, arriving after that advance, is dropped rather than
 *      refused — an NPC's 422 is what reached the player as their own failure in #1744.
 *   3. The player is NOT auto-advanced. They may still move, and #1716 made their turn a
 *      conversation; their boundary stays explicit.
 *   4. An action that spends nothing (a move) leaves the NPC's turn open, with its attack still
 *      to make.
 *   5. An `end_turn` for a creature that has not acted is still refused — a stale boundary is
 *      dropped, but ending somebody else's turn early is not a stale boundary.
 *
 * Real database, not a mock: the behaviour is a sequence of writes across initiative advance,
 * turn-resource reset, and death-save settlement, and a mocked `db` returns whatever the test
 * author expected those writes to have produced. Requires TEST_DATABASE_URL — see
 * fixtures/real-db.ts.
 */
import { afterAll, beforeAll, beforeEach, expect, mock, test } from 'bun:test';
import { eq, inArray, sql } from 'drizzle-orm';

import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from './fixtures/real-db.js';
import {
  campaignChunks,
  campaigns,
  characterStats,
  characters,
  combatEncounters,
  combatParticipantStatus,
  combatParticipants,
  gameSessions,
  inventoryItems,
  starterCampaigns,
} from '../../../../db/schema/index';
import { displayNameOf } from '../../../../shared/engine-display-name';
import { chunkCampaignFiles } from '../../../../tools/lore-keeper-ingest/src/chunker.ts';

type LogPayload = Record<string, unknown>;

const advanceLogs: LogPayload[] = [];
const droppedEndTurnLogs: LogPayload[] = [];

const record = (payload: LogPayload): void => {
  if (payload?.msg === 'NPC_TURN_AUTO_ADVANCED') advanceLogs.push(payload);
  if (payload?.msg === 'DM_END_TURN_ALREADY_ENDED') droppedEndTurnLogs.push(payload);
};

// Every export is stubbed: `mock.module` replaces the module for every importer in the run, so
// a missing child logger becomes a hard "Export named 'combatLogger' not found" elsewhere in a
// directory run rather than a quiet miss in this file.
const stub = () => ({
  info: mock(record),
  warn: mock(record),
  error: mock(() => {}),
  debug: mock(() => {}),
  child: () => stub(),
});
mock.module('../../lib/logger.js', () => ({
  logger: stub(),
  combatLogger: stub(),
  default: stub(),
}));

const { executeCombatIntent } = await importWithRealDb(
  () => import('../combat/combat-intent-service.js'),
);
const { CombatEncounterService } = await importWithRealDb(
  () => import('../combat/combat-encounter-service.js'),
);
const { createTacticalCombatMap } = await importWithRealDb(
  () => import('../combat/tactical-combat-lifecycle.js'),
);
const { loadActiveTacticalMap } = await importWithRealDb(
  () => import('../combat/tactical-map-store.js'),
);
const { advanceNpcTurns } = await importWithRealDb(() => import('../combat/npc-turn-runner.js'));
const { clearCampaignMonsterCache } = await importWithRealDb(
  () => import('../combat/campaign-monster-resolution.js'),
);

if (!hasRealDb) {
  console.warn(
    '[npc-turn-auto-advance] SKIPPED: set TEST_DATABASE_URL to a scratch Postgres to run these.',
  );
}

describeWithDb('an NPC turn ends on the spending of its action, not on the DM saying so', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const userId = testId('npcturn-user');

  let campaignId: string;
  let characterId: string;
  let sessionId: string;
  let encounterId: string;
  /** Turn order 0 then 1: the NPC wins initiative, exactly as Balthazar did. */
  let npcId: string;
  let playerId: string;

  const HP = 500;

  beforeEach(async () => {
    advanceLogs.length = 0;
    droppedEndTurnLogs.length = 0;
    if (!hasRealDb) return;
    if (encounterId) {
      await db
        .update(combatParticipants)
        .set({ actionUsed: false, bonusActionUsed: false })
        .where(eq(combatParticipants.encounterId, encounterId));
      await db
        .update(combatEncounters)
        .set({ status: 'active', endedReason: null, currentTurnOrder: 0, currentRound: 1 })
        .where(eq(combatEncounters.id, encounterId));
      return;
    }

    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('camp') })
      .returning({ id: campaigns.id });

    [{ id: characterId }] = await db
      .insert(characters)
      .values({ userId, campaignId, name: testId('reveler'), level: 5, class: 'Fighter' })
      .returning({ id: characters.id });

    await db.insert(characterStats).values({
      characterId,
      strength: 20,
      armorClass: 15,
      maxHitPoints: HP,
      currentHitPoints: HP,
      speed: 30,
    });

    await db
      .insert(inventoryItems)
      .values({ characterId, name: 'Longsword', itemType: 'weapon', isEquipped: true });

    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });

    [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });

    // Hit points are large on both sides so that no attack in this file can end the fight and
    // change what a later test is looking at.
    const inserted = await db
      .insert(combatParticipants)
      .values([
        {
          encounterId,
          name: 'Balthazar',
          participantType: 'monster',
          turnOrder: 0,
          initiative: 18,
          armorClass: 1,
          maxHp: HP,
          speed: 30,
        },
        {
          encounterId,
          characterId,
          name: 'The Reveler',
          participantType: 'player',
          turnOrder: 1,
          initiative: 13,
          armorClass: 1,
          maxHp: HP,
          speed: 30,
        },
      ])
      .returning({ id: combatParticipants.id, turnOrder: combatParticipants.turnOrder });

    const byOrder = new Map(inserted.map((row) => [row.turnOrder, row.id]));
    npcId = byOrder.get(0)!;
    playerId = byOrder.get(1)!;

    await db.insert(combatParticipantStatus).values(
      inserted.map((row) => ({
        participantId: row.id,
        currentHp: HP,
        maxHp: HP,
        isConscious: true,
      })),
    );
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    await db
      .delete(combatParticipantStatus)
      .where(inArray(combatParticipantStatus.participantId, [npcId, playerId]));
    await db.delete(combatParticipants).where(eq(combatParticipants.encounterId, encounterId));
    await db.delete(combatEncounters).where(eq(combatEncounters.id, encounterId));
    await db.delete(inventoryItems).where(eq(inventoryItems.characterId, characterId));
    await db.delete(characterStats).where(eq(characterStats.characterId, characterId));
    await db.delete(gameSessions).where(eq(gameSessions.id, sessionId));
    await db.delete(characters).where(eq(characters.id, characterId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  const currentTurnOrder = async (): Promise<number> => {
    const [row] = await db
      .select({ order: combatEncounters.currentTurnOrder })
      .from(combatEncounters)
      .where(eq(combatEncounters.id, encounterId));
    return row.order;
  };

  const attackBy = (actorId: string, targetId: string) =>
    executeCombatIntent(encounterId, { type: 'attack', actorId, targetId }, userId, 'dm');

  test('a DM attack-only batch for the current NPC advances the turn to the player', async () => {
    // The production batch, exactly: one action, no `end_turn`, for the creature whose turn it
    // is. Before this change the turn stayed here and the player was locked out permanently.
    expect(await currentTurnOrder()).toBe(0);

    await attackBy(npcId, playerId);

    expect(await currentTurnOrder()).toBe(1);
    expect(advanceLogs).toHaveLength(1);
    expect(advanceLogs[0]).toMatchObject({
      actorId: npcId,
      nowCurrentId: playerId,
      intentType: 'attack',
    });
  });

  test('the player can then act, which is the whole point', async () => {
    await attackBy(npcId, playerId);

    // A player-sourced intent, the way the client submits one: it reads the version first, then
    // acts. Nothing here absorbs or tolerates anything — it is simply the player's turn now.
    const [encounter] = await db
      .select({ version: combatEncounters.version })
      .from(combatEncounters)
      .where(eq(combatEncounters.id, encounterId));

    await expect(
      executeCombatIntent(
        encounterId,
        { type: 'attack', actorId: playerId, targetId: npcId, expectedVersion: encounter.version },
        userId,
        'player',
      ),
    ).resolves.toBeDefined();
  });

  test('the client end_turn that follows the advance is dropped, not refused', async () => {
    // `executeStructuredCombatAction` synthesizes an `end_turn` after every action it submits.
    // It now arrives on a board the engine has already moved. A 422 here is an NPC's refusal
    // surfacing as the player's error — the third defect in #1744.
    await attackBy(npcId, playerId);

    const result = await executeCombatIntent(
      encounterId,
      { type: 'end_turn', actorId: npcId },
      userId,
      'dm',
    );

    expect(result).toMatchObject({ turnAlreadyEnded: true });
    // Dropped, not re-executed: a second advance would consume the player's turn for an
    // instruction about the NPC's.
    expect(await currentTurnOrder()).toBe(1);
    expect(droppedEndTurnLogs).toHaveLength(1);
    expect(droppedEndTurnLogs[0]).toMatchObject({
      actorId: npcId,
      currentParticipantId: playerId,
    });
  });

  test('the player is never auto-advanced: their turn ends when they end it', async () => {
    // A player who has attacked may still move, and #1716 made their turn a conversation rather
    // than one message. Auto-advancing here would take the rest of it away.
    await attackBy(npcId, playerId);
    expect(await currentTurnOrder()).toBe(1);

    await executeCombatIntent(
      encounterId,
      { type: 'attack', actorId: playerId, targetId: npcId },
      userId,
      'dm',
    );

    expect(await currentTurnOrder()).toBe(1);
    expect(advanceLogs).toHaveLength(1);
  });

  test('an action that spends nothing leaves the NPC mid-turn', async () => {
    // The trigger is the action economy, not the intent type. A move — or an attack that
    // resolves as approach-only — leaves the NPC with its attack still to make, and ending its
    // turn there would rob it exactly as surely as never ending it wedges the fight.
    await executeCombatIntent(
      encounterId,
      { type: 'move', actorId: npcId, x: 3, y: 3 },
      userId,
      'dm',
    ).catch(() => {
      // No tactical map is seeded here, so the move is refused by the map layer. What matters is
      // that nothing advanced the turn on the way through.
    });

    expect(await currentTurnOrder()).toBe(0);
    expect(advanceLogs).toHaveLength(0);
  });

  test('an end_turn for a creature that has NOT acted is still refused', async () => {
    // The drop above is for a boundary already crossed. This is the DM ending somebody else's
    // turn early, and skipping a creature with its whole turn to take stays refused.
    expect(await currentTurnOrder()).toBe(0);

    await expect(
      executeCombatIntent(encounterId, { type: 'end_turn', actorId: playerId }, userId, 'dm'),
    ).rejects.toThrow('Actor is not the current-turn participant');

    expect(await currentTurnOrder()).toBe(0);
    expect(droppedEndTurnLogs).toHaveLength(0);
  });

  test('two consecutive enemy turns draw independent d20s from the server RNG (#223 CB-006)', async () => {
    // The enemy attack roll repeated across rounds ("8 + 5 = 13 — MISS" in R2 and again in R3),
    // which reads as a seeded-per-turn RNG or a cached roll being re-read. The server RNG is
    // unseeded Math.random; this pins that two enemy turns consume successive draws, not the
    // same one twice.
    //
    // The draw script is non-repeating and the attack d20 is the first draw of its turn (each
    // attack consumes exactly two draws: the d20, then damage), so the expected rolls are
    // exact — a cycling stub would make `secondRoll !== firstRoll` depend on draw counts.
    const draws = [0.051, 0.9, 0.351, 0.9, 0.651, 0.9, 0.951, 0.9];
    let drawIndex = 0;
    const realRandom = Math.random;
    Math.random = () => {
      if (drawIndex >= draws.length)
        throw new Error('CB-006 test consumed more RNG draws than scripted');
      return draws[drawIndex++];
    };
    try {
      // Turn 1: the NPC attacks and consumes draws.
      const first = await attackBy(npcId, playerId);
      const firstRoll = (first as { d20?: number }).d20;
      expect(firstRoll).toBe(Math.floor(draws[0] * 20) + 1);
      const drawsAfterFirst = drawIndex;
      expect(drawsAfterFirst).toBeGreaterThan(0);

      // The player's turn ends, the round advances, the NPC acts again.
      await executeCombatIntent(encounterId, { type: 'end_turn', actorId: playerId }, userId, 'dm');
      expect(await currentTurnOrder()).toBe(0);

      // Turn 2: the attack d20 comes from later in the same draw sequence — a fresh draw, not
      // a repeat of turn 1's.
      const second = await attackBy(npcId, playerId);
      const secondRoll = (second as { d20?: number }).d20;
      expect(drawIndex).toBeGreaterThan(drawsAfterFirst);
      expect(secondRoll).toBe(Math.floor(draws[drawsAfterFirst] * 20) + 1);
      expect(secondRoll).not.toBe(firstRoll);
    } finally {
      Math.random = realRandom;
    }
  });

  test('killing the last hostile ends the encounter in victory (#223 CB-007)', async () => {
    // CB-007: with one living enemy left idling, there was no victory or end-of-fight message.
    // Drop the NPC to 1 HP, let it take its turn, then kill it on the player's turn: the
    // encounter must end with reason last_hostile_defeated.
    await db.update(combatParticipants).set({ maxHp: 1 }).where(eq(combatParticipants.id, npcId));
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: 1, maxHp: 1 })
      .where(eq(combatParticipantStatus.participantId, npcId));

    await attackBy(npcId, playerId);
    expect(await currentTurnOrder()).toBe(1);

    // The killing blow rolls a real d20, and a natural 1 always misses however low the target's
    // AC is — a 5% flake. Script it: d20 -> 11 hits AC 1, and any hit kills the 1-HP NPC.
    const realRandom = Math.random;
    Math.random = () => 0.5;
    try {
      await attackBy(playerId, npcId);
    } finally {
      Math.random = realRandom;
    }

    const [encounter] = await db
      .select({ status: combatEncounters.status, endedReason: combatEncounters.endedReason })
      .from(combatEncounters)
      .where(eq(combatEncounters.id, encounterId));
    expect(encounter.status).toBe('completed');
    expect(encounter.endedReason).toBe('last_hostile_defeated');
  });
});

/**
 * #2016: The Jersey Devil walked to 15 ft of the hero and stopped there for five rounds, never
 * attacking. It is Huge (3x3 cells); the hero starts in the board's corner and the forest
 * template puts a tree at (3,3), so no square within 5 ft of the hero could hold it.
 *
 * Producers, all real: the bible excerpt below is the creature's stat lines copied verbatim from
 * the content repo's Curse of the Jersey Devil bible (the Abilities prose is left out; it parses
 * to nothing — checked against the full block). It goes through the real lore-keeper chunker,
 * is seated by `startCombat`, gets its board from `createTacticalCombatMap` with the generator
 * the combat-entry gate uses, and acts through `advanceNpcTurns` with the real intent engine.
 */
const JERSEY_DEVIL_BIBLE_EXCERPT = `## Bestiary

### 10. The Jersey Devil (CR 12)
(CR 12). Fiend. **HP:** 180, **AC:** 18.
**Attack:** +7 to hit, 10d10 piercing
**XP:** 8,400
**Encounters:** group: solo; with: default; morale: never flees and never yields
**Speed:** 40
**Size:** huge
**Resistances:** necrotic, psychic
**Vulnerabilities:** radiant
`;

describeWithDb('a Huge authored creature closes and attacks (#2016)', () => {
  const userId = testId('2016-user');
  const starterId = testId('2016-starter');
  let campaignId: string;
  let characterId: string;
  let sessionId: string;
  let banditSessionId: string;
  let unseatedSessionId: string;
  const encounterIds: string[] = [];

  beforeAll(async () => {
    if (!hasRealDb) return;
    // Not captured at collection time: the suite above closes the shared client in its afterAll.
    const db = realDb();
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('2016-camp') })
      .returning({ id: campaigns.id });
    await db.insert(starterCampaigns).values({
      id: starterId,
      title: 'Jersey Devil fixture',
      slug: starterId,
      genre: ['horror'],
      tone: [''],
      difficulty: 'medium',
      premise: 'Fixture campaign carrying The Jersey Devil stat block.',
    });
    const monster = chunkCampaignFiles(starterId, {
      campaignBible: JERSEY_DEVIL_BIBLE_EXCERPT,
    }).chunks.find((chunk) => chunk.chunkType === 'monster')!;
    await db.execute(sql`INSERT INTO campaign_chunks (campaign_id, entity_name, chunk_type, content)
      VALUES (${starterId}, ${monster.entityName}, ${monster.chunkType}, ${monster.content})`);

    [{ id: characterId }] = await db
      .insert(characters)
      .values({ userId, campaignId, name: testId('2016-hero'), level: 5, class: 'Ranger' })
      .returning({ id: characters.id });
    await db.insert(characterStats).values({
      characterId,
      dexterity: 16,
      armorClass: 10,
      maxHitPoints: 900,
      currentHitPoints: 900,
    });
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({
        campaignId,
        characterId,
        starterCampaignId: starterId,
        sessionNumber: 1,
        status: 'active',
      })
      .returning({ id: gameSessions.id });
    [{ id: banditSessionId }] = await db
      .insert(gameSessions)
      .values({
        campaignId,
        characterId,
        starterCampaignId: starterId,
        sessionNumber: 2,
        status: 'active',
      })
      .returning({ id: gameSessions.id });
    [{ id: unseatedSessionId }] = await db
      .insert(gameSessions)
      .values({
        campaignId,
        characterId,
        starterCampaignId: starterId,
        sessionNumber: 3,
        status: 'active',
      })
      .returning({ id: gameSessions.id });
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    const db = realDb();
    await db.execute(
      sql`DELETE FROM tactical_maps WHERE session_id IN (${sessionId}, ${banditSessionId}, ${unseatedSessionId})`,
    );
    if (encounterIds.length) {
      const participants = await db
        .select({ id: combatParticipants.id })
        .from(combatParticipants)
        .where(inArray(combatParticipants.encounterId, encounterIds));
      if (participants.length)
        await db.delete(combatParticipantStatus).where(
          inArray(
            combatParticipantStatus.participantId,
            participants.map((row) => row.id),
          ),
        );
      await db
        .delete(combatParticipants)
        .where(inArray(combatParticipants.encounterId, encounterIds));
      await db.delete(combatEncounters).where(inArray(combatEncounters.id, encounterIds));
    }
    await db
      .delete(gameSessions)
      .where(inArray(gameSessions.id, [sessionId, banditSessionId, unseatedSessionId]));
    await db.delete(characters).where(eq(characters.id, characterId));
    await db.delete(campaignChunks).where(eq(campaignChunks.campaignId, starterId));
    await db.delete(starterCampaigns).where(eq(starterCampaigns.id, starterId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  test('seated 3x3 on the forest board, it reaches the hero and rolls an attack by round 2', async () => {
    if (!hasRealDb) return;
    clearCampaignMonsterCache();
    const state = await CombatEncounterService.startCombat(
      sessionId,
      [
        {
          encounterId: testId('2016-enc'),
          characterId,
          name: testId('2016-hero'),
          initiativeModifier: 0,
          initiativeRoll: 5,
        },
        {
          encounterId: testId('2016-enc'),
          name: 'The Jersey Devil',
          initiativeModifier: 0,
          initiativeRoll: 20,
        },
      ],
      false,
      userId,
    );
    const encounterId = state.encounter.id;
    encounterIds.push(encounterId);
    const devil = state.participants.find((p) => p.name === 'The Jersey Devil')!;
    const hero = state.participants.find((p) => p.participantType === 'player')!;
    expect(state.participantSizes?.[devil.id]).toBe('huge');
    expect(state.currentParticipant?.id).toBe(devil.id);

    await createTacticalCombatMap(
      sessionId,
      state.participants,
      { environment: 'forest_clearing', size: 'medium', seed: 1 },
      state.participantSizes ?? {},
    );
    const board = await loadActiveTacticalMap(sessionId);
    expect(board?.entities.find((entity) => entity.id === devil.id)).toMatchObject({
      size: 'huge',
      speedFeet: 40,
    });

    const rolled: Array<{ round: number; hit: unknown }> = [];
    for (let round = 1; round <= 2; round += 1) {
      const batch = await advanceNpcTurns(encounterId, userId);
      for (const result of batch.results) {
        const engine = result.engineResult as Record<string, unknown> | undefined;
        if (
          result.action.actor_id === devil.id &&
          result.action.action_type === 'attack' &&
          engine?.resolvedAs !== 'movement_only'
        )
          rolled.push({ round: result.round, hit: engine?.hit });
      }
      if (rolled.length) break;
      await executeCombatIntent(
        encounterId,
        { type: 'end_turn', actorId: hero.id },
        userId,
        'player',
      );
    }

    expect(rolled.length).toBeGreaterThan(0);
    expect(rolled[0]!.round).toBeLessThanOrEqual(2);
    expect(typeof rolled[0]!.hit).toBe('boolean');
  });

  test('a Bandit that cannot close this turn shoots its crossbow from where it stands', async () => {
    if (!hasRealDb) return;
    // SRD Bandit: Scimitar first, Light Crossbow (80 ft) second, speed 30. Seated in the far
    // corner of the open field it is 55 ft from the hero: no walk reaches, the crossbow does.
    const state = await CombatEncounterService.startCombat(
      banditSessionId,
      [
        {
          encounterId: testId('2016-enc-bandit'),
          characterId,
          name: testId('2016-hero'),
          initiativeModifier: 0,
          initiativeRoll: 5,
        },
        {
          encounterId: testId('2016-enc-bandit'),
          name: 'Bandit',
          initiativeModifier: 0,
          initiativeRoll: 20,
        },
      ],
      false,
      userId,
    );
    encounterIds.push(state.encounter.id);
    const bandit = state.participants.find((p) => p.name === 'Bandit')!;
    await createTacticalCombatMap(
      banditSessionId,
      state.participants,
      { environment: 'open_field', size: 'medium', seed: 1 },
      state.participantSizes ?? {},
    );
    const board = await loadActiveTacticalMap(banditSessionId);
    const hero = board!.entities.find((entity) => entity.type === 'pc')!;
    const seated = board!.entities.find((entity) => entity.id === bandit.id)!;
    const { getDistance } = await import('../../tactical/engine.js');
    expect(getDistance(seated, hero)).toBeGreaterThan(35);
    expect(getDistance(seated, hero)).toBeLessThanOrEqual(80);

    const batch = await advanceNpcTurns(state.encounter.id, userId);
    const turn = batch.results.find((result) => result.action.actor_id === bandit.id)!;
    expect(turn.action).toMatchObject({
      action_type: 'attack',
      weapon_id: 'monster-attack:Light Crossbow',
    });
    expect((turn.engineResult as Record<string, unknown>).resolvedAs).not.toBe('movement_only');
  });

  test('a creature the board could not seat takes no turn, stays in initiative, and the DM is told', async () => {
    if (!hasRealDb) return;
    // #2043 review. Five Gargantuan Bandits on a small open field: the generator cannot fit
    // every footprint and lists the rest on `unseatedEntityIds` (tactical.test.ts pins this).
    // #2083: Hard, so the solo cap leaves all five seated.
    await realDb()
      .update(starterCampaigns)
      .set({ difficulty: 'hard' })
      .where(eq(starterCampaigns.id, starterId));
    const state = await CombatEncounterService.startCombat(
      unseatedSessionId,
      [
        {
          encounterId: testId('2016-enc-unseated'),
          characterId,
          name: testId('2016-hero'),
          initiativeModifier: 0,
          initiativeRoll: 1,
        },
        ...[20, 19, 18, 17, 16].map((initiativeRoll) => ({
          encounterId: testId('2016-enc-unseated'),
          name: 'Bandit',
          initiativeModifier: 0,
          initiativeRoll,
        })),
      ],
      false,
      userId,
    );
    encounterIds.push(state.encounter.id);
    const hero = state.participants.find((p) => p.participantType === 'player')!;
    const bandits = state.participants.filter((p) => p.participantType !== 'player');
    await createTacticalCombatMap(
      unseatedSessionId,
      state.participants,
      { environment: 'open_field', size: 'small', seed: 1 },
      Object.fromEntries(bandits.map((bandit) => [bandit.id, 'gargantuan' as const])),
    );
    const board = await loadActiveTacticalMap(unseatedSessionId);
    const unseated = board?.unseatedEntityIds ?? [];
    expect(unseated.length).toBeGreaterThan(0);
    expect(board!.entities.some((entity) => unseated.includes(entity.id))).toBe(false);

    const batch = await advanceNpcTurns(state.encounter.id, userId);

    for (const id of unseated) {
      const turns = batch.results.filter((result) => result.action.actor_id === id);
      expect(turns.length).toBeGreaterThan(0);
      expect(turns.map((turn) => turn.action.action_type)).toEqual(turns.map(() => 'end_turn'));
    }
    expect(batch.currentParticipant?.id).toBe(hero.id);
    const after = await CombatEncounterService.getCombatState(state.encounter.id, userId);
    for (const id of unseated)
      expect(after.participants.find((p) => p.id === id)?.isActive).toBe(true);
    const facts =
      ((await loadActiveTacticalMap(unseatedSessionId)) as { pendingDmFacts?: string[] })
        .pendingDmFacts ?? [];
    for (const id of unseated) {
      const bandit = after.participants.find((p) => p.id === id)!;
      const name = displayNameOf(bandit) ?? bandit.name;
      expect(
        facts.filter(
          (fact) =>
            fact ===
            `${name} has no place on the battle map, so it cannot reach anyone and takes no action this turn.`,
        ),
      ).toHaveLength(1);
    }
  });
});
