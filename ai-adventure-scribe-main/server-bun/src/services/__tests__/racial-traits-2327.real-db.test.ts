/**
 * #2327: a hero's racial traits in a fight, through the real combat routes on a real Postgres (2014
 * SRD 5.1). The hero, the foe and the fight are rows that stand before each roll, so each case is
 * also a hero who was made, and who joined the fight, before the traits had a rule.
 */
import { afterAll, beforeAll, beforeEach, expect, mock, test } from 'bun:test';
import { eq, inArray, sql } from 'drizzle-orm';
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
  characters,
  combatBossState,
  combatEncounters,
  combatParticipantConditions,
  combatParticipants,
  combatParticipantStatus,
  gameSessions,
} from '../../../../db/schema/index';
import { LUCKY_WORDS } from '../../../../shared/lucky';
import { rollDie, setRngSeed } from '../../lib/rng.js';
import { resolveMonsterAttackProfile } from '../combat/monster-attack-profile.js';

const userId = `racial-traits-${process.pid}`;

mock.module('../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) =>
    request.headers.get('authorization') === `Bearer ${userId}`
      ? { user: { userId, email: 'racial-traits@example.test', plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' },
}));

const { createRequestPipelineApp } = await importWithRealDb(() => import('../../http-pipeline.js'));
const { intentRoutes } = await importWithRealDb(() => import('../../routes/v1/combat/intents.js'));
const { actionRoutes } = await importWithRealDb(() => import('../../routes/v1/combat/actions.js'));
const { charactersRoutes } = await importWithRealDb(() => import('../../routes/v1/characters.js'));
const { claimRage, markRageActive } = await importWithRealDb(
  () => import('../combat/combat-turn-flags.js'),
);
const { runBossMoveWindow } = await importWithRealDb(() => import('../combat/boss-move-window.js'));

const { startConcentration, checkConcentrationOnDamage } = await importWithRealDb(
  () => import('../combat/concentration-service.js'),
);
const { rollSavingThrowDice } = await importWithRealDb(
  () => import('../combat/combat-saving-throw.js'),
);
const { heroSave } = await importWithRealDb(() => import('../combat/hero-save.js'));
const { CombatEncounterService } = await importWithRealDb(
  () => import('../combat/combat-encounter-service.js'),
);
const { deathSaveRoutes } = await importWithRealDb(() => import('../../routes/v1/death-save.js'));

const app = hasRealDb
  ? createRequestPipelineApp()
      .use(new Elysia({ prefix: '/v1/combat' }).use(intentRoutes))
      .use(new Elysia({ prefix: '/v1/combat' }).use(actionRoutes))
      .use(charactersRoutes)
      .use(new Elysia({ prefix: '/v1/sessions' }).use(deathSaveRoutes))
  : null;

const HP = 900;
type Race = [race: string | null, subrace: string | null];

describeWithDb('racial traits in a fight (#2327)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  let characterId: string;
  let campaignId: string;
  let sessionId: string;
  let encounterId: string;
  let hero: string;
  let foe: string;

  beforeAll(async () => {
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('racial-traits') })
      .returning({ id: campaigns.id });
    [{ id: characterId }] = await db
      .insert(characters)
      .values({ userId, campaignId, name: 'Bram', level: 1, class: 'Fighter' })
      .returning({ id: characters.id });
    await db.insert(characterStats).values({
      characterId,
      constitution: 10,
      armorClass: 10,
      maxHitPoints: HP,
      currentHitPoints: HP,
    });
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const seats = await db
      .insert(combatParticipants)
      .values(
        [
          { name: 'Bram', characterId, participantType: 'player' },
          { name: 'Cultist', characterId: null, participantType: 'monster' },
        ].map((row, turnOrder) => ({
          ...row,
          encounterId,
          turnOrder,
          initiative: 10 - turnOrder,
          armorClass: 10,
          maxHp: HP,
          speed: 30,
        })),
      )
      .returning({ id: combatParticipants.id, turnOrder: combatParticipants.turnOrder });
    hero = seats.find((seat) => seat.turnOrder === 0)!.id;
    foe = seats.find((seat) => seat.turnOrder === 1)!.id;
    await db.insert(combatParticipantStatus).values(
      [hero, foe].map((participantId) => ({
        participantId,
        currentHp: HP,
        maxHp: HP,
        isConscious: true,
      })),
    );
  });

  beforeEach(async () => {
    setRngSeed(undefined);
    await isOf([null, null]);
    await db.update(gameSessions).set({ sessionState: {} }).where(eq(gameSessions.id, sessionId));
    await db
      .update(combatParticipants)
      .set({ damageResistances: [], damageVulnerabilities: [], bossMoves: null })
      .where(eq(combatParticipants.encounterId, encounterId));
  });

  afterAll(async () => {
    if (!campaignId) return;
    setRngSeed(undefined);
    await db.delete(combatEncounters).where(eq(combatEncounters.id, encounterId));
    await db.delete(gameSessions).where(eq(gameSessions.id, sessionId));
    await db.delete(characters).where(eq(characters.id, characterId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  async function isOf([race, subrace]: Race, more: Record<string, unknown> = {}): Promise<void> {
    await db
      .update(characters)
      .set({ race, subrace, class: 'Fighter', level: 1, preparedSpells: null, ...more })
      .where(eq(characters.id, characterId));
  }

  async function post(path: string, body: Record<string, unknown>): Promise<any> {
    const response = await app!.handle(
      new Request(`http://localhost/v1/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${userId}` },
        body: JSON.stringify(body),
      }),
    );
    const payload = await response.json();
    expect(response.status, JSON.stringify(payload)).toBe(200);
    return payload;
  }

  const lostOf = async (participantId: string): Promise<number> => {
    const [{ currentHp }] = await db
      .select({ currentHp: combatParticipantStatus.currentHp })
      .from(combatParticipantStatus)
      .where(eq(combatParticipantStatus.participantId, participantId));
    return HP - currentHp;
  };

  /** Full hit points, a new turn for the hero, and dice that make each attack hit. */
  async function fresh(): Promise<void> {
    await db
      .update(combatEncounters)
      .set({ currentTurnOrder: 0, currentRound: sql`${combatEncounters.currentRound} + 1` })
      .where(eq(combatEncounters.id, encounterId));
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: HP, isConscious: true })
      .where(inArray(combatParticipantStatus.participantId, [hero, foe]));
    await db
      .update(characterStats)
      .set({ currentHitPoints: HP })
      .where(eq(characterStats.characterId, characterId));
    await db
      .update(combatParticipants)
      .set({ actionUsed: false, bonusActionUsed: false, reactionUsed: false })
      .where(eq(combatParticipants.encounterId, encounterId));
    setRngSeed(4242);
  }

  /** The hero ends his turn, and the creature hits him with its weapon for `amount`. */
  async function weaponHit(damageType: string, amount = 10, raging = false): Promise<any> {
    await db
      .update(combatParticipants)
      .set({
        monsterAttack: resolveMonsterAttackProfile({
          authored: {
            attackName: 'Strike',
            attackBonus: 20,
            damageDice: `1d1 + ${amount - 1}`,
            damageType,
          },
        }),
      })
      .where(eq(combatParticipants.id, foe));
    await fresh();
    if (raging) {
      expect(await claimRage(encounterId, hero)).not.toBeNull();
      await markRageActive(encounterId, hero);
    }
    const { result } = await post(`combat/${encounterId}/intent`, {
      intent: { type: 'end_turn', actorId: hero },
    });
    const { engineResult } = result.npcTurns.results[0];
    expect(engineResult).toMatchObject({ hit: true, isCritical: false });
    expect(await lostOf(hero)).toBe(engineResult.finalDamage);
    return engineResult;
  }

  const lost = async (damageType: string, amount?: number): Promise<number> =>
    (await weaponHit(damageType, amount)).finalDamage;

  const RACES: Array<[string, Race, string, number]> = [
    ['a Tiefling', ['Tiefling', 'Standard Tiefling'], 'fire', 5],
    ['a Dwarf', ['Dwarf', 'Hill Dwarf'], 'poison', 5],
    ['a Duergar', ['Dwarf', 'Duergar (Gray Dwarf)'], 'poison', 5],
    ['a Stout Halfling', ['Halfling', 'Stout Halfling'], 'poison', 5],
    ['a Fire Elementalborn', ['Elementalborn', 'Fire Elementalborn'], 'fire', 5],
    ['a Water Elementalborn', ['Elementalborn', 'Water Elementalborn'], 'acid', 5],
    ['a Shadar-kai', ['Elf', 'Shadar-kai'], 'necrotic', 5],
    ['a Serpentfolk', ['Serpentfolk', null], 'poison', 0],
    ['a Black Dragonborn', ['Dragonborn', 'Black Dragonborn'], 'acid', 5],
    ['a Blue Dragonborn', ['Dragonborn', 'Blue Dragonborn'], 'lightning', 5],
    ['a Brass Dragonborn', ['Dragonborn', 'Brass Dragonborn'], 'fire', 5],
    ['a Bronze Dragonborn', ['Dragonborn', 'Bronze Dragonborn'], 'lightning', 5],
    ['a Copper Dragonborn', ['Dragonborn', 'Copper Dragonborn'], 'acid', 5],
    ['a Gold Dragonborn', ['Dragonborn', 'Gold Dragonborn'], 'fire', 5],
    ['a Green Dragonborn', ['Dragonborn', 'Green Dragonborn'], 'poison', 5],
    ['a Red Dragonborn', ['Dragonborn', 'Red Dragonborn'], 'fire', 5],
    ['a Silver Dragonborn', ['Dragonborn', 'Silver Dragonborn'], 'cold', 5],
    ['a White Dragonborn', ['Dragonborn', 'White Dragonborn'], 'cold', 5],
    // How older heroes are stored.
    ['a subrace in the race column', ['Hill Dwarf', null], 'poison', 5],
    ['ids', ['halfling', 'stout-halfling'], 'poison', 5],
    ['capitals and spaces', [' TIEFLING ', null], 'fire', 5],
    ['a Dwarf with no subrace', ['Dwarf', null], 'poison', 5],
  ];
  test.each(RACES)(
    '%s: 10 of his kind of damage, and 10 psychic',
    async (_n, race, type, taken) => {
      expect(await lost(type)).toBe(10);
      await isOf(race);
      const result = await weaponHit(type);
      expect(result.finalDamage).toBe(taken);
      // The card says why, in the word that it has for a creature.
      if (taken === 5) expect(result.damageRolls[0].changes).toEqual(['halved']);
      expect(await lost('psychic')).toBe(10);
    },
  );

  test.each<[string, Race, string]>([
    ['a Tiefling against cold', ['Tiefling', null], 'cold'],
    ['a Lightfoot Halfling', ['Halfling', 'Lightfoot Halfling'], 'poison'],
    ['a Dragonborn with no ancestor', ['Dragonborn', null], 'fire'],
    ['an unknown race', ['Goliath', null], 'cold'],
    ['a race with a longer name', ['Half-Dwarf Tieflingborn', 'x'], 'fire'],
    ['no race', [null, null], 'fire'],
    ['an empty race', ['', ''], 'fire'],
    ['a subrace that an old race left', ['Human', 'Hill Dwarf'], 'poison'],
  ])('%s: the full 10', async (_n, race, type) => {
    await isOf(race);
    expect(await lost(type)).toBe(10);
  });

  test('halves round down: 1 is 0, 3 is 1, 11 is 5', async () => {
    await isOf(['Tiefling', null]);
    expect([await lost('fire', 1), await lost('fire', 3), await lost('fire', 11)]).toEqual([
      0, 1, 5,
    ]);
  });

  test('two sources of one resistance halve once, and one stored in the fight is kept', async () => {
    await isOf(['Tiefling', null]);
    await db
      .update(combatParticipants)
      .set({ damageResistances: ['fire', 'cold'] })
      .where(eq(combatParticipants.id, hero));
    expect([await lost('fire'), await lost('cold'), await lost('acid')]).toEqual([5, 5, 10]);
  });

  test('Rage beside it: each type halved once', async () => {
    await isOf(['Tiefling', null], { class: 'Barbarian' });
    for (const [type, taken] of [
      ['slashing', 5],
      ['fire', 5],
      ['cold', 10],
    ] as const) {
      await db.update(gameSessions).set({ sessionState: {} }).where(eq(gameSessions.id, sessionId));
      expect((await weaponHit(type, 10, true)).finalDamage).toBe(taken);
    }
  });

  test('a creature of the same name gets nothing', async () => {
    await db
      .update(combatParticipants)
      .set({ name: 'Tiefling' })
      .where(eq(combatParticipants.id, foe));
    const [{ version }] = await db
      .update(combatEncounters)
      .set({ currentTurnOrder: 0 })
      .where(eq(combatEncounters.id, encounterId))
      .returning({ version: combatEncounters.version });
    await db
      .update(characters)
      .set({ cantrips: 'fire-bolt', class: 'Wizard' })
      .where(eq(characters.id, characterId));
    await fresh();
    const { results } = await post(`combat/${encounterId}/spell-attack`, {
      casterId: hero,
      targetIds: [foe],
      spellName: 'Fire Bolt',
      expectedVersion: version,
    });
    expect(results[0]).toMatchObject({ hit: true, effectiveResistance: false });
    await db
      .update(combatParticipants)
      .set({ name: 'Cultist' })
      .where(eq(combatParticipants.id, foe));
  });

  /**
   * The creature casts a cantrip at the hero. A creature has no spell with a slot, so the hero stands
   * in his own area. One seed, so the dice are the same with and without the race.
   */
  async function spell(spellName: string, seed: number, slotLevel: number): Promise<any> {
    await fresh();
    setRngSeed(seed);
    const [{ version }] = await db
      .update(combatEncounters)
      .set({ currentTurnOrder: slotLevel ? 0 : 1 })
      .where(eq(combatEncounters.id, encounterId))
      .returning({ version: combatEncounters.version });
    const { results } = await post(`combat/${encounterId}/spell-attack`, {
      casterId: slotLevel ? hero : foe,
      targetIds: [hero],
      spellName,
      ...(slotLevel ? { slotLevel } : {}),
      expectedVersion: version,
    });
    expect(await lostOf(hero)).toBe(results[0].finalDamage);
    return results[0];
  }

  test.each<[string, string, Race, string, number]>([
    ['a spell attack', 'Fire Bolt', ['Tiefling', null], 'fire', 0],
    ['a spell with a save', 'Poison Spray', ['Dwarf', null], 'poison', 0],
    ['an area spell', 'Fireball', ['Dragonborn', 'Gold Dragonborn'], 'fire', 3],
  ])('%s: %s is halved', async (_n, name, race, damageType, slot) => {
    const wizard = { class: 'Wizard', level: 9, preparedSpells: 'fireball' };
    await isOf([null, null], wizard);
    // A seed on which the spell does damage: a hit, or a failed save.
    let seed = 1;
    while ((await spell(name, seed, slot)).finalDamage < 4) seed += 1;
    const plain = await spell(name, seed, slot);
    expect(plain).toMatchObject({ damageType, effectiveResistance: false });
    await isOf(race, wizard);
    // A Dwarf has advantage on the save against poison, so his failed save can need another seed.
    let halved = await spell(name, seed, slot);
    while (!halved.finalDamage) halved = await spell(name, (seed += 1), slot);
    expect(halved.effectiveResistance).toBe(true);
    const [{ faces, changes }] = halved.damageRolls;
    expect(changes[0]).toBe('halved');
    const rolledDamage = faces.reduce((total: number, face: number) => total + face, 0);
    expect(halved.finalDamage).toBe(
      Math.floor((name === 'Poison Spray' ? rolledDamage : plain.finalDamage) / 2),
    );
    expect(halved.saveFeatures ?? null).toEqual(
      name === 'Poison Spray'
        ? expect.stringMatching(/^advantage: Dwarven Resilience, rolled \d+ and \d+$/)
        : null,
    );
  });

  /** The Boss Move line, and what the hero lost. */
  async function bossMove(
    kind: 'strike' | 'burst' | 'frighten',
    damageType = 'fire',
    ability = 'dex',
    seed = 4242,
  ): Promise<{ line: string; lost: number }> {
    await fresh();
    setRngSeed(seed);
    await db
      .update(combatParticipants)
      .set({
        bossMoves: [
          {
            slot: 'Opener',
            name: 'Ash Burst',
            effect: { kind, ability },
            tell: 'Ash swirls.',
            telegraph: null,
            counterplay: 'none',
          },
        ] as never,
        monsterAttack: {
          attacks: [
            { name: 'Claw', attackBonus: 20, damageDice: '1d6', damageBonus: 4, damageType },
          ],
        },
      })
      .where(eq(combatParticipants.id, foe));
    await db.delete(combatBossState).where(eq(combatBossState.encounterId, encounterId));
    const { lines } = await runBossMoveWindow({
      encounterId,
      userId,
      state: { encounter: { id: encounterId, sessionId, currentRound: 1 } } as never,
    });
    await db.delete(combatBossState).where(eq(combatBossState.encounterId, encounterId));
    await db
      .delete(combatParticipantConditions)
      .where(eq(combatParticipantConditions.participantId, hero));
    return { line: lines.join(' '), lost: await lostOf(hero) };
  }

  test.each(['strike', 'burst'] as const)('a Boss Move %s is halved, and says so', async (kind) => {
    const plain = await bossMove(kind);
    expect(plain.line).toContain(`${plain.lost} fire`);
    expect(plain.line).not.toContain('halved');
    await isOf(['Tiefling', null]);
    const halved = await bossMove(kind);
    expect(halved.lost).toBe(Math.floor(plain.lost / 2));
    expect(halved.line).toContain(`${halved.lost} fire, halved`);
    await isOf(['Serpentfolk', null]);
    const none = await bossMove(kind, 'poison');
    expect(none.lost).toBe(0);
    expect(none.line).toContain('0 poison, immune');
  });

  test('a hazard with a type, in a fight and out of one', async () => {
    const hazard = async (damageType?: string): Promise<number> => {
      await fresh();
      const before = HP;
      const { currentHitPoints } = await post(`characters/${characterId}/damage`, {
        amount: 10,
        ...(damageType ? { damageType } : {}),
      });
      return before - currentHitPoints;
    };
    await isOf(['Tiefling', null]);
    const taken = async () => [await hazard('fire'), await hazard('cold'), await hazard()];
    expect(await taken()).toEqual([5, 10, 10]);
    await db
      .update(combatEncounters)
      .set({ status: 'paused' })
      .where(eq(combatEncounters.id, encounterId));
    try {
      expect(await taken()).toEqual([5, 10, 10]);
      await isOf(['Serpentfolk', null]);
      expect(await hazard('poison')).toBe(0);
    } finally {
      await db
        .update(combatEncounters)
        .set({ status: 'active' })
        .where(eq(combatEncounters.id, encounterId));
    }
  });

  // ---- Advantage on saves ----

  /** The first dice of a seed, so a test can choose one that starts with a 1. */
  const seedWith = (test: (faces: number[]) => boolean): number => {
    for (let seed = 1; ; seed += 1) {
      setRngSeed(seed);
      if (test([rollDie(20), rollDie(20), rollDie(20)])) return seed;
    }
  };

  const SAVES: Array<[string, Race, 'burst' | 'frighten', string, string, string | null]> = [
    ['a Dwarf, poison', ['Dwarf', 'Hill Dwarf'], 'burst', 'poison', 'con', 'Dwarven Resilience'],
    ['a Dwarf, fire', ['Dwarf', 'Hill Dwarf'], 'burst', 'fire', 'con', null],
    [
      'a Stout, poison',
      ['Halfling', 'Stout Halfling'],
      'burst',
      'poison',
      'con',
      'Stout Resilience',
    ],
    ['a Lightfoot, poison', ['Halfling', 'Lightfoot Halfling'], 'burst', 'poison', 'con', null],
    ['a Halfling, fright', ['Halfling', null], 'frighten', 'fire', 'wis', 'Brave'],
    ['an Elf, fright', ['Elf', 'High Elf'], 'frighten', 'fire', 'wis', null],
    // A Boss Move is not said to be magic, so no trait against spells counts.
    ['a Gnome, fright', ['Gnome', null], 'frighten', 'fire', 'wis', null],
    ['a Satyr, fright', ['Satyr', null], 'frighten', 'fire', 'wis', null],
    ['a Duergar, poison', ['Dwarf', 'Duergar'], 'burst', 'poison', 'con', 'Duergar Resilience'],
  ];
  test.each(SAVES)('a Boss Move: %s', async (_n, race, kind, type, ability, trait) => {
    await isOf(race);
    const [first, second] = [rolled(5)[0]!, rolled(5)[1]!];
    const { line } = await bossMove(kind, type, ability, 5);
    if (!trait) {
      expect(line).toContain(` save ${first} `);
      expect(line).not.toContain('advantage');
      return;
    }
    const [kept, other] = [Math.max(first, second), Math.min(first, second)];
    expect(line).toContain(` save ${kept} `);
    expect(line).toContain(trait);
    expect(line).toContain(`; rolled ${kept} and ${other})`);
  });

  const rolled = (seed: number): number[] => {
    setRngSeed(seed);
    return [rollDie(20), rollDie(20), rollDie(20)];
  };

  test.each<[string, Race, string, string | undefined]>([
    ['a Gnome, Wisdom', ['Gnome', 'Rock Gnome'], 'Vicious Mockery', 'advantage: Gnome Cunning'],
    ['a Gnome, Dexterity', ['Gnome', 'Rock Gnome'], 'Sacred Flame', undefined],
    ['a Satyr', ['Satyr', null], 'Sacred Flame', 'advantage: Magic Resistance'],
    ['a Serpentfolk', ['Serpentfolk', null], 'Sacred Flame', 'advantage: Magic Resistance'],
    ['a Duergar', ['Dwarf', 'Duergar'], 'Sacred Flame', 'advantage: Duergar Resilience'],
    ['an Elf', ['Elf', 'Wood Elf'], 'Vicious Mockery', undefined],
    ['a Human', ['Human', null], 'Vicious Mockery', undefined],
  ])('a spell: %s', async (_n, race, name, words) => {
    // The save adds nothing to the d20: every score is 10, and a Fighter has neither save.
    const seed = seedWith(([first, second]) => first! > 1 && second! > first!);
    const [first, second] = rolled(seed);
    await isOf(race);
    const result = await spell(name, seed, 0);
    expect(result.saveFeatures).toBe(words && `${words}, rolled ${second} and ${first}`);
    expect(result.saveRoll).toBe(words ? second : first);
  });

  test('each trait counts for its own threat only', async () => {
    const seat = { encounterId, participantId: hero };
    const why = async (race: Race, ability: string, against: Parameters<typeof heroSave>[3]) => {
      await isOf(race);
      return (await heroSave(characterId, ability, seat, against)).words;
    };
    for (const race of [
      ['Elf', 'Drow (Dark Elf)'],
      ['Half-Elf', null],
      ['High Elf', null],
    ]) {
      expect(await why(race as Race, 'wis', ['spell', 'charmed'])).toBe('advantage: Fey Ancestry');
      expect(await why(race as Race, 'wis', ['spell', 'frightened'])).toBeUndefined();
    }
    for (const ability of ['int', 'wis', 'cha', 'wisdom']) {
      expect(await why(['Gnome', null], ability, ['spell'])).toBe('advantage: Gnome Cunning');
    }
    expect(await why(['Gnome', null], 'con', ['spell'])).toBeUndefined();
    expect(await why(['Gnome', null], 'wis', [])).toBeUndefined();
    // Two reasons are one advantage.
    expect(await why(['Dwarf', 'Duergar'], 'con', ['spell', 'poison'])).toBe(
      'advantage: Dwarven Resilience, Duergar Resilience',
    );
  });

  // ---- Lucky ----

  const HALFLING: Race = ['Halfling', 'Lightfoot Halfling'];

  test('Lucky on a save: a 1 is rolled again once, and the line says so', async () => {
    const seed = seedWith(([first, second]) => first === 1 && second! > 1);
    const again = rolled(seed)[1];
    expect((await bossMove('burst', 'fire', 'dex', seed)).line).toContain('(DEX save 1 + 0 = 1)');
    await isOf(HALFLING);
    expect((await bossMove('burst', 'fire', 'dex', seed)).line).toContain(
      `(DEX save ${again} + 0 = ${again}; ${LUCKY_WORDS})`,
    );
  });

  test('Lucky with two dice, and a 1 after a 1', async () => {
    const dice = async (seed: number, disadvantage: boolean, advantage: boolean) => {
      setRngSeed(seed);
      return rollSavingThrowDice(encounterId, hero, 'wis', disadvantage, advantage);
    };
    await isOf(HALFLING);
    const twice = seedWith(([first, second]) => first === 1 && second === 1);
    const third = rolled(twice)[2]!;
    // The second 1 stands: no third try.
    expect(await dice(twice, false, false)).toEqual({ kept: 1, again: true });
    // Two 1s: only one of them is rolled again.
    expect(await dice(twice, false, true)).toEqual({ kept: third, other: 1, again: true });
    expect(await dice(twice, true, false)).toEqual({ kept: 1, other: third, again: true });
    const one = seedWith(([first, second]) => first! > 1 && second === 1);
    const [kept, , next] = rolled(one) as [number, number, number];
    expect(await dice(one, true, false)).toEqual({
      kept: Math.min(kept, next),
      other: Math.max(kept, next),
      again: true,
    });
    // No 1: the dice of everyone.
    const none = seedWith((faces) => !faces.includes(1));
    expect(await dice(none, false, false)).toEqual({ kept: rolled(none)[0]! });
    // The creature has no luck.
    setRngSeed(twice);
    expect(await rollSavingThrowDice(encounterId, foe, 'wis')).toEqual({ kept: 1 });
  });

  test('Lucky on a concentration save', async () => {
    const roll = async (): Promise<unknown[]> => {
      await startConcentration(characterId, { name: 'Fly', id: 'fly' });
      const faces = [1, 15];
      const save = await checkConcentrationOnDamage(characterId, 5, {
        rollD20Fn: () => faces.shift()!,
      });
      return [save.roll, save.success];
    };
    expect(await roll()).toEqual([1, false]);
    await isOf(HALFLING);
    expect(await roll()).toEqual([15, true]);
  });

  /** The hero at 0 hit points and dying, in the fight and on his sheet. */
  async function dying(): Promise<void> {
    await fresh();
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: 0, isConscious: false, deathSavesSuccesses: 0, deathSavesFailures: 0 })
      .where(eq(combatParticipantStatus.participantId, hero));
    await db
      .update(characterStats)
      .set({
        currentHitPoints: 0,
        isConscious: false,
        vitalState: 'dying',
        deathSavesSuccesses: 0,
        deathSavesFailures: 0,
      })
      .where(eq(characterStats.characterId, characterId));
  }
  async function healed(): Promise<void> {
    await db
      .update(combatParticipantStatus)
      .set({ deathSavesSuccesses: 0, deathSavesFailures: 0 })
      .where(eq(combatParticipantStatus.participantId, hero));
    await db
      .update(characterStats)
      .set({
        isConscious: true,
        vitalState: 'standing',
        deathSavesSuccesses: 0,
        deathSavesFailures: 0,
      })
      .where(eq(characterStats.characterId, characterId));
  }

  test('Lucky on a death save out of a fight', async () => {
    const seed = seedWith(([first, second]) => first === 1 && second! >= 10 && second! < 20);
    const again = rolled(seed)[1];
    await db
      .update(combatEncounters)
      .set({ status: 'paused' })
      .where(eq(combatEncounters.id, encounterId));
    try {
      const save = async (): Promise<any> => {
        await dying();
        setRngSeed(seed);
        return post(`sessions/${sessionId}/death-save`, {});
      };
      expect(await save()).toMatchObject({ roll: 1, failures: 2 });
      await isOf(HALFLING);
      expect(await save()).toMatchObject({
        roll: again,
        successes: 1,
        failures: 0,
        engineLines: [`Death saving throw: ${again} — success (1/3). ${LUCKY_WORDS}.`],
      });
    } finally {
      await healed();
      await db
        .update(combatEncounters)
        .set({ status: 'active' })
        .where(eq(combatEncounters.id, encounterId));
    }
  });

  test("Lucky on a death save in a fight: the engine's 1, not the number that the player sent", async () => {
    // This path reads Math.random itself: 0 is a 1, 0.7 is a 15.
    const save = async (d20?: number): Promise<any> => {
      await dying();
      // With no other hero on his feet, the fight can end after his turn.
      await db
        .update(combatEncounters)
        .set({ status: 'active' })
        .where(eq(combatEncounters.id, encounterId));
      const real = Math.random;
      const numbers = [0, 0.7];
      Math.random = () => numbers.shift() ?? real();
      try {
        const { result } = await post(`combat/${encounterId}/intent`, {
          intent: { type: 'death_save', actorId: hero, ...(d20 === undefined ? {} : { d20 }) },
        });
        return result.deathSave ?? result.deathSaves?.[0] ?? result;
      } finally {
        Math.random = real;
      }
    };
    try {
      expect(await save()).toMatchObject({ roll: 1, failures: 2 });
      await isOf(HALFLING);
      expect(await save()).toMatchObject({ roll: 15, successes: 1, failures: 0, lucky: true });
      expect(await save(1)).toMatchObject({ roll: 1, failures: 2 });
    } finally {
      await healed();
    }
  });

  test('Lucky on initiative', async () => {
    const seed = seedWith(([first, second]) => first === 1 && second! > 1);
    const again = rolled(seed)[1]!;
    const initiative = async (): Promise<number> => {
      setRngSeed(seed);
      const started = await CombatEncounterService.startCombat(
        sessionId,
        [{ characterId, name: 'Bram' }] as never,
        false,
        userId,
      );
      const id = (started as { encounter: { id: string } }).encounter.id;
      const [seat] = await db
        .select({ initiative: combatParticipants.initiative })
        .from(combatParticipants)
        .where(eq(combatParticipants.encounterId, id));
      await db.delete(combatEncounters).where(eq(combatEncounters.id, id));
      return seat!.initiative;
    };
    await db
      .update(combatEncounters)
      .set({ status: 'paused' })
      .where(eq(combatEncounters.id, encounterId));
    try {
      const plain = await initiative();
      await isOf(HALFLING);
      expect(await initiative()).toBe(plain - 1 + again);
    } finally {
      await db
        .update(combatEncounters)
        .set({ status: 'active' })
        .where(eq(combatEncounters.id, encounterId));
    }
  });

  // ---- A seat with no hero behind it ----

  test('a seat with no character row is hit as before: a companion, a hero who was deleted', async () => {
    const [{ id: goneId }] = await db
      .insert(characters)
      .values({ userId, campaignId, name: 'Gone', race: 'Tiefling', class: 'Fighter' })
      .returning({ id: characters.id });
    const seat = async (values: Record<string, unknown>): Promise<string> => {
      const [{ id }] = await db
        .insert(combatParticipants)
        .values({
          encounterId,
          name: 'Seat',
          participantType: 'npc',
          turnOrder: 2,
          initiative: 1,
          armorClass: 10,
          maxHp: HP,
          ...values,
        } as typeof combatParticipants.$inferInsert)
        .returning({ id: combatParticipants.id });
      await db
        .insert(combatParticipantStatus)
        .values({ participantId: id, currentHp: HP, maxHp: HP, isConscious: true });
      return id;
    };
    const plain = await seat({});
    const kept = await seat({ damageResistances: ['fire'] });
    const deleted = await seat({ characterId: goneId, turnOrder: 3 });
    const { CombatHPService } = await import('../combat-hp-service.js');
    const burned = async (id: string): Promise<number> =>
      (await CombatHPService.applyDamage(id, encounterId, { damageAmount: 10, damageType: 'fire' }))
        .damageDealt!;
    try {
      expect([await burned(plain), await burned(kept), await burned(deleted)]).toEqual([10, 5, 5]);
      await db.delete(characters).where(eq(characters.id, goneId));
      const left = await db
        .select({ characterId: combatParticipants.characterId })
        .from(combatParticipants)
        .where(eq(combatParticipants.id, deleted));
      if (left.length) expect(await burned(deleted)).toBe(10);
      setRngSeed(seedWith(([first, second]) => first === 1 && second! > 1));
      expect(await rollSavingThrowDice(encounterId, plain, 'dex')).toEqual({ kept: 1 });
    } finally {
      await db
        .delete(combatParticipants)
        .where(inArray(combatParticipants.id, [plain, kept, deleted]));
      await db.delete(characters).where(eq(characters.id, goneId));
    }
  });
});
