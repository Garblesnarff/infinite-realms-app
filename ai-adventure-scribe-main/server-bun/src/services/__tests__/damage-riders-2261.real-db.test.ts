/**
 * Dark One's Blessing and Potent Cantrip through the real intent route (#2261, 2014 SRD 5.1). The
 * hero, his subclass, his spells and the foe are rows in a real Postgres; a seed fixes the dice.
 */
import { afterAll, beforeAll, beforeEach, expect, mock, test } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';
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
  characterStats,
  characterSubclasses,
  characters,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  gameSessions,
  inventoryItems,
  npcs,
} from '../../../../db/schema/index';
import { formatCombatEngineParts } from '../../../../shared/combat-outcome-transcript';
import { setRngSeed } from '../../lib/rng.js';

const userId = `damage-riders-${process.pid}`;

mock.module('../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) =>
    request.headers.get('authorization') === `Bearer ${userId}`
      ? { user: { userId, email: 'damage-riders@example.test', plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' },
}));

const { createRequestPipelineApp } = await importWithRealDb(() => import('../../http-pipeline.js'));
const { intentRoutes } = await importWithRealDb(() => import('../../routes/v1/combat/intents.js'));
const { charactersRoutes } = await importWithRealDb(() => import('../../routes/v1/characters.js'));
const { CombatEncounterService } = await importWithRealDb(
  () => import('../combat/combat-encounter-service.js'),
);
const { CombatHPService } = await importWithRealDb(() => import('../combat-hp-service.js'));
const { RestService } = await importWithRealDb(() => import('../rest-service.js'));

const app = hasRealDb
  ? createRequestPipelineApp()
      .use(new Elysia({ prefix: '/v1/combat' }).use(intentRoutes))
      .use(charactersRoutes)
  : null;

interface Hero {
  class: string;
  level: number;
  classLevels?: Array<{ className: string; level: number }>;
  subclass?: [className: string, subclassName: string];
  charisma?: number;
}

const FIEND: [string, string] = ['Warlock', 'The Fiend'];
const EVOKER: [string, string] = ['Wizard', 'School of Evocation'];
const fiend = (level: number, extra: Partial<Hero> = {}): Hero => ({
  class: 'Warlock',
  level,
  subclass: FIEND,
  charisma: 16,
  ...extra,
});
const evoker = (level: number): Hero => ({ class: 'Wizard', level, subclass: EVOKER });

describeWithDb('class features on a damage roll (#2261)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const seats = { hero: '', foe: '', friend: '', ghast: '' };
  let campaignId: string;
  let characterId: string;
  let sessionId: string;
  let encounterId: string;
  let npcId: string;
  let weaponId: string;

  beforeAll(async () => {
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('damage-riders') })
      .returning({ id: campaigns.id });
    [{ id: characterId }] = await db
      .insert(characters)
      .values({
        userId,
        campaignId,
        name: 'Vex',
        level: 1,
        class: 'Warlock',
        cantrips: 'eldritch-blast,sacred-flame,acid-splash',
      })
      .returning({ id: characters.id });
    await db.insert(characterStats).values({
      characterId,
      strength: 16,
      dexterity: 10,
      charisma: 16,
      armorClass: 12,
      maxHitPoints: 30,
      currentHitPoints: 30,
    });
    [{ id: weaponId }] = await db
      .insert(inventoryItems)
      .values({ characterId, name: 'Longsword', itemType: 'weapon', isEquipped: true, quantity: 1 })
      .returning({ id: inventoryItems.id });
    [{ id: npcId }] = await db
      .insert(npcs)
      .values({ campaignId, name: 'Old Tam', stats: { disposition: 'friendly' } } as never)
      .returning({ id: npcs.id });
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const rows = await db
      .insert(combatParticipants)
      .values(
        [
          { name: 'Vex', characterId, participantType: 'player' },
          { name: 'Ghoul', participantType: 'monster' },
          { name: 'Old Tam', npcId, participantType: 'npc' },
          // A foe that stays up, so no blow ends the fight.
          { name: 'Ghast', participantType: 'monster' },
        ].map((row, turnOrder) => ({
          ...row,
          encounterId,
          turnOrder,
          initiative: 10 - turnOrder,
          armorClass: 10,
          maxHp: 30,
          speed: 30,
        })),
      )
      .returning({ id: combatParticipants.id, turnOrder: combatParticipants.turnOrder });
    const seat = (turnOrder: number): string => rows.find((row) => row.turnOrder === turnOrder)!.id;
    Object.assign(seats, { hero: seat(0), foe: seat(1), friend: seat(2), ghast: seat(3) });
    await db
      .insert(combatParticipantStatus)
      .values(
        rows.map(({ id }) => ({ participantId: id, currentHp: 30, maxHp: 30, isConscious: true })),
      );
  });

  beforeEach(async () => {
    setRngSeed(1);
    await vitals(seats.hero, 30, 0);
    await db
      .update(characterStats)
      .set({ temporaryHitPoints: 0, currentHitPoints: 30 })
      .where(eq(characterStats.characterId, characterId));
    await db
      .update(combatParticipants)
      .set({ provoked: false })
      .where(eq(combatParticipants.encounterId, encounterId));
  });

  afterAll(async () => {
    if (!campaignId) return;
    setRngSeed(undefined);
    const fights = await db
      .select({ id: combatEncounters.id })
      .from(combatEncounters)
      .where(eq(combatEncounters.sessionId, sessionId));
    const ids = fights.map((fight) => fight.id);
    await db.delete(combatParticipants).where(inArray(combatParticipants.encounterId, ids));
    await db.delete(combatEncounters).where(inArray(combatEncounters.id, ids));
    await db.delete(gameSessions).where(eq(gameSessions.id, sessionId));
    await db.delete(npcs).where(eq(npcs.id, npcId));
    await db.delete(inventoryItems).where(eq(inventoryItems.characterId, characterId));
    await db.delete(characters).where(eq(characters.id, characterId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  async function hero(input: Hero): Promise<void> {
    await db
      .update(characters)
      .set({ class: input.class, level: input.level, classLevels: input.classLevels ?? null })
      .where(eq(characters.id, characterId));
    await db
      .update(characterStats)
      .set({ charisma: input.charisma ?? 10 })
      .where(eq(characterStats.characterId, characterId));
    await db.delete(characterSubclasses).where(eq(characterSubclasses.characterId, characterId));
    if (input.subclass) {
      const [className, subclassName] = input.subclass;
      await db
        .insert(characterSubclasses)
        .values({ characterId, className, subclassName, chosenAtLevel: 1 });
    }
  }

  async function vitals(participantId: string, currentHp: number, tempHp = 0): Promise<void> {
    await db
      .update(combatParticipantStatus)
      .set({
        currentHp,
        tempHp,
        isConscious: currentHp > 0,
        deathSavesFailures: 0,
        deathSavesSuccesses: 0,
      })
      .where(eq(combatParticipantStatus.participantId, participantId));
  }

  async function act(intent: Record<string, unknown>): Promise<any> {
    await db
      .update(combatParticipants)
      .set({ actionUsed: false, bonusActionUsed: false, reactionUsed: false })
      .where(eq(combatParticipants.id, seats.hero));
    const [{ version }] = await db
      .update(combatEncounters)
      .set({ currentTurnOrder: 0, status: 'active' })
      .where(eq(combatEncounters.id, encounterId))
      .returning({ version: combatEncounters.version });
    const response = await app!.handle(
      new Request(`http://localhost/v1/combat/${encounterId}/intent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${userId}` },
        body: JSON.stringify({
          origin: 'action_bar',
          intent: {
            actorId: seats.hero,
            expectedVersion: version,
            actionId: testId('damage-riders'),
            ...intent,
          },
        }),
      }),
    );
    const payload = (await response.json()) as any;
    expect(response.status, JSON.stringify(payload)).toBe(200);
    return payload.result;
  }

  const swing = (targetId = seats.foe) => act({ type: 'attack', targetId, weaponId, d20: 15 });
  const cast = async (spellId: string, spellName: string, d20?: number) => {
    const result = await act({
      type: 'spell',
      targetIds: [seats.foe],
      spellId,
      spellName,
      ...(d20 ? { d20 } : {}),
    });
    return result.results[0];
  };

  async function temporaryHitPoints(): Promise<{ seat: number; sheet: number }> {
    const [seat] = await db
      .select({ value: combatParticipantStatus.tempHp })
      .from(combatParticipantStatus)
      .where(eq(combatParticipantStatus.participantId, seats.hero));
    const [sheet] = await db
      .select({ value: characterStats.temporaryHitPoints })
      .from(characterStats)
      .where(eq(characterStats.characterId, characterId));
    return { seat: seat.value, sheet: sheet.value ?? 0 };
  }

  test.each<[string, Hero, number]>([
    ['Fiend 1', fiend(1), 4],
    ['Fiend 5', fiend(5), 8],
    ['Fiend 1 with Charisma 6', fiend(1, { charisma: 6 }), 1],
    ['a Warlock with no patron', { class: 'Warlock', level: 5, charisma: 16 }, 0],
    ['an Archfey Warlock', fiend(5, { subclass: ['Warlock', 'The Archfey'] }), 0],
    [
      'Fighter 4 / Fiend 2',
      fiend(6, {
        class: 'Fighter',
        classLevels: [
          { className: 'Fighter', level: 4 },
          { className: 'Warlock', level: 2 },
        ],
      }),
      5,
    ],
  ])("Dark One's Blessing, %s", async (_name, input, gained) => {
    await hero(input);
    await vitals(seats.foe, 1);
    const result = await swing();
    expect(result.targetNewHp).toBe(0);
    expect(await temporaryHitPoints()).toEqual({ seat: gained, sheet: gained });
    expect(result.featureLine).toBe(
      gained ? `Vex gains ${gained} temporary hit points (Dark One's Blessing).` : undefined,
    );
  });

  test.each([
    ['a spell attack', 'eldritch-blast', 'Eldritch Blast', 15],
    ['a failed save', 'sacred-flame', 'Sacred Flame', undefined],
  ])('%s that brings the foe to 0 counts', async (_name, id, name, d20) => {
    await hero(fiend(5));
    let result: any;
    for (let seed = 1; seed <= 20 && !(result?.finalDamage > 0); seed += 1) {
      await vitals(seats.foe, 1);
      setRngSeed(seed);
      result = await cast(id, name, d20);
    }
    expect(result.featureLine).toBe("Vex gains 8 temporary hit points (Dark One's Blessing).");
    expect(await temporaryHitPoints()).toEqual({ seat: 8, sheet: 8 });
  });

  test('temporary hit points do not add up: the higher number stays', async () => {
    await hero(fiend(5));
    await vitals(seats.hero, 30, 12);
    await db
      .update(characterStats)
      .set({ temporaryHitPoints: 12 })
      .where(eq(characterStats.characterId, characterId));
    await vitals(seats.foe, 1);
    expect((await swing()).featureLine).toBe(
      "Vex keeps 12 temporary hit points (Dark One's Blessing gives 8).",
    );
    expect(await temporaryHitPoints()).toEqual({ seat: 12, sheet: 12 });
  });

  test('two kills with one spell: one gain, and the second line says he keeps it', async () => {
    await hero(fiend(5));
    let results: any[] = [];
    for (let seed = 1; seed <= 40; seed += 1) {
      await vitals(seats.hero, 30, 0);
      await db
        .update(characterStats)
        .set({ temporaryHitPoints: 0 })
        .where(eq(characterStats.characterId, characterId));
      await vitals(seats.foe, 1);
      await vitals(seats.ghast, 1);
      setRngSeed(seed);
      ({ results } = await act({
        type: 'spell',
        targetIds: [seats.foe, seats.ghast],
        spellId: 'acid-splash',
        spellName: 'Acid Splash',
      }));
      if (results.every((result) => result.targetNewHp === 0)) break;
    }
    await vitals(seats.ghast, 30);
    expect(results.map((result) => result.featureLine).sort()).toEqual([
      "Vex gains 8 temporary hit points (Dark One's Blessing).",
      "Vex keeps 8 temporary hit points (Dark One's Blessing gives 8).",
    ]);
    expect(await temporaryHitPoints()).toEqual({ seat: 8, sheet: 8 });
  });

  test('temporary hit points typed on the sheet in a fight go on the seat and the sheet', async () => {
    const type = async (amount: number): Promise<number> => {
      const response = await app!.handle(
        new Request(`http://localhost/v1/characters/${characterId}/temp-hp`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${userId}` },
          body: JSON.stringify({ amount }),
        }),
      );
      expect(response.status).toBe(200);
      return ((await response.json()) as { temporaryHitPoints: number }).temporaryHitPoints;
    };
    expect(await type(10)).toBe(10);
    expect(await temporaryHitPoints()).toEqual({ seat: 10, sheet: 10 });
    expect(await type(4)).toBe(10);
    expect(await temporaryHitPoints()).toEqual({ seat: 10, sheet: 10 });
  });

  test('a foe that stays up gives nothing', async () => {
    await hero(fiend(5));
    await vitals(seats.foe, 30);
    const result = await swing();
    expect(result.targetNewHp).toBeGreaterThan(0);
    expect(result.featureLine).toBeUndefined();
    expect(await temporaryHitPoints()).toEqual({ seat: 0, sheet: 0 });
  });

  test('a friendly person is not a hostile creature, until he fights back', async () => {
    await hero(fiend(5));
    await vitals(seats.friend, 1);
    expect((await swing(seats.friend)).featureLine).toBeUndefined();
    expect(await temporaryHitPoints()).toEqual({ seat: 0, sheet: 0 });

    await vitals(seats.friend, 1);
    await db
      .update(combatParticipants)
      .set({ provoked: true })
      .where(eq(combatParticipants.id, seats.friend));
    expect((await swing(seats.friend)).featureLine).toContain('gains 8 temporary');
  });

  test('a creature that brings the Warlock down gets nothing', async () => {
    await hero(fiend(5));
    await vitals(seats.hero, 1);
    const result = await CombatHPService.applyDamage(
      seats.hero,
      encounterId,
      { damageAmount: 5, sourceParticipantId: seats.foe },
      userId,
    );
    expect(result.newCurrentHp).toBe(0);
    expect(result.darkOnesBlessingLine).toBeUndefined();
  });

  test('they absorb the next hit, come into the next fight, and end with a long rest', async () => {
    await hero(fiend(5));
    await vitals(seats.foe, 1);
    await swing();
    await CombatHPService.applyDamage(
      seats.hero,
      encounterId,
      { damageAmount: 3, sourceParticipantId: seats.foe },
      userId,
    );
    expect(await temporaryHitPoints()).toEqual({ seat: 5, sheet: 5 });

    await db
      .update(combatEncounters)
      .set({ status: 'completed' })
      .where(eq(combatEncounters.id, encounterId));
    const next = await CombatEncounterService.startCombat(
      sessionId,
      [{ encounterId: '', characterId, name: 'Vex', initiativeModifier: 0 }],
      false,
      userId,
    );
    const seat = next.participants.find((row) => row.characterId === characterId)!;
    const [status] = await db
      .select({ tempHp: combatParticipantStatus.tempHp })
      .from(combatParticipantStatus)
      .where(eq(combatParticipantStatus.participantId, seat.id));
    expect(status.tempHp).toBe(5);

    await db
      .delete(combatParticipants)
      .where(eq(combatParticipants.encounterId, next.encounter.id));
    await db.delete(combatEncounters).where(eq(combatEncounters.id, next.encounter.id));
    await RestService.takeLongRest(characterId, userId, sessionId);
    expect((await temporaryHitPoints()).sheet).toBe(0);
  });

  /** Acid Splash with the dice of each seed, against a foe with 30 hit points. */
  async function splashes(input: Hero): Promise<any[]> {
    await hero(input);
    const results: any[] = [];
    for (let seed = 1; seed <= 16; seed += 1) {
      await vitals(seats.foe, 30);
      setRngSeed(seed);
      results.push(await cast('acid-splash', 'Acid Splash'));
    }
    return results;
  }

  test.each<[string, Hero, boolean]>([
    ['Evoker 5', evoker(5), false],
    ['Evoker 6', evoker(6), true],
    ['an Abjurer 6', { ...evoker(6), subclass: ['Wizard', 'School of Abjuration'] }, false],
    [
      'Evoker 5 / Fighter 5',
      {
        ...evoker(10),
        classLevels: [
          { className: 'Wizard', level: 5 },
          { className: 'Fighter', level: 5 },
        ],
      },
      false,
    ],
  ])('Potent Cantrip, %s', async (_name, input, potent) => {
    const results = await splashes(input);
    const saved = results.filter((result) => result.saved);
    expect(saved.length).toBeGreaterThan(0);
    expect(saved.length).toBeLessThan(results.length);
    for (const result of results) {
      const full = result.damageBeforeResistances;
      const half = Math.floor(full / 2);
      expect(result.finalDamage).toBe(!result.saved ? full : potent ? half : 0);
      expect(result.featureLine).toBe(
        result.saved && potent && half > 0 ? 'Half damage on a save (Potent Cantrip).' : undefined,
      );
    }
  });

  test('the engine lines and cards say why', async () => {
    const roster = [
      { id: seats.hero, name: 'Vex' },
      { id: seats.foe, name: 'Ghoul' },
    ];
    const action = { actor_id: seats.hero, target_ids: [seats.foe] };
    await hero(fiend(5));
    await vitals(seats.foe, 1);
    const [attack] = formatCombatEngineParts(
      { ...action, action_type: 'attack' },
      await swing(),
      roster,
    );
    expect(attack.line).toEndWith(
      "Ghoul is dead. Vex gains 8 temporary hit points (Dark One's Blessing).",
    );
    expect(attack.card.detail).toBe("Vex gains 8 temporary hit points (Dark One's Blessing).");

    const potent = (await splashes(evoker(6))).find((result) => result.featureLine);
    const [spell] = formatCombatEngineParts(
      { ...action, action_type: 'cast_spell' },
      { results: [potent] } as never,
      roster,
    );
    expect(spell.line).toContain('— PASS.');
    expect(spell.line).toEndWith('Half damage on a save (Potent Cantrip).');
    expect(spell.card.detail).toBe('Half damage on a save (Potent Cantrip).');
  });
});
