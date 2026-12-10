/* eslint-disable max-lines -- one fixture chain (campaign -> paladin -> session -> encounter ->
   participants -> slots) shared by every assertion; splitting it would build the encounter twice. */
/**
 * Divine Smite on a melee hit (#1362, 2014 PHB p.85), against a real Postgres.
 *
 * The attack resolver is the production code: the slot is spent through SpellSlotsService, the
 * Smite damage is rolled and written to the target's HP, and a refusal releases the action
 * claim. A mocked `db` cannot show the slot row or the HP row, so this suite runs against the
 * scratch database. Requires TEST_DATABASE_URL or DATABASE_URL -- see fixtures/real-db.ts.
 *
 * The target's AC selects the intended hit/miss path, with bounded retries. The damage-bound
 * cases seed the engine's dice to exercise both normal and critical hits deterministically.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, mock } from 'bun:test';
import { and, eq } from 'drizzle-orm';

import { closeRealDb, describeWithDb, hasRealDb, realDb, testId } from './fixtures/real-db.js';
import {
  campaigns,
  characterSpellSlots,
  characterStats,
  characters,
  combatEncounters,
  combatParticipantStatus,
  combatParticipants,
  gameSessions,
  inventoryItems,
} from '../../../../db/schema/index';
import { divineSmiteAttackBody } from '../../../../shared/test-fixtures/divine-smite-attack-intent';
import { postHitSmiteAttack, postHitSmiteBody, postHitSmiteDecision } from '../../../../shared/test-fixtures/post-hit-smite-intent';
import { setRngSeed } from '../../lib/rng.js';
import { describeResolvedAttack } from '../combat/attack-narration.js';

const userId = testId('smite-user');
mock.module('../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) =>
    request.headers.get('authorization') === `Bearer ${userId}`
      ? { user: { userId, email: 'smite@example.test', plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' },
}));

const app = hasRealDb
  ? (await import('../../http-pipeline.js'))
      .createRequestPipelineApp()
      .use((await import('../../routes/v1/combat/index.js')).combatRoutes)
  : undefined;

const combatAttackService = hasRealDb
  ? (await import('../combat/combat-attack-service.js')).combatAttackService
  : undefined;

if (!hasRealDb) {
  console.warn('[divine-smite] SKIPPED: set TEST_DATABASE_URL to a scratch Postgres to run these.');
}

const UNMISSABLE_AC = 1;
const UNHITTABLE_AC = 99;
const MAX_ATTEMPTS = 40;
const ORC_START_HP = 500;

describeWithDb('Divine Smite on a melee hit (#1362)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  afterEach(() => setRngSeed(undefined));

  let campaignId: string;
  let characterId: string;
  let sessionId: string;
  let encounterId: string;
  let paladinId: string;
  let orcId: string;

  beforeAll(async () => {
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('smite-camp') })
      .returning({ id: campaigns.id });

    // Paladin 5, STR 16, a Longsword in hand: a melee weapon attack with a Smite to spend.
    [{ id: characterId }] = await db
      .insert(characters)
      .values({
        userId,
        campaignId,
        name: testId('paladin'),
        level: 5,
        class: 'Paladin',
      })
      .returning({ id: characters.id });

    await db.insert(characterStats).values({
      characterId,
      strength: 16,
      charisma: 14,
      armorClass: 16,
      maxHitPoints: 40,
      currentHitPoints: 40,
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

    const inserted = await db
      .insert(combatParticipants)
      .values([
        {
          encounterId,
          characterId,
          name: 'The Paladin',
          participantType: 'player',
          turnOrder: 0,
          initiative: 20,
          armorClass: 16,
          maxHp: 40,
          speed: 30,
        },
        {
          encounterId,
          name: 'Orc',
          participantType: 'monster',
          turnOrder: 1,
          initiative: 10,
          armorClass: UNMISSABLE_AC,
          maxHp: ORC_START_HP,
          speed: 30,
        },
      ])
      .returning({ id: combatParticipants.id, turnOrder: combatParticipants.turnOrder });

    paladinId = inserted.find((row) => row.turnOrder === 0)!.id;
    orcId = inserted.find((row) => row.turnOrder === 1)!.id;

    await db.insert(combatParticipantStatus).values([
      { participantId: paladinId, currentHp: 40, maxHp: 40, isConscious: true },
      { participantId: orcId, currentHp: ORC_START_HP, maxHp: ORC_START_HP, isConscious: true },
    ]);
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    await db.delete(characterSpellSlots).where(eq(characterSpellSlots.characterId, characterId));
    await db.delete(combatParticipants).where(eq(combatParticipants.encounterId, encounterId));
    await db.delete(combatEncounters).where(eq(combatEncounters.id, encounterId));
    await db.delete(gameSessions).where(eq(gameSessions.id, sessionId));
    await db.delete(characters).where(eq(characters.id, characterId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  /** Fresh slots, a fresh orc, and the paladin's class restored before every case. */
  beforeEach(async () => {
    if (!hasRealDb) return;
    await db.update(characters).set({ class: 'Paladin' }).where(eq(characters.id, characterId));
    await db.delete(characterSpellSlots).where(eq(characterSpellSlots.characterId, characterId));
    await db.insert(characterSpellSlots).values({
      characterId,
      spellLevel: 1,
      totalSlots: 2,
      usedSlots: 0,
    });
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: ORC_START_HP, isConscious: true })
      .where(eq(combatParticipantStatus.participantId, orcId));
    await db
      .update(combatParticipants)
      .set({ armorClass: UNMISSABLE_AC, creatureType: null })
      .where(eq(combatParticipants.id, orcId));
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: 40, isConscious: true })
      .where(eq(combatParticipantStatus.participantId, paladinId));
  });

  /** Hands the turn to the paladin, refunds the action, and returns the version to claim. */
  const giveTurnToPaladin = async (): Promise<number> => {
    await db
      .update(combatParticipants)
      .set({ actionUsed: false, bonusActionUsed: false })
      .where(eq(combatParticipants.encounterId, encounterId));
    const [encounter] = await db
      .update(combatEncounters)
      .set({ currentTurnOrder: 0, updatedAt: new Date() })
      .where(eq(combatEncounters.id, encounterId))
      .returning({ version: combatEncounters.version });
    return encounter.version;
  };

  // Reads one slot level. The check derives the paladin's other slot levels from class
  // progression, so a read without a level filter can return a level 2 row.
  const usedSlots = async (spellLevel = 1): Promise<number> => {
    const [row] = await db
      .select({ usedSlots: characterSpellSlots.usedSlots })
      .from(characterSpellSlots)
      .where(
        and(
          eq(characterSpellSlots.characterId, characterId),
          eq(characterSpellSlots.spellLevel, spellLevel),
        ),
      );
    return row?.usedSlots ?? 0;
  };

  const orcHp = async (): Promise<number> => {
    const [row] = await db
      .select({ currentHp: combatParticipantStatus.currentHp })
      .from(combatParticipantStatus)
      .where(eq(combatParticipantStatus.participantId, orcId));
    return row.currentHp;
  };

  const attack = (expectedVersion: number, divineSmiteSlotLevel?: number) =>
    combatAttackService!.resolveAttack(
      encounterId,
      {
        attackerId: paladinId,
        targetId: orcId,
        expectedVersion,
        attackType: 'melee',
        ...(divineSmiteSlotLevel !== undefined ? { divineSmiteSlotLevel } : {}),
      },
      userId,
    );

  const postSmite = async () => {
    const body = divineSmiteAttackBody(await giveTurnToPaladin());
    return app!.handle(
      new Request(`http://localhost/v1/combat/${encounterId}/intent`, {
        method: 'POST',
        headers: { authorization: `Bearer ${userId}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          ...body,
          intent: { ...body.intent, actorId: paladinId, targetId: orcId, d20: 19 },
        }),
      }),
    );
  };

  it.each(['Monk', 'Barbarian'])('preserves stronger %s Unarmored Defense in stored AC', async (className) => {
    const [stats] = await db.select().from(characterStats).where(eq(characterStats.characterId, characterId));
    try {
      await db.update(characters).set({ class: className }).where(eq(characters.id, characterId));
      await db.update(characterStats).set({ dexterity: 14, constitution: 20, wisdom: 20, armorClass: 17 })
        .where(eq(characterStats.characterId, characterId));
      const { applyMageArmor, recomputeStoredArmorClass } = await import('../character/character-armor-class.js');
      expect(await applyMageArmor(characterId)).toBe(true);
      expect(await recomputeStoredArmorClass(characterId)).toMatchObject({ armorClass: 17 });
    } finally {
      const { endMageArmorOnLongRest } = await import('../character/character-armor-class.js');
      await endMageArmorOnLongRest(characterId);
      await db.update(characters).set({ class: 'Paladin' }).where(eq(characters.id, characterId));
      await db.update(characterStats).set({
        dexterity: stats.dexterity, constitution: stats.constitution, wisdom: stats.wisdom, armorClass: stats.armorClass,
      }).where(eq(characterStats.characterId, characterId));
      await db.update(combatParticipants).set({ armorClass: stats.armorClass })
        .where(eq(combatParticipants.id, paladinId));
    }
  });

  it.each([false, true])('#1930: combat Mage Armor with armor equipped=%s', async (armored) => {
    await giveTurnToPaladin();
    const [original] = await db.select().from(characters).where(eq(characters.id, characterId));
    const [stats] = await db.select().from(characterStats).where(eq(characterStats.characterId, characterId));
    const [seated] = await db.select().from(combatParticipants).where(eq(combatParticipants.id, paladinId));
    let armorId: string | undefined;
    try {
      await db.update(characters).set({
        class: 'Wizard', knownSpells: 'Mage Armor', preparedSpells: 'Mage Armor',
      }).where(eq(characters.id, characterId));
      await db.update(characterStats).set({ dexterity: 14, armorClass: armored ? 12 : 15 })
        .where(eq(characterStats.characterId, characterId));
      await db.update(combatParticipants).set({ armorClass: 12 })
        .where(eq(combatParticipants.id, paladinId));
      if (armored) {
        const [armor] = await db.insert(inventoryItems).values({
          characterId, itemType: 'armor', name: 'Leather Armor', isEquipped: true,
        }).returning({ id: inventoryItems.id });
        armorId = armor.id;
      }
      const response = await app!.handle(
        new Request(`http://localhost/v1/combat/${encounterId}/intent`, {
          method: 'POST',
          headers: { authorization: `Bearer ${userId}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            source: 'dm',
            origin: 'action_bar',
            intent: {
              type: 'spell', actorId: paladinId, targetIds: [paladinId],
              spellName: 'Mage Armor', spellId: 'mage-armor', slotLevel: 1,
            },
          }),
        }),
      );
      expect(response.status).toBe(armored ? 422 : 200);
      expect(await usedSlots()).toBe(armored ? 0 : 1);
      if (armored) {
        expect((await response.json()).error).toBe('Mage Armor has no effect while you wear armor.');
      } else {
        const version = await giveTurnToPaladin();
        await db.update(combatEncounters).set({ currentTurnOrder: 1 })
          .where(eq(combatEncounters.id, encounterId));
        const hit = await combatAttackService!.resolveAttack(encounterId, {
          attackerId: orcId, targetId: paladinId, expectedVersion: version,
          attackType: 'melee', providedD20: 1,
        }, userId);
        expect(hit.targetAC).toBe(15);
      }
    } finally {
      if (armorId) await db.delete(inventoryItems).where(eq(inventoryItems.id, armorId));
      const { endMageArmorOnLongRest } = await import('../character/character-armor-class.js');
      await endMageArmorOnLongRest(characterId);
      await db.update(characters).set({
        class: original.class, knownSpells: original.knownSpells, preparedSpells: original.preparedSpells,
      }).where(eq(characters.id, characterId));
      await db.update(characterStats).set({ dexterity: stats.dexterity, armorClass: stats.armorClass })
        .where(eq(characterStats.characterId, characterId));
      await db.update(combatParticipants).set({ armorClass: seated.armorClass })
        .where(eq(combatParticipants.id, paladinId));
    }
  });

  const submitChoiceIntent = (
    intent: Parameters<typeof postHitSmiteBody>[0],
    requestId = crypto.randomUUID(),
    phase?: 'propose',
  ) =>
    app!.handle(
      new Request(`http://localhost/v1/combat/${encounterId}/intent`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${userId}`,
          'content-type': 'application/json',
          'x-request-id': requestId,
        },
        body: JSON.stringify({ ...postHitSmiteBody(intent, 1_700_000_000_000), phase }),
      }),
    );

  it('offers a slot only after a hit and applies the original roll once', async () => {
    await giveTurnToPaladin();
    const requestId = crypto.randomUUID();
    const intent = postHitSmiteAttack(paladinId, orcId, 19);
    const response = await submitChoiceIntent(intent, requestId);
    expect(response.status).toBe(200);
    const pending = await response.json();
    expect(pending.result.smiteChoice).toMatchObject({ id: requestId, slotLevels: [1, 2] });
    expect(pending).not.toHaveProperty('smiteContinuation');
    expect(await orcHp()).toBe(ORC_START_HP);
    expect(await usedSlots()).toBe(0);
    const replay = await submitChoiceIntent(intent, requestId);
    expect(await replay.json()).toEqual(pending);

    const decision = postHitSmiteDecision(paladinId, orcId, requestId, 1);
    const settled = await submitChoiceIntent(decision);
    expect(settled.status).toBe(200);
    const { result } = await settled.json();
    expect(result.hit).toBe(true);
    expect(result.d20).toBe(19);
    expect(result.transcriptLines.join('\n')).toContain('Divine Smite: 2d8 radiant');
    expect(await usedSlots()).toBe(1);
    const hp = await orcHp();
    expect(hp).toBeLessThan(ORC_START_HP);
    const repeated = await submitChoiceIntent(decision);
    expect(repeated.status).toBeGreaterThanOrEqual(400);
    expect(await orcHp()).toBe(hp);
    expect(await usedSlots()).toBe(1);
  });

  it('recovers the pending choice on reload and before another attack roll', async () => {
    await giveTurnToPaladin();
    const requestId = crypto.randomUUID();
    const attack = postHitSmiteAttack(paladinId, orcId, 19);
    const pending = await submitChoiceIntent(attack, requestId);
    const choice = (await pending.json()).result.smiteChoice;
    expect(choice.id).toBe(requestId);

    const active = await app!.handle(
      new Request(`http://localhost/v1/combat/sessions/${sessionId}/active`, {
        headers: { authorization: `Bearer ${userId}` },
      }),
    );
    expect(active.status).toBe(200);
    expect((await active.json()).smiteChoice).toEqual(choice);
    const anotherAttack = postHitSmiteAttack(paladinId, orcId, 1);
    const proposal = await submitChoiceIntent(anotherAttack, crypto.randomUUID(), 'propose');
    expect((await proposal.json()).proposal.smiteChoice).toEqual(choice);
    const second = await submitChoiceIntent(anotherAttack);
    expect((await second.json()).result.smiteChoice).toEqual(choice);
    expect(await orcHp()).toBe(ORC_START_HP);
  });

  it('refuses other intents while a hit awaits the Smite choice', async () => {
    await giveTurnToPaladin();
    const response = await submitChoiceIntent(postHitSmiteAttack(paladinId, orcId, 19));
    expect(response.status).toBe(200);
    const { result: { smiteChoice } } = await response.json();
    expect(smiteChoice).toBeDefined();
    for (const intent of [
      { type: 'dodge' },
      { type: 'disengage' },
      { type: 'death_save', d20: 10 },
      { type: 'check', checkKind: 'search' },
      { type: 'second_wind' },
      { type: 'action_surge' },
      { type: 'divine_sense' },
      { type: 'rage' },
      { type: 'flexible_casting', direction: 'create', slotLevel: 1 },
      { type: 'cunning_action', mode: 'dash' },
      { type: 'use_item', itemId: 'potion' },
      { type: 'use_object', objectName: 'potion' },
      { type: 'lay_on_hands', targetId: paladinId, amount: 1 },
      { type: 'dash' },
      { type: 'move', x: 1, y: 1 },
      { type: 'flee' },
      { type: 'yield' },
      { type: 'spell', spellName: 'Bless', targetIds: [paladinId] },
    ]) {
      const refused = await app!.handle(
        new Request(`http://localhost/v1/combat/${encounterId}/intent`, {
          method: 'POST',
          headers: { authorization: `Bearer ${userId}`, 'content-type': 'application/json' },
          body: JSON.stringify({ source: 'dm', origin: 'action_bar', intent: { ...intent, actorId: paladinId } }),
        }),
      );
      expect(refused.status).toBe(422);
      expect(await refused.json()).toMatchObject({
        error: 'Resolve the pending Divine Smite choice first.',
        details: { reason: 'smite_choice_pending' },
      });
    }
    expect(await orcHp()).toBe(ORC_START_HP);
    expect(await usedSlots()).toBe(0);
    const retry = await submitChoiceIntent(postHitSmiteAttack(paladinId, orcId, 1));
    expect((await retry.json()).result.smiteChoice).toEqual(smiteChoice);
  });

  it('does not give another actor of the same user the pending Smite choice', async () => {
    await giveTurnToPaladin();
    const first = await submitChoiceIntent(postHitSmiteAttack(paladinId, orcId, 19));
    const { result: { smiteChoice } } = await first.json();
    expect(smiteChoice).toBeDefined();
    await db.update(combatParticipants).set({ participantType: 'player', characterId })
      .where(eq(combatParticipants.id, orcId));
    try {
      const second = await submitChoiceIntent(postHitSmiteAttack(orcId, paladinId, 19));
      expect(second.status).toBe(422);
      const refusal = await second.json();
      expect(refusal).not.toHaveProperty('result.smiteChoice');
      expect(refusal.details.reason).toBe('smite_choice_pending');
    } finally {
      await db.update(combatParticipants).set({ participantType: 'monster', characterId: null })
        .where(eq(combatParticipants.id, orcId));
    }
    const settled = await submitChoiceIntent(postHitSmiteDecision(paladinId, orcId, smiteChoice.id));
    expect(settled.status).toBe(200);
  });

  it('End turn completes the saved hit without Smite', async () => {
    await giveTurnToPaladin();
    const pending = await submitChoiceIntent(postHitSmiteAttack(paladinId, orcId, 19));
    expect((await pending.json()).result.smiteChoice).toBeDefined();
    setRngSeed(1);
    const ended = await app!.handle(
      new Request(`http://localhost/v1/combat/${encounterId}/intent`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${userId}`,
          'content-type': 'application/json',
          'x-request-id': crypto.randomUUID(),
        },
        body: JSON.stringify({
          source: 'dm', origin: 'action_bar', intent: { type: 'end_turn', actorId: paladinId },
        }),
      }),
    );
    expect(ended.status).toBe(200);
    expect(await orcHp()).toBe(ORC_START_HP - 9);
    expect(await usedSlots()).toBe(0);
    const active = await app!.handle(
      new Request(`http://localhost/v1/combat/sessions/${sessionId}/active`, {
        headers: { authorization: `Bearer ${userId}` },
      }),
    );
    expect((await active.json()).smiteChoice).toBeUndefined();
  });

  it('deals ordinary damage when the player declines Smite', async () => {
    await giveTurnToPaladin();
    const requestId = crypto.randomUUID();
    const response = await submitChoiceIntent(postHitSmiteAttack(paladinId, orcId, 19), requestId);
    expect(response.status).toBe(200);
    expect((await response.json()).result.smiteChoice.id).toBe(requestId);
    expect(await orcHp()).toBe(ORC_START_HP);

    const settled = await submitChoiceIntent(postHitSmiteDecision(paladinId, orcId, requestId));
    expect(settled.status).toBe(200);
    const { result } = await settled.json();
    expect(result.hit).toBe(true);
    expect((result.transcriptLines ?? []).join('\n')).not.toContain('Divine Smite:');
    expect(await orcHp()).toBeLessThan(ORC_START_HP);
    expect(await usedSlots()).toBe(0);
  });

  it('resolves a miss without a Smite choice or slot spend', async () => {
    await giveTurnToPaladin();
    const response = await submitChoiceIntent(postHitSmiteAttack(paladinId, orcId, 1));
    expect(response.status).toBe(200);
    const { result } = await response.json();
    expect(result.hit).toBe(false);
    expect(result).not.toHaveProperty('smiteChoice');
    expect(await usedSlots()).toBe(0);
    expect(await orcHp()).toBe(ORC_START_HP);
  });

  it('commits the action-bar Smite through HTTP, spends its slot and returns the engine line', async () => {
    const response = await postSmite();
    expect(response.status).toBe(200);
    const reply = (await response.json()) as {
      accepted: boolean;
      result: { hit: boolean; transcriptLines: string[] };
    };
    expect(reply.accepted).toBe(true);
    expect(reply.result.hit).toBe(true);
    expect(reply.result.transcriptLines.join('\n')).toContain('Divine Smite: 2d8 radiant');
    expect(await usedSlots()).toBe(1);
    expect(await orcHp()).toBeLessThan(ORC_START_HP);
  });

  it('refuses the action-bar Smite through HTTP without spending the action or damaging the foe at zero slots', async () => {
    await db
      .update(characterSpellSlots)
      .set({ usedSlots: 2 })
      .where(eq(characterSpellSlots.characterId, characterId));

    const response = await postSmite();
    expect(response.status).toBe(422);
    expect(await response.text()).toContain('Divine Smite refused: no level 1 spell slot left');
    expect(await usedSlots()).toBe(2);
    expect(await orcHp()).toBe(ORC_START_HP);
    const [paladin] = await db
      .select({ actionUsed: combatParticipants.actionUsed })
      .from(combatParticipants)
      .where(eq(combatParticipants.id, paladinId));
    expect(paladin.actionUsed).toBe(false);
  });

  it.each([
    [1, false],
    [36, true],
  ])('spends a level 1 slot on a hit (seed %i)', async (seed, critical) => {
    setRngSeed(seed);
    let outcome: Awaited<ReturnType<typeof attack>> | null = null;
    for (let i = 0; i < MAX_ATTEMPTS && !outcome; i++) {
      const version = await giveTurnToPaladin();
      const attempt = await attack(version, 1);
      if (attempt.hit) outcome = attempt;
    }
    expect(outcome).not.toBeNull();
    expect(await usedSlots()).toBe(1);
    expect(outcome!.isCritical).toBe(critical);

    const smite = (outcome as { divineSmiteDamage?: number }).divineSmiteDamage!;
    const dice = outcome!.isCritical ? 4 : 2;
    expect(smite).toBeGreaterThanOrEqual(dice);
    expect(smite).toBeLessThanOrEqual(dice * 8);
    expect(outcome!.transcriptLines?.join('\n')).toContain(`Divine Smite: ${dice}d8 radiant`);

    // #1522: the hit reports its weapon part and its radiant part separately, and the parts add
    // up to the total the orc took.
    const parts = (outcome as { damageParts?: Array<Record<string, unknown>> }).damageParts!;
    expect(parts.map((part) => part.damageType)).toEqual(['slashing', 'radiant']);
    expect(parts[1]).toMatchObject({ amount: smite, source: 'Divine Smite', dice: `${dice}d8` });
    expect(parts.reduce((sum, part) => sum + (part.amount as number), 0)).toBe(
      outcome!.finalDamage,
    );

    // #1522: the DM is told the same split, in the words of the engine line.
    const fact = describeResolvedAttack('The Paladin', 'The Orc', outcome!);
    expect(fact).toContain(
      `${parts[0].amount} slashing + ${parts[1].amount} radiant (Divine Smite ${dice}d8) = ${outcome!.finalDamage} damage`,
    );

    // The Smite lands on the orc's HP along with the weapon damage.
    expect(await orcHp()).toBeLessThanOrEqual(ORC_START_HP - smite);
  });

  it.each([
    [1, false],
    [36, true],
  ])(
    'adds 1d8 per slot level above 1st and 1d8 against undead (seed %i)',
    async (seed, critical) => {
      setRngSeed(seed);
      // No level 2 row is seeded: the paladin's level-2 slots come from class progression, the
      // same derivation the spend path uses for a character created before its rows existed.
      await db
        .update(combatParticipants)
        .set({ creatureType: 'undead' })
        .where(eq(combatParticipants.id, orcId));

      let outcome: Awaited<ReturnType<typeof attack>> | null = null;
      for (let i = 0; i < MAX_ATTEMPTS && !outcome; i++) {
        const version = await giveTurnToPaladin();
        const attempt = await attack(version, 2);
        if (attempt.hit) outcome = attempt;
      }
      expect(outcome).not.toBeNull();
      expect(outcome!.isCritical).toBe(critical);
      // Level 2 slot: 3d8 plus 1d8 against undead, doubled on a critical hit.
      const dice = outcome!.isCritical ? 8 : 4;
      const smite = (outcome as { divineSmiteDamage?: number }).divineSmiteDamage!;
      expect(smite).toBeGreaterThanOrEqual(dice);
      expect(smite).toBeLessThanOrEqual(dice * 8);
      expect(outcome!.transcriptLines?.join('\n')).toContain(`Divine Smite: ${dice}d8 radiant`);
      expect(await usedSlots(2)).toBe(1);
    },
  );

  it('refuses a Smite with no slot of that level before any roll, claim or spend', async () => {
    await db.delete(characterSpellSlots).where(eq(characterSpellSlots.characterId, characterId));
    await db.insert(characterSpellSlots).values({
      characterId,
      spellLevel: 1,
      totalSlots: 0,
      usedSlots: 0,
    });
    const version = await giveTurnToPaladin();

    // Math.random is the only source of the d20 and of the dice: a refusal that rolled would
    // have drawn from it.
    const realRandom = Math.random;
    let draws = 0;
    Math.random = () => {
      draws += 1;
      return realRandom();
    };
    try {
      await expect(attack(version, 1)).rejects.toThrow(
        'Divine Smite refused: no level 1 spell slot left',
      );
    } finally {
      Math.random = realRandom;
    }

    expect(draws).toBe(0);
    expect(await usedSlots()).toBe(0);
    expect(await orcHp()).toBe(ORC_START_HP);
    // The claim was never taken, so the Paladin still has the action.
    const [paladin] = await db
      .select({ actionUsed: combatParticipants.actionUsed })
      .from(combatParticipants)
      .where(eq(combatParticipants.id, paladinId));
    expect(paladin.actionUsed).toBe(false);
  });

  it('a spend that fails on a hit lands the weapon damage without the Smite', async () => {
    setRngSeed(1);
    const { SpellSlotsService } = await import('../spell-slots-service.js');
    const realUse = SpellSlotsService.useSpellSlot;
    // The slot passes the up-front check, then another spend takes it before this hit.
    SpellSlotsService.useSpellSlot = async () => {
      const { BusinessLogicError } = await import('../../lib/errors.js');
      throw new BusinessLogicError('No available level 1 spell slots', {});
    };
    try {
      let outcome: Awaited<ReturnType<typeof attack>> | null = null;
      for (let i = 0; i < MAX_ATTEMPTS && !outcome; i++) {
        const version = await giveTurnToPaladin();
        const attempt = await attack(version, 1);
        if (attempt.hit) outcome = attempt;
      }
      expect(outcome).not.toBeNull();
      expect((outcome as { divineSmiteDamage?: number }).divineSmiteDamage).toBeUndefined();
      expect(outcome!.transcriptLines).toContain('Divine Smite not applied: no level 1 slot.');
      expect(await orcHp()).toBeLessThan(ORC_START_HP);
    } finally {
      SpellSlotsService.useSpellSlot = realUse;
    }
    expect(await usedSlots()).toBe(0);
  });

  it('a miss spends no slot and applies no Smite', async () => {
    setRngSeed(1);
    await db
      .update(combatParticipants)
      .set({ armorClass: UNHITTABLE_AC })
      .where(eq(combatParticipants.id, orcId));

    let missed = false;
    for (let i = 0; i < MAX_ATTEMPTS && !missed; i++) {
      const version = await giveTurnToPaladin();
      const attempt = await attack(version, 1);
      if (!attempt.hit) missed = true;
      else
        await db
          .update(combatParticipantStatus)
          .set({ currentHp: ORC_START_HP })
          .where(eq(combatParticipantStatus.participantId, orcId));
    }

    expect(missed).toBe(true);
    expect(await usedSlots()).toBe(0);
  });

  it.each([
    [1, false],
    [36, true],
  ])('a fiend takes +1d8 on the Smite (seed %i)', async (seed, critical) => {
    setRngSeed(seed);
    await db
      .update(combatParticipants)
      .set({ creatureType: 'fiend' })
      .where(eq(combatParticipants.id, orcId));

    let outcome: Awaited<ReturnType<typeof attack>> | null = null;
    for (let i = 0; i < MAX_ATTEMPTS && !outcome; i++) {
      const version = await giveTurnToPaladin();
      const attempt = await attack(version, 1);
      if (attempt.hit) outcome = attempt;
    }
    expect(outcome).not.toBeNull();
    expect(outcome!.isCritical).toBe(critical);
    // Level 1 slot: 2d8, plus 1d8 against a fiend, doubled on a critical hit.
    const dice = critical ? 6 : 3;
    const parts = (outcome as { damageParts?: Array<Record<string, unknown>> }).damageParts!;
    expect(parts[1]).toMatchObject({ source: 'Divine Smite', dice: `${dice}d8` });
    expect(parts[1].amount).toBeGreaterThanOrEqual(dice);
    expect(parts[1].amount).toBeLessThanOrEqual(dice * 8);
  });

  it('a critical hit doubles the weapon dice as well as the Smite dice (seed 36)', async () => {
    setRngSeed(36);
    let outcome: Awaited<ReturnType<typeof attack>> | null = null;
    for (let i = 0; i < MAX_ATTEMPTS && !outcome; i++) {
      const version = await giveTurnToPaladin();
      const attempt = await attack(version, 1);
      if (attempt.hit) outcome = attempt;
    }
    expect(outcome).not.toBeNull();
    expect(outcome!.isCritical).toBe(true);
    // The Longsword is 1d8+3 (STR 16). Its largest non-critical roll is 11, so a critical roll
    // above 11 can only come from two weapon dice.
    expect(outcome!.damageBeforeResistances).toBeGreaterThan(8 + 3);
  });

  it("a target resistant to the weapon's type takes half the weapon damage, floored, and the full radiant (seed 1)", async () => {
    setRngSeed(1);
    await db
      .update(combatParticipants)
      .set({ damageResistances: ['slashing'] })
      .where(eq(combatParticipants.id, orcId));
    try {
      let outcome: Awaited<ReturnType<typeof attack>> | null = null;
      for (let i = 0; i < MAX_ATTEMPTS && !outcome; i++) {
        const version = await giveTurnToPaladin();
        const attempt = await attack(version, 1);
        if (attempt.hit) outcome = attempt;
      }
      expect(outcome).not.toBeNull();
      const parts = (outcome as { damageParts?: Array<{ amount: number }> }).damageParts!;
      const weaponRolled = outcome!.damageBeforeResistances!;
      // Weapon part: resisted on its own type, half and floored.
      expect(parts[0].amount).toBe(Math.floor(weaponRolled / 2));
      // Radiant part: no radiant resistance, so the full Smite roll lands.
      const smiteRolled = (outcome as { divineSmiteDamage?: number }).divineSmiteDamage!;
      expect(parts[1].amount).toBe(smiteRolled);
      expect(parts[0].amount + parts[1].amount).toBe(outcome!.finalDamage);
    } finally {
      await db
        .update(combatParticipants)
        .set({ damageResistances: [] })
        .where(eq(combatParticipants.id, orcId));
    }
  });

  it('refuses a Smite from a character who is not a Paladin before anything is spent', async () => {
    await db.update(characters).set({ class: 'Fighter' }).where(eq(characters.id, characterId));
    const version = await giveTurnToPaladin();

    await expect(attack(version, 1)).rejects.toThrow('only a Paladin can smite');
    expect(await usedSlots()).toBe(0);
    expect(await orcHp()).toBe(ORC_START_HP);
  });
});
