/**
 * #2359: a hero who is at 0 hit points when a fight starts comes into it as he is.
 *
 * The body the client sends (`headlessEntryEnterBody`) goes through the real entry route, seating,
 * board and intent gateway, against a real database. Only sign-in and the websocket publication
 * are replaced, and the creatures' first turns are held back so that the seat itself can be read.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import { and, eq } from 'drizzle-orm';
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
  characterEquipment,
  characterStats,
  characters,
  combatEncounters,
  combatParticipantStatus,
  combatParticipants,
  gameSessions,
} from '../../../../db/schema/index';
import {
  headlessEntryEnterBody,
  headlessEntryPending,
} from '../../../../shared/test-fixtures/combat-entry-headless';

process.env.PORT ??= '8894';
process.env.CORS_ORIGIN ??= 'http://localhost:8891';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';

const { createCombatEntryRoutes } = await importWithRealDb(
  () => import('../../routes/v1/combat/entry.js'),
);
const { combatEntryGateDeps } = await importWithRealDb(
  () => import('../combat/combat-entry-gate-deps.js'),
);
const { executeCombatIntent } = await importWithRealDb(
  () => import('../combat/combat-intent-service.js'),
);
const { CombatEncounterService } = await importWithRealDb(
  () => import('../combat/combat-encounter-service.js'),
);
const { readPendingCombatEntry, rememberDeliveredCombatEntry } = await importWithRealDb(
  () => import('../combat/pending-combat-entry.js'),
);

type Vitals = Partial<typeof characterStats.$inferInsert>;

interface EnterPayload {
  encounter?: { id: string };
  currentParticipant?: { characterId: string | null };
  first_action?: unknown;
  error?: string;
  details?: unknown;
}

describeWithDb('a hero at 0 hit points is seated as he is (#2359)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const userId = testId('seated-dying-user');
  let campaignId = '';
  let characterId = '';
  let sessionId = '';

  beforeAll(async () => {
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('seated-dying') })
      .returning({ id: campaigns.id });
    [{ id: characterId }] = await db
      .insert(characters)
      .values({ userId, campaignId, name: 'Rook', class: 'Fighter', level: 1 })
      .returning({ id: characters.id });
    // Dexterity 18 and a rolled 20 put the hero first in the order, whatever the creature rolls.
    await db.insert(characterStats).values({
      characterId,
      strength: 14,
      dexterity: 18,
      armorClass: 14,
      maxHitPoints: 12,
      currentHitPoints: 12,
      speed: 30,
    });
    await db
      .insert(characterEquipment)
      .values({ characterId, itemName: 'Longsword', itemType: 'weapon', equipped: true });
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
  });

  beforeEach(async () => {
    await db.delete(combatEncounters).where(eq(combatEncounters.sessionId, sessionId));
    await db.update(gameSessions).set({ status: 'active' }).where(eq(gameSessions.id, sessionId));
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    await db.delete(gameSessions).where(eq(gameSessions.id, sessionId));
    await db.delete(characters).where(eq(characters.id, characterId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  const heroIs = (vitals: Vitals) =>
    db.update(characterStats).set(vitals).where(eq(characterStats.characterId, characterId));

  const heroOnTheSheet = async () => {
    const [row] = await db
      .select({
        hp: characterStats.currentHitPoints,
        state: characterStats.vitalState,
        successes: characterStats.deathSavesSuccesses,
        failures: characterStats.deathSavesFailures,
      })
      .from(characterStats)
      .where(eq(characterStats.characterId, characterId));
    return row;
  };

  const heroInTheFight = async (encounterId: string) => {
    const [row] = await db
      .select({
        id: combatParticipants.id,
        hp: combatParticipantStatus.currentHp,
        conscious: combatParticipantStatus.isConscious,
        successes: combatParticipantStatus.deathSavesSuccesses,
        failures: combatParticipantStatus.deathSavesFailures,
      })
      .from(combatParticipants)
      .innerJoin(
        combatParticipantStatus,
        eq(combatParticipantStatus.participantId, combatParticipants.id),
      )
      .where(
        and(
          eq(combatParticipants.encounterId, encounterId),
          eq(combatParticipants.characterId, characterId),
        ),
      );
    return row;
  };

  const enter = async (): Promise<{ status: number; body: EnterPayload }> => {
    const app = new Elysia().use(
      createCombatEntryRoutes({
        authenticateRequest: (async () => ({
          user: { userId, email: 'seated-dying@example.test', plan: 'free' },
          error: null,
        })) as never,
        combatEntryGateDeps: { ...combatEntryGateDeps, publishCombatState: async () => undefined },
        runNpcTurns: async () => null,
      }),
    );
    const response = await app.handle(
      new Request(`http://localhost/sessions/${sessionId}/enter`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...headlessEntryEnterBody,
          player: { ...headlessEntryEnterBody.player, characterId },
          playerInitiativeRoll: 20,
        }),
      }),
    );
    return { status: response.status, body: (await response.json()) as EnterPayload };
  };

  test('dying: his first turn is a death save, and the tally goes on and is written back', async () => {
    await heroIs({
      currentHitPoints: 0,
      isConscious: false,
      vitalState: 'dying',
      deathSavesSuccesses: 1,
      deathSavesFailures: 1,
    });

    const { status, body } = await enter();
    expect(status).toBe(201);
    const encounterId = body.encounter!.id;
    const seat = await heroInTheFight(encounterId);
    expect(seat).toMatchObject({ hp: 0, conscious: false, successes: 1, failures: 1 });
    // The attack he declared before he fell is not offered: he cannot make it.
    expect(body.first_action).toBeUndefined();

    const state = await CombatEncounterService.getCombatState(encounterId, userId);
    expect(state.currentParticipant).toMatchObject({ characterId, vitalState: 'dying' });
    await expect(
      executeCombatIntent(encounterId, { type: 'end_turn', actorId: seat.id }, userId, 'player'),
    ).rejects.toThrow('a death saving throw is owed');

    await executeCombatIntent(
      encounterId,
      { type: 'death_save', actorId: seat.id, d20: 12 },
      userId,
      'player',
    );
    expect(await heroInTheFight(encounterId)).toMatchObject({ successes: 2, failures: 1 });
    expect(await heroOnTheSheet()).toEqual({ hp: 0, state: 'dying', successes: 2, failures: 1 });
  });

  test('dying with two failures: the next one kills him', async () => {
    await heroIs({
      currentHitPoints: 0,
      isConscious: false,
      vitalState: 'dying',
      deathSavesSuccesses: 0,
      deathSavesFailures: 2,
    });

    const { body } = await enter();
    const encounterId = body.encounter!.id;
    const seat = await heroInTheFight(encounterId);
    await executeCombatIntent(
      encounterId,
      { type: 'death_save', actorId: seat.id, d20: 5 },
      userId,
      'player',
    );

    expect((await heroOnTheSheet()).state).toBe('dead');
    const [encounter] = await db
      .select({ status: combatEncounters.status, reason: combatEncounters.endedReason })
      .from(combatEncounters)
      .where(eq(combatEncounters.id, encounterId));
    expect(encounter).toEqual({ status: 'completed', reason: 'party_defeated' });
    await heroIs({ diedAt: null });
  });

  test('stable: he is unconscious and stable, and the fight opens on the next in the order', async () => {
    await heroIs({
      currentHitPoints: 0,
      isConscious: false,
      vitalState: 'stabilized',
      deathSavesSuccesses: 3,
      deathSavesFailures: 1,
    });

    const { status, body } = await enter();
    expect(status).toBe(201);
    const encounterId = body.encounter!.id;
    expect(await heroInTheFight(encounterId)).toMatchObject({
      hp: 0,
      conscious: false,
      successes: 3,
      failures: 0,
    });
    expect(body.currentParticipant?.characterId).toBeNull();
    const state = await CombatEncounterService.getCombatState(encounterId, userId);
    expect(state.participants.find((one) => one.characterId === characterId)).toMatchObject({
      vitalState: 'stabilized',
    });
    expect(state.currentParticipant?.characterId).toBeNull();
  });

  test('dead: the start is refused with a reason, no fight is made and the offer is gone', async () => {
    await heroIs({
      currentHitPoints: 0,
      isConscious: false,
      vitalState: 'dead',
      deathSavesSuccesses: 0,
      deathSavesFailures: 3,
    });
    await rememberDeliveredCombatEntry(
      sessionId,
      userId,
      JSON.stringify({ text: '', combat_entry_pending: headlessEntryPending }),
    );
    expect(await readPendingCombatEntry(sessionId, userId)).not.toBeNull();

    const { status, body } = await enter();

    expect(status).toBe(422);
    expect(body).toEqual({
      error: 'Your hero is dead and cannot fight.',
      details: { reason: 'hero_dead' },
    });
    expect(
      await db.select().from(combatEncounters).where(eq(combatEncounters.sessionId, sessionId)),
    ).toEqual([]);
    expect(await readPendingCombatEntry(sessionId, userId)).toBeNull();
  });

  test('on his feet: awake, no tally, and his declared attack comes first', async () => {
    await heroIs({
      currentHitPoints: 7,
      isConscious: true,
      vitalState: 'standing',
      deathSavesSuccesses: 0,
      deathSavesFailures: 0,
    });

    const { body } = await enter();
    expect(await heroInTheFight(body.encounter!.id)).toMatchObject({
      hp: 7,
      conscious: true,
      successes: 0,
      failures: 0,
    });
    expect(body.currentParticipant?.characterId).toBe(characterId);
    expect(body.first_action).toBeDefined();
  });
});
