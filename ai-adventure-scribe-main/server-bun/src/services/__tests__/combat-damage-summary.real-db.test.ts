/**
 * Combat damage summary aggregation from the damage log.
 *
 * Verifies that getCombatDamageSummary correctly aggregates per-participant
 * damage dealt/taken and total damage from combat_damage_log rows, and maps
 * vital states to summary statuses.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL -- see fixtures/real-db.ts.
 */
import { afterAll, beforeAll, expect, it } from 'bun:test';
import { eq } from 'drizzle-orm';

import { closeRealDb, describeWithDb, hasRealDb, realDb, testId } from './fixtures/real-db.js';
import {
  campaigns,
  characters,
  combatDamageLog,
  combatEncounters,
  combatParticipantStatus,
  combatParticipants,
  gameSessions,
} from '../../../../db/schema/index';

if (!hasRealDb) {
  console.warn(
    '[combat-damage-summary] SKIPPED: set TEST_DATABASE_URL to a scratch Postgres to run these.',
  );
}

describeWithDb('combat damage summary aggregation', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const userId = testId('user');

  let encounterId: string;
  let heroId: string;
  let goblinId: string;

  beforeAll(async () => {
    const [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('camp') })
      .returning({ id: campaigns.id });

    const [{ id: characterId }] = await db
      .insert(characters)
      .values({ userId, name: testId('hero'), level: 3 })
      .returning({ id: characters.id });

    const [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });

    [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 2, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });

    const parts = await db
      .insert(combatParticipants)
      .values([
        {
          encounterId,
          name: 'Hero',
          participantType: 'player',
          characterId,
          turnOrder: 0,
          isActive: true,
        },
        { encounterId, name: 'Goblin', participantType: 'monster', turnOrder: 1, isActive: true },
      ])
      .returning({ id: combatParticipants.id });
    [heroId, goblinId] = parts.map((p) => p.id);

    for (const pid of [heroId, goblinId]) {
      await db.insert(combatParticipantStatus).values({
        participantId: pid,
        maxHp: 20,
        currentHp: pid === goblinId ? 0 : 14,
        tempHp: 0,
        isConscious: pid !== goblinId,
      });
    }

    // Hero dealt 7 fire damage to the goblin (the N2-046 scenario: 7 damage kills).
    await db.insert(combatDamageLog).values({
      encounterId,
      participantId: goblinId,
      damageAmount: 7,
      damageType: 'fire',
      sourceParticipantId: heroId,
      sourceDescription: 'Fire Bolt',
      roundNumber: 1,
    });
    // Goblin dealt 6 damage back to the hero.
    await db.insert(combatDamageLog).values({
      encounterId,
      participantId: heroId,
      damageAmount: 6,
      damageType: 'slashing',
      sourceParticipantId: goblinId,
      sourceDescription: 'Scimitar',
      roundNumber: 1,
    });
  });

  afterAll(async () => {
    await closeRealDb();
  });

  it('returns non-zero damage totals from the damage log', async () => {
    const { getCombatDamageSummary } = await import('../combat/combat-damage-summary.js');
    const summary = await getCombatDamageSummary(encounterId, userId);
    expect(summary.encounterId).toBe(encounterId);
    expect(summary.rounds).toBe(2);
    // Headline total is the player's damage. The goblin's 6 stays on its row (#974).
    expect(summary.totalDamage).toBe(7);
    expect(summary.totalDamage).not.toBe(13);
    expect(summary.hits).toHaveLength(2);
    expect(summary.hits).toEqual(
      expect.arrayContaining([
        { round: 1, side: 'player', damage: 7, label: 'R1' },
        { round: 1, side: 'npc', damage: 6, label: 'R1' },
      ]),
    );
    const hero = summary.participants.find((p) => p.participantId === heroId);
    const goblin = summary.participants.find((p) => p.participantId === goblinId);
    expect(hero?.damageDealt).toBe(7);
    expect(hero?.damageTaken).toBe(6);
    expect(goblin?.damageDealt).toBe(6);
    expect(goblin?.damageTaken).toBe(7);
  });

  it('leaves the damage that a hero does to himself out of what he dealt (#2373)', async () => {
    const { getCombatDamageSummary } = await import('../combat/combat-damage-summary.js');
    const hit = { encounterId, damageType: 'fire', roundNumber: 1 };
    const added = await db
      .insert(combatDamageLog)
      .values([
        { ...hit, participantId: heroId, damageAmount: 14, sourceParticipantId: heroId },
        { ...hit, participantId: heroId, damageAmount: 3, sourceParticipantId: null },
      ])
      .returning({ id: combatDamageLog.id });
    const summary = await getCombatDamageSummary(encounterId, userId);
    for (const { id } of added) await db.delete(combatDamageLog).where(eq(combatDamageLog.id, id));

    expect(summary.totalDamage).toBe(7);
    const hero = summary.participants.find((p) => p.participantId === heroId);
    expect(hero).toMatchObject({ damageDealt: 7, damageTaken: 23 });
    expect(summary.hits).toEqual(
      expect.arrayContaining([
        { round: 1, side: 'player', damage: 14, label: 'R1', toOwnSide: true },
        { round: 1, side: 'npc', damage: 3, label: 'R1' },
      ]),
    );
  });

  it('marks the dead goblin as dead, hero as ok', async () => {
    const { getCombatDamageSummary } = await import('../combat/combat-damage-summary.js');
    const summary = await getCombatDamageSummary(encounterId, userId);
    const goblin = summary.participants.find((p) => p.participantId === goblinId);
    const hero = summary.participants.find((p) => p.participantId === heroId);
    expect(goblin?.status).toBe('dead');
    expect(hero?.status).toBe('ok');
  });

  // #976 discrimination evidence: N21-023 was a SEVEN-round win with no summary
  // card, and one hypothesis was that the summary payload dies on long fights
  // (a round cap or a size limit in the aggregation). It does not: the payload
  // for a 7-round fight aggregates in full. This test passes on main — the card
  // was lost in the client's terminal-message gate, not here — and it pins that
  // the server half stays whole at the round count Hark hit.
  it('aggregates a full 7-round fight with no cap on rounds or rows (#976)', async () => {
    const [{ id: campaign2Id }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('camp7') })
      .returning({ id: campaigns.id });
    const [{ id: character2Id }] = await db
      .insert(characters)
      .values({ userId, name: testId('hero7'), level: 3 })
      .returning({ id: characters.id });
    const [{ id: session2Id }] = await db
      .insert(gameSessions)
      .values({
        campaignId: campaign2Id,
        characterId: character2Id,
        sessionNumber: 1,
        status: 'active',
      })
      .returning({ id: gameSessions.id });
    const [{ id: encounter7Id }] = await db
      .insert(combatEncounters)
      .values({
        sessionId: session2Id,
        status: 'completed',
        currentRound: 7,
        currentTurnOrder: 0,
        version: 1,
      })
      .returning({ id: combatEncounters.id });
    const parts = await db
      .insert(combatParticipants)
      .values([
        {
          encounterId: encounter7Id,
          name: 'Hero Seven',
          participantType: 'player',
          characterId: character2Id,
          turnOrder: 0,
          isActive: true,
        },
        {
          encounterId: encounter7Id,
          name: 'Manager',
          participantType: 'monster',
          turnOrder: 1,
          isActive: true,
        },
      ])
      .returning({ id: combatParticipants.id });
    const [hero7Id, managerId] = parts.map((p) => p.id);
    for (const pid of [hero7Id, managerId]) {
      await db.insert(combatParticipantStatus).values({
        participantId: pid,
        maxHp: 30,
        currentHp: pid === managerId ? 0 : 12,
        tempHp: 0,
        isConscious: pid !== managerId,
      });
    }
    // Seven rounds of trades: the hero deals 5 a round (35 total); the manager
    // deals 3 a round for the first six rounds (18 total) before falling in round 7.
    const rows = [];
    for (let round = 1; round <= 7; round++) {
      rows.push({
        encounterId: encounter7Id,
        participantId: managerId,
        damageAmount: 5,
        damageType: 'slashing',
        sourceParticipantId: hero7Id,
        sourceDescription: 'Longsword',
        roundNumber: round,
      });
      if (round <= 6) {
        rows.push({
          encounterId: encounter7Id,
          participantId: hero7Id,
          damageAmount: 3,
          damageType: 'bludgeoning',
          sourceParticipantId: managerId,
          sourceDescription: 'Ledger slam',
          roundNumber: round,
        });
      }
    }
    await db.insert(combatDamageLog).values(rows);

    const { getCombatDamageSummary } = await import('../combat/combat-damage-summary.js');
    const summary = await getCombatDamageSummary(encounter7Id, userId);
    expect(summary.rounds).toBe(7);
    expect(summary.totalDamage).toBe(35);
    expect(summary.hits.filter((hit) => hit.side === 'player')).toHaveLength(7);
    expect(summary.hits.filter((hit) => hit.side === 'npc')).toHaveLength(6);
    expect(summary.hits.some((hit) => hit.label === 'R7' && hit.side === 'player')).toBe(true);
    const hero = summary.participants.find((p) => p.participantId === hero7Id);
    const manager = summary.participants.find((p) => p.participantId === managerId);
    expect(hero?.damageDealt).toBe(35);
    expect(hero?.damageTaken).toBe(18);
    expect(manager?.damageDealt).toBe(18);
    expect(manager?.damageTaken).toBe(35);
    expect(manager?.status).toBe('dead');
  });

  it('returns the hits in the order they happened (#2133)', async () => {
    const [{ sessionId }] = await db
      .select({ sessionId: combatEncounters.sessionId })
      .from(combatEncounters)
      .where(eq(combatEncounters.id, encounterId));
    const [{ id: fightId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'completed', currentRound: 5, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const [hero, ape] = await db
      .insert(combatParticipants)
      .values([
        { encounterId: fightId, name: 'Hero', participantType: 'player', turnOrder: 0 },
        { encounterId: fightId, name: 'Ape', participantType: 'monster', turnOrder: 1 },
      ])
      .returning({ id: combatParticipants.id });
    // One insert per hit, as the engine writes them.
    for (const [roundNumber, source, target, damageAmount] of [
      [1, ape, hero, 2],
      [2, hero, ape, 5],
      [2, ape, hero, 2],
      [3, ape, hero, 1],
      [5, hero, ape, 15],
    ] as const) {
      await db.insert(combatDamageLog).values({
        encounterId: fightId,
        participantId: target.id,
        damageAmount,
        damageType: 'slashing',
        sourceParticipantId: source.id,
        roundNumber,
      });
    }

    const { getCombatDamageSummary } = await import('../combat/combat-damage-summary.js');
    const summary = await getCombatDamageSummary(fightId, userId);
    expect(summary.hits.map((hit) => [hit.label, hit.side, hit.damage])).toEqual([
      ['R1', 'npc', 2],
      ['R2', 'player', 5],
      ['R2', 'npc', 2],
      ['R3', 'npc', 1],
      ['R5', 'player', 15],
    ]);
    expect(summary.totalDamage).toBe(20);
  });
});
