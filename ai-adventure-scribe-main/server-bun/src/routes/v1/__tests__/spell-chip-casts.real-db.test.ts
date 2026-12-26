/**
 * #1227: a save, auto-hit or area spell chip commits to the engine with the chip's slot and
 * target. These are the exact bodies the ActionBar sends (shared fixture, asserted on the client
 * in use-combat-legal-actions.spell-chips.test.tsx), posted through the real routes against a
 * real database:
 *
 * - Burning Hands upcast with a 2nd-level slot (1st-level slots spent): the Cast menu offers the
 *   chip aimed at the creature, the area route resolves the cone at its cell, a 2nd-level slot
 *   is spent, and the engine's damage row matches the result.
 * - Magic Missile at 1st level through the intent route: a 1st-level slot is spent and the
 *   engine resolves the three darts (3d4 + 3) with no player die.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL — see services/__tests__/fixtures/real-db.ts.
 */
import { afterAll, expect, mock, test } from 'bun:test';
import { and, eq } from 'drizzle-orm';

import {
  campaigns,
  characters,
  characterSpellSlots,
  characterStats,
  combatDamageLog,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  gameSessions,
  tacticalMaps,
} from '../../../../../db/schema/index';
import {
  burningHandsChipAoECast,
  magicMissileChipIntent,
} from '../../../../../shared/test-fixtures/spell-chip-casts';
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

const USER_PREFIX = 'spell-chip-casts-user-';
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

if (!hasRealDb) {
  console.warn('[spell-chip-casts] SKIPPED: set TEST_DATABASE_URL to run these.');
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describeWithDb('save, auto-hit and area spell chips through the real routes (#1227)', () => {
  const app = hasRealDb
    ? createRequestPipelineApp().use(tacticalMapRoutes).use(combatRoutes)
    : (null as never);
  const seeded: Array<{ campaignId: string; characterId: string; sessionId: string }> = [];

  const call = async (method: string, path: string, body?: unknown) => {
    const response = await app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: { authorization: `Bearer ${userId}`, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    return { status: response.status, json: (await response.json()) as Json };
  };

  /** An L3 Wizard holding the turn against one Rubble Sentinel two cells away on a board. */
  const seedWizardFight = async () => {
    const db = realDb();
    const [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('1227-camp') })
      .returning({ id: campaigns.id });
    const [{ id: characterId }] = await db
      .insert(characters)
      .values({
        userId,
        campaignId,
        name: 'Adda',
        class: 'Wizard',
        level: 3,
        preparedSpells: 'Burning Hands, Magic Missile',
      })
      .returning({ id: characters.id });
    await db.insert(characterStats).values({
      characterId,
      intelligence: 16,
      currentHitPoints: 20,
      maxHitPoints: 20,
      armorClass: 12,
      speed: 30,
    });
    await db.insert(characterSpellSlots).values([
      { characterId, spellLevel: 1, totalSlots: 4, usedSlots: 0 },
      { characterId, spellLevel: 2, totalSlots: 2, usedSlots: 0 },
    ]);
    const [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    seeded.push({ campaignId, characterId, sessionId });
    const [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const participants = await db
      .insert(combatParticipants)
      .values([
        {
          encounterId,
          characterId,
          name: 'Adda',
          participantType: 'player',
          turnOrder: 0,
          initiative: 20,
          armorClass: 12,
          maxHp: 20,
          speed: 30,
        },
        {
          encounterId,
          name: 'Rubble Sentinel',
          participantType: 'monster',
          turnOrder: 1,
          initiative: 10,
          armorClass: 11,
          maxHp: 60,
          speed: 30,
        },
      ])
      .returning({ id: combatParticipants.id, turnOrder: combatParticipants.turnOrder });
    const wizardId = participants.find((row) => row.turnOrder === 0)!.id;
    const sentinelId = participants.find((row) => row.turnOrder === 1)!.id;
    await db.insert(combatParticipantStatus).values([
      { participantId: wizardId, currentHp: 20, maxHp: 20, isConscious: true },
      { participantId: sentinelId, currentHp: 60, maxHp: 60, isConscious: true },
    ]);
    const mapId = crypto.randomUUID();
    const state: TacticalMap = {
      id: mapId,
      sessionId,
      width: 12,
      height: 10,
      round: 1,
      sceneDescription: 'A collapsed quarry',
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
          id: wizardId,
          slug: 'adda',
          x: 3,
          y: 3,
          size: 'medium',
          type: 'pc',
          speedFeet: 30,
          movementRemaining: 30,
        },
        {
          id: sentinelId,
          slug: 'rubble-sentinel',
          x: 5,
          y: 3,
          size: 'medium',
          type: 'monster',
          speedFeet: 30,
          movementRemaining: 30,
        },
      ],
      pendingDmCorrection: '',
      pendingDmFacts: [],
      pendingDmFactActions: [],
      dmSilentTurns: 0,
    };
    await db.insert(tacticalMaps).values({ id: mapId, sessionId, state, active: true });
    return { characterId, sessionId, encounterId, wizardId, sentinelId };
  };

  const usedSlotsOf = async (characterId: string, spellLevel: number) => {
    const [row] = await realDb()
      .select({ usedSlots: characterSpellSlots.usedSlots })
      .from(characterSpellSlots)
      .where(
        and(
          eq(characterSpellSlots.characterId, characterId),
          eq(characterSpellSlots.spellLevel, spellLevel),
        ),
      );
    return row.usedSlots;
  };

  const damageRowsFor = (encounterId: string, participantId: string) =>
    realDb()
      .select({ damageAmount: combatDamageLog.damageAmount })
      .from(combatDamageLog)
      .where(
        and(
          eq(combatDamageLog.encounterId, encounterId),
          eq(combatDamageLog.participantId, participantId),
        ),
      );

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

  test('Burning Hands from the chip, upcast at 2nd level: aimed at the creature, an L2 slot spent', async () => {
    const { characterId, encounterId, wizardId, sentinelId } = await seedWizardFight();
    await realDb()
      .update(characterSpellSlots)
      .set({ usedSlots: 4 })
      .where(
        and(
          eq(characterSpellSlots.characterId, characterId),
          eq(characterSpellSlots.spellLevel, 1),
        ),
      );

    // The Cast menu offers the chip with the slot it spends and the creature it aims at.
    const legal = await call('GET', `/v1/combat/${encounterId}/legal-actions`);
    expect(legal.status).toBe(200);
    expect(legal.json.actions).toContainEqual({
      type: 'spell',
      label: 'Cast Burning Hands (2nd-level slot)',
      spellId: 'burning-hands',
      slotLevel: 2,
      slotsLeft: 2,
      targetIds: [sentinelId],
    });

    // The exact body the ActionBar posts, aimed at the Rubble Sentinel's cell.
    const cast = await call(
      'POST',
      `/v1/sessions/${seeded.at(-1)!.sessionId}/tactical-map/aoe-cast`,
      burningHandsChipAoECast(wizardId, { x: 5, y: 3 }),
    );
    expect(cast.status, JSON.stringify(cast.json)).toBe(200);
    expect(await usedSlotsOf(characterId, 2)).toBe(1);
    expect(await usedSlotsOf(characterId, 1)).toBe(4);
    const outcome = (cast.json.result.results as Json[])[0];
    expect(outcome.spellName).toBe('Burning Hands');
    // 4d6 from a 2nd-level slot, halved (rounded down) on a successful save.
    expect(outcome.damage).toBeGreaterThanOrEqual(4);
    expect(outcome.damage).toBeLessThanOrEqual(24);
    expect(outcome.finalDamage).toBe(
      outcome.saved ? Math.floor((outcome.damage as number) / 2) : outcome.damage,
    );
    // The engine's own row matches the result it returned.
    expect(cast.json.delta.targets).toContainEqual(
      expect.objectContaining({ entityId: sentinelId, finalDamage: outcome.finalDamage }),
    );
    const rows = await damageRowsFor(encounterId, sentinelId);
    expect(rows.map((row) => row.damageAmount)).toEqual(
      outcome.finalDamage > 0 ? [outcome.finalDamage] : [],
    );
  });

  // #2262: the cone took in every square beyond its length, so one creature across the board
  // refused the cast ("out of its 15-foot reach"), and one in the corner behind the wizard burned.
  test.each([
    { where: '40 ft away', x: 11, y: 3 },
    { where: 'in the corner behind her', x: 0, y: 0 },
  ])('Burning Hands leaves a creature $where alone (#2262)', async ({ x, y }) => {
    const { characterId, sessionId, encounterId, wizardId, sentinelId } = await seedWizardFight();
    const db = realDb();
    const [{ id: otherId }] = await db
      .insert(combatParticipants)
      .values({
        encounterId,
        name: 'Quarry Rat',
        participantType: 'monster',
        turnOrder: 2,
        initiative: 5,
        armorClass: 10,
        maxHp: 60,
        speed: 30,
      })
      .returning({ id: combatParticipants.id });
    await db
      .insert(combatParticipantStatus)
      .values({ participantId: otherId, currentHp: 60, maxHp: 60, isConscious: true });
    const [{ state }] = await db
      .select({ state: tacticalMaps.state })
      .from(tacticalMaps)
      .where(eq(tacticalMaps.sessionId, sessionId));
    const map = state as TacticalMap;
    map.entities.push({ ...map.entities[1], id: otherId, slug: 'quarry-rat', x, y });
    await db.update(tacticalMaps).set({ state: map }).where(eq(tacticalMaps.sessionId, sessionId));

    const cast = await call(
      'POST',
      `/v1/sessions/${sessionId}/tactical-map/aoe-cast`,
      burningHandsChipAoECast(wizardId, { x: 5, y: 3 }),
    );
    expect(cast.status, JSON.stringify(cast.json)).toBe(200);
    expect((cast.json.delta.targets as Json[]).map((target) => target.entityId)).toEqual([
      sentinelId,
    ]);
    // The squares the board draws are the squares the engine burned.
    expect(cast.json.delta.geometry.cells).toContainEqual({ x: 5, y: 3 });
    expect(cast.json.delta.geometry.cells).not.toContainEqual({ x, y });
    expect(await damageRowsFor(encounterId, otherId)).toEqual([]);
    expect(await usedSlotsOf(characterId, 2)).toBe(1);
  });

  // #2262: one creature behind a wall refused the whole cast ("you cannot see Quarry Rat").
  test.each([
    { wall: { x: 5, y: 2 }, hit: 'the one in the open', status: 200, slots: 1 },
    { wall: { x: 4, y: 3 }, hit: 'nobody', status: 422, slots: 0 },
  ])('Burning Hands past a wall at $wall.x,$wall.y hits $hit (#2262)', async (row) => {
    const { characterId, sessionId, encounterId, wizardId, sentinelId } = await seedWizardFight();
    const db = realDb();
    const [{ id: ratId }] = await db
      .insert(combatParticipants)
      .values({
        encounterId,
        name: 'Quarry Rat',
        participantType: 'monster',
        turnOrder: 2,
        initiative: 5,
        armorClass: 10,
        maxHp: 60,
        speed: 30,
      })
      .returning({ id: combatParticipants.id });
    await db
      .insert(combatParticipantStatus)
      .values({ participantId: ratId, currentHp: 60, maxHp: 60, isConscious: true });
    const [{ state }] = await db
      .select({ state: tacticalMaps.state })
      .from(tacticalMaps)
      .where(eq(tacticalMaps.sessionId, sessionId));
    const map = state as TacticalMap;
    map.entities.push({ ...map.entities[1], id: ratId, slug: 'quarry-rat', x: 6, y: 2 });
    map.cells[row.wall.y][row.wall.x] = {
      terrain: 'wall',
      blocksMovement: true,
      blocksSight: true,
      cover: 3,
      elevation: 0,
    };
    await db.update(tacticalMaps).set({ state: map }).where(eq(tacticalMaps.sessionId, sessionId));

    const cast = await call(
      'POST',
      `/v1/sessions/${sessionId}/tactical-map/aoe-cast`,
      burningHandsChipAoECast(wizardId, { x: 5, y: 3 }),
    );
    expect(cast.status, JSON.stringify(cast.json)).toBe(row.status);
    expect(await damageRowsFor(encounterId, ratId)).toEqual([]);
    expect(await usedSlotsOf(characterId, 2)).toBe(row.slots);
    if (row.status === 200)
      expect((cast.json.delta.targets as Json[]).map((target) => target.entityId)).toEqual([
        sentinelId,
      ]);
    else
      expect(cast.json.error).toBe(
        'a wall stops the 15-foot cone before it reaches a creature — move to where nothing stands between you and cast it again; no slot was spent',
      );
  });

  test('Magic Missile from the chip at 1st level: an L1 slot spent, three darts resolved by the engine', async () => {
    const { characterId, encounterId, wizardId, sentinelId } = await seedWizardFight();

    const cast = await call('POST', `/v1/combat/${encounterId}/intent`, {
      source: 'dm',
      intent: magicMissileChipIntent(wizardId, sentinelId),
      dmStartedAt: 1730000000000,
      origin: 'action_bar',
    });
    expect(cast.status, JSON.stringify(cast.json)).toBe(200);
    expect(await usedSlotsOf(characterId, 1)).toBe(1);
    expect(await usedSlotsOf(characterId, 2)).toBe(0);
    const outcome = (cast.json.result.results as Json[])[0];
    // Three darts at 1st level, all on the one target: 3d4 + 3.
    expect(outcome.finalDamage).toBeGreaterThanOrEqual(6);
    expect(outcome.finalDamage).toBeLessThanOrEqual(15);
    const rows = await damageRowsFor(encounterId, sentinelId);
    expect(rows.map((row) => row.damageAmount)).toEqual([outcome.finalDamage]);
  });

  test('a typed Burning Hands retry in the same turn spends one slot and adds no duplicate engine fact', async () => {
    const { characterId, sessionId, encounterId, wizardId, sentinelId } = await seedWizardFight();
    const body = {
      ...burningHandsChipAoECast(wizardId, { x: 5, y: 3 }),
      slotLevel: 1,
      actionOrigin: 'typed',
    };
    setRngSeed(1287);
    try {
      const first = await call('POST', `/v1/sessions/${sessionId}/tactical-map/aoe-cast`, body);
      expect(first.status, JSON.stringify(first.json)).toBe(200);
      expect(await usedSlotsOf(characterId, 1)).toBe(1);
      expect(await damageRowsFor(encounterId, sentinelId)).toHaveLength(1);
      const [before] = await realDb()
        .select()
        .from(tacticalMaps)
        .where(eq(tacticalMaps.sessionId, sessionId));
      expect(
        ((before.state as TacticalMap).pendingDmFacts ?? []).filter((fact) =>
          fact.includes('cast Burning Hands'),
        ),
      ).toHaveLength(1);
      const retry = await call('POST', `/v1/sessions/${sessionId}/tactical-map/aoe-cast`, body);
      expect(retry.status).not.toBe(200);
      expect(JSON.stringify(retry.json)).toContain('Action already used');
      expect(await usedSlotsOf(characterId, 1)).toBe(1);
      expect(await damageRowsFor(encounterId, sentinelId)).toHaveLength(1);
      const [after] = await realDb()
        .select()
        .from(tacticalMaps)
        .where(eq(tacticalMaps.sessionId, sessionId));
      expect((after.state as TacticalMap).pendingDmFacts).toEqual(
        (before.state as TacticalMap).pendingDmFacts,
      );
      const other = await call('POST', `/v1/combat/${encounterId}/intent`, {
        source: 'dm',
        intent: magicMissileChipIntent(wizardId, sentinelId),
        origin: 'typed',
      });
      expect(other.status).not.toBe(200);
      const [afterOther] = await realDb()
        .select()
        .from(tacticalMaps)
        .where(eq(tacticalMaps.sessionId, sessionId));
      expect(
        ((afterOther.state as TacticalMap).pendingDmFacts ?? []).some(
          (fact) => fact.includes('Magic Missile') && fact.includes('refused'),
        ),
      ).toBe(true);
      expect(await usedSlotsOf(characterId, 1)).toBe(1);
    } finally {
      setRngSeed(undefined);
    }
  });

  test('parallel typed Burning Hands submissions resolve once without a refusal fact', async () => {
    const { characterId, sessionId, encounterId, wizardId, sentinelId } = await seedWizardFight();
    const body = {
      ...burningHandsChipAoECast(wizardId, { x: 5, y: 3 }),
      slotLevel: 1,
      actionOrigin: 'typed',
    };
    setRngSeed(1288);
    try {
      const results = await Promise.all([
        call('POST', `/v1/sessions/${sessionId}/tactical-map/aoe-cast`, body),
        call('POST', `/v1/sessions/${sessionId}/tactical-map/aoe-cast`, body),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual([200, 422]);
      expect(await usedSlotsOf(characterId, 1)).toBe(1);
      expect(await damageRowsFor(encounterId, sentinelId)).toHaveLength(1);
      const [row] = await realDb()
        .select()
        .from(tacticalMaps)
        .where(eq(tacticalMaps.sessionId, sessionId));
      const facts = (row.state as TacticalMap).pendingDmFacts ?? [];
      expect(facts.filter((fact) => fact.includes('cast Burning Hands'))).toHaveLength(1);
      expect(
        facts.filter((fact) => fact.includes('Burning Hands') && fact.includes('refused')),
      ).toHaveLength(0);
    } finally {
      setRngSeed(undefined);
    }
  });

  test('an extra action retains the first resolved cast marker for the same turn', async () => {
    const { characterId, sessionId, encounterId, wizardId, sentinelId } = await seedWizardFight();
    const body = {
      ...burningHandsChipAoECast(wizardId, { x: 5, y: 3 }),
      slotLevel: 1,
      actionOrigin: 'typed',
    };
    setRngSeed(1289);
    try {
      expect(
        (await call('POST', `/v1/sessions/${sessionId}/tactical-map/aoe-cast`, body)).status,
      ).toBe(200);
      // Model the extra-action resource being made available; this test concerns the marker,
      // not the independently tested Action Surge feature.
      await realDb()
        .update(combatParticipants)
        .set({ actionUsed: false })
        .where(eq(combatParticipants.id, wizardId));
      const second = await call('POST', `/v1/combat/${encounterId}/intent`, {
        source: 'dm',
        intent: magicMissileChipIntent(wizardId, sentinelId),
        origin: 'typed',
      });
      expect(second.status, JSON.stringify(second.json)).toBe(200);
      const [before] = await realDb()
        .select()
        .from(tacticalMaps)
        .where(eq(tacticalMaps.sessionId, sessionId));
      expect((before.state as TacticalMap).resolvedPlayerSpells).toHaveLength(2);
      expect(
        (await call('POST', `/v1/sessions/${sessionId}/tactical-map/aoe-cast`, body)).status,
      ).toBe(422);
      const [after] = await realDb()
        .select()
        .from(tacticalMaps)
        .where(eq(tacticalMaps.sessionId, sessionId));
      expect((after.state as TacticalMap).pendingDmFacts).toEqual(
        (before.state as TacticalMap).pendingDmFacts,
      );
      expect(await usedSlotsOf(characterId, 1)).toBe(2);
    } finally {
      setRngSeed(undefined);
    }
  });
});
