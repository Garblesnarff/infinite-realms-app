/**
 * Danger Sense, Aura of Protection, Jack of All Trades and Expertise in a fight, through the real
 * combat routes (#2261, 2014 SRD 5.1). The heroes, the foe and the board are rows in a real
 * Postgres. A seed fixes the dice, so one seed with and without a feature is the same first d20.
 */
import { afterAll, beforeAll, beforeEach, expect, mock, spyOn, test } from 'bun:test';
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
  combatBossState,
  characterConcentration,
  characterConditions,
  characterStats,
  characters,
  combatEncounters,
  combatParticipantConditions,
  combatParticipants,
  combatParticipantStatus,
  conditionsLibrary,
  gameSessions,
  tacticalMaps,
} from '../../../../db/schema/index';
import { formatSpellEngineParts } from '../../../../shared/combat-spell-transcript';
import { combatCheckMenuIntentBody } from '../../../../shared/test-fixtures/combat-check-menu-intent';
import { setRngSeed } from '../../lib/rng.js';

import type { TacticalMap } from '../../tactical/types.js';

const userId = `roll-features-${process.pid}`;

mock.module('../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) =>
    request.headers.get('authorization') === `Bearer ${userId}`
      ? { user: { userId, email: 'roll-features@example.test', plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' },
}));

const { createRequestPipelineApp } = await importWithRealDb(() => import('../../http-pipeline.js'));
const { intentRoutes } = await importWithRealDb(() => import('../../routes/v1/combat/intents.js'));
const { actionRoutes } = await importWithRealDb(() => import('../../routes/v1/combat/actions.js'));
const { CombatEncounterService } = await importWithRealDb(
  () => import('../combat/combat-encounter-service.js'),
);
const { heroSave } = await importWithRealDb(() => import('../combat/hero-save.js'));
const { runBossMoveWindow } = await importWithRealDb(() => import('../combat/boss-move-window.js'));
const { startConcentration, checkConcentrationOnDamage } = await importWithRealDb(
  () => import('../combat/concentration-service.js'),
);

const app = hasRealDb
  ? createRequestPipelineApp()
      .use(new Elysia({ prefix: '/v1/combat' }).use(intentRoutes))
      .use(new Elysia({ prefix: '/v1/combat' }).use(actionRoutes))
  : null;

const HP = 900;

interface Sheet {
  class?: string;
  level?: number;
  classLevels?: Array<{ className: string; level: number }>;
  strength?: number;
  dexterity?: number;
  constitution?: number;
  charisma?: number;
  /** `saving_throw_proficiencies`. A premade hero has none stored. */
  saves?: string;
  skills?: string;
  expertise?: string;
}

interface SaveResult {
  saveRoll: number;
  saveDC: number;
  saved: boolean;
  finalDamage: number;
  saveFeatures?: string;
}

/** The words of a save with two dice: the reasons, then both dice, the kept one first. */
const bothDice = (words: string): RegExp =>
  new RegExp(`^${words.replace(/[+;]/g, '\\$&')}, rolled \\d+ and \\d+$`);

describeWithDb('class features inside a roll (#2261)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const characterIds: string[] = [];
  const seats: Record<'hero' | 'ally' | 'foe', string> = { hero: '', ally: '', foe: '' };
  let campaignId: string;
  let sessionId: string;
  let encounterId: string;

  beforeAll(async () => {
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('roll-features') })
      .returning({ id: campaigns.id });
    for (const name of ['Bram', 'Sera']) {
      const [{ id }] = await db
        .insert(characters)
        .values({ userId, campaignId, name, level: 1, class: 'Fighter' })
        .returning({ id: characters.id });
      characterIds.push(id);
      await db.insert(characterStats).values({
        characterId: id,
        strength: 10,
        dexterity: 10,
        constitution: 10,
        wisdom: 10,
        charisma: 10,
        armorClass: 10,
        maxHitPoints: HP,
        currentHitPoints: HP,
      });
    }
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId: characterIds[0], sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const rows = await db
      .insert(combatParticipants)
      .values(
        [
          { name: 'Bram', characterId: characterIds[0], participantType: 'player' },
          { name: 'Sera', characterId: characterIds[1], participantType: 'player' },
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
    seats.hero = rows.find((row) => row.turnOrder === 0)!.id;
    seats.ally = rows.find((row) => row.turnOrder === 1)!.id;
    seats.foe = rows.find((row) => row.turnOrder === 2)!.id;
    await db.insert(combatParticipantStatus).values(
      Object.values(seats).map((participantId) => ({
        participantId,
        currentHp: HP,
        maxHp: HP,
        isConscious: true,
      })),
    );
  });

  beforeEach(async () => {
    setRngSeed(undefined);
    await db
      .delete(combatParticipantConditions)
      .where(inArray(combatParticipantConditions.participantId, Object.values(seats)));
    await db
      .delete(characterConcentration)
      .where(inArray(characterConcentration.characterId, characterIds));
    await sheet('hero', {});
    await sheet('ally', {});
    await board(1);
    // A won Hide leaves its mark here.
    await db.update(gameSessions).set({ sessionState: {} }).where(eq(gameSessions.id, sessionId));
  });

  afterAll(async () => {
    if (!campaignId) return;
    setRngSeed(undefined);
    await db.delete(tacticalMaps).where(eq(tacticalMaps.sessionId, sessionId));
    const fights = await db
      .select({ id: combatEncounters.id })
      .from(combatEncounters)
      .where(eq(combatEncounters.sessionId, sessionId));
    const fightIds = fights.map((fight) => fight.id);
    await db.delete(combatParticipants).where(inArray(combatParticipants.encounterId, fightIds));
    await db.delete(combatEncounters).where(inArray(combatEncounters.id, fightIds));
    await db.delete(gameSessions).where(eq(gameSessions.id, sessionId));
    await db.delete(characters).where(inArray(characters.id, characterIds));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  async function sheet(who: 'hero' | 'ally', input: Sheet): Promise<void> {
    const characterId = characterIds[who === 'hero' ? 0 : 1];
    await db
      .update(characters)
      .set({
        class: input.class ?? 'Fighter',
        level: input.level ?? 1,
        classLevels: input.classLevels ?? null,
        savingThrowProficiencies: input.saves ?? null,
        skillProficiencies: input.skills ?? null,
        expertiseProficiencies: input.expertise ?? null,
      })
      .where(eq(characters.id, characterId));
    await db
      .update(characterStats)
      .set({
        strength: input.strength ?? 10,
        dexterity: input.dexterity ?? 10,
        constitution: input.constitution ?? 10,
        charisma: input.charisma ?? 10,
      })
      .where(eq(characterStats.characterId, characterId));
  }

  /** The hero at x 4, the ally `cells` to his right, the foe beside him. */
  async function board(cells: number | null): Promise<void> {
    await db.delete(tacticalMaps).where(eq(tacticalMaps.sessionId, sessionId));
    if (cells === null) return;
    const entity = (id: string, type: string, x: number, y: number) => ({
      id,
      name: type,
      type,
      x,
      y,
      size: 'medium',
      speedFeet: 30,
      movementRemaining: 30,
    });
    await db.insert(tacticalMaps).values({
      sessionId,
      active: true,
      state: {
        id: testId('roll-features-map'),
        sessionId,
        width: 14,
        height: 10,
        cells: Array.from({ length: 10 }, () =>
          Array.from({ length: 14 }, () => ({
            terrain: 'floor',
            blocksMovement: false,
            blocksSight: false,
            cover: 0,
            elevation: 0,
          })),
        ),
        entities: [
          entity(seats.hero, 'pc', 4, 4),
          entity(seats.ally, 'pc', 4 + cells, 4),
          entity(seats.foe, 'monster', 4, 5),
        ],
        round: 1,
        sceneDescription: 'roll features',
      } as unknown as TacticalMap,
    });
  }

  async function condition(who: keyof typeof seats, name: string): Promise<void> {
    await db
      .insert(conditionsLibrary)
      .values({ name, description: name, mechanicalEffects: name })
      .onConflictDoNothing({ target: conditionsLibrary.name });
    const [{ id }] = await db
      .select({ id: conditionsLibrary.id })
      .from(conditionsLibrary)
      .where(sql`lower(${conditionsLibrary.name}) = ${name.toLowerCase()}`)
      .limit(1);
    await db.insert(combatParticipantConditions).values({
      participantId: seats[who],
      conditionId: id,
      durationType: 'permanent',
      appliedAtRound: 1,
      isActive: true,
    });
  }

  async function post(path: string, body: Record<string, unknown>): Promise<any> {
    await db
      .update(combatParticipants)
      .set({ actionUsed: false, bonusActionUsed: false, reactionUsed: false })
      .where(eq(combatParticipants.encounterId, encounterId));
    const response = await app!.handle(
      new Request(`http://localhost/v1/combat/${encounterId}/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${userId}` },
        body: JSON.stringify(body),
      }),
    );
    const payload = await response.json();
    expect(response.status, JSON.stringify(payload)).toBe(200);
    return payload;
  }

  async function turnOf(turnOrder: number): Promise<number> {
    const [{ version }] = await db
      .update(combatEncounters)
      .set({ currentTurnOrder: turnOrder })
      .where(eq(combatEncounters.id, encounterId))
      .returning({ version: combatEncounters.version });
    return version;
  }

  /** The foe casts a save spell at one seat, with the dice of this seed. */
  async function save(
    seed: number,
    who: keyof typeof seats = 'hero',
    spellName = 'Sacred Flame',
  ): Promise<SaveResult> {
    const casterId = who === 'foe' ? seats.ally : seats.foe;
    const expectedVersion = await turnOf(who === 'foe' ? 1 : 2);
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: HP, isConscious: true })
      .where(eq(combatParticipantStatus.participantId, seats[who]));
    setRngSeed(seed);
    const { results } = await post('spell-attack', {
      casterId,
      targetIds: [seats[who]],
      spellName,
      expectedVersion,
    });
    return results[0];
  }

  test.each<[string, Sheet, string | undefined]>([
    ['Barbarian 1', { class: 'Barbarian', level: 1 }, undefined],
    ['Barbarian 2', { class: 'Barbarian', level: 2 }, 'advantage: Danger Sense'],
    [
      'Fighter 5 / Barbarian 1',
      {
        class: 'Fighter',
        level: 6,
        classLevels: [
          { className: 'Fighter', level: 5 },
          { className: 'Barbarian', level: 1 },
        ],
      },
      undefined,
    ],
    [
      'Fighter 1 / Barbarian 2',
      {
        class: 'Fighter',
        level: 3,
        classLevels: [
          { className: 'Fighter', level: 1 },
          { className: 'Barbarian', level: 2 },
        ],
      },
      'advantage: Danger Sense',
    ],
  ])('Danger Sense, %s', async (_name, input, words) => {
    const plain: number[] = [];
    for (let seed = 1; seed <= 12; seed += 1) plain.push((await save(seed)).saveRoll);
    await sheet('hero', input);
    const rolls: number[] = [];
    for (let seed = 1; seed <= 12; seed += 1) {
      const result = await save(seed);
      if (words) expect(result.saveFeatures).toMatch(bothDice(words));
      else expect(result.saveFeatures).toBeUndefined();
      rolls.push(result.saveRoll);
    }
    if (!words) {
      expect(rolls).toEqual(plain);
      return;
    }
    // The first d20 is the same one; the second can only raise it.
    rolls.forEach((roll, index) => expect(roll).toBeGreaterThanOrEqual(plain[index]));
    expect(rolls).not.toEqual(plain);
  });

  test.each(['Blinded', 'Deafened', 'Incapacitated', 'Stunned'])(
    'no Danger Sense while %s',
    async (name) => {
      await sheet('hero', { class: 'Barbarian', level: 5 });
      expect((await save(3)).saveFeatures).toMatch(bothDice('advantage: Danger Sense'));
      await condition('hero', name);
      expect((await save(3)).saveFeatures).toBeUndefined();
    },
  );

  test('Danger Sense is for Dexterity only', async () => {
    // No castable spell has another save yet, so this asks the owner of the rule.
    await sheet('hero', { class: 'Barbarian', level: 5 });
    const features = (ability: string) =>
      heroSave(characterIds[0], ability, { encounterId, participantId: seats.hero });
    for (const ability of ['dex', 'dexterity']) {
      expect(await features(ability)).toMatchObject({ advantage: true });
    }
    for (const ability of ['str', 'con', 'int', 'wis', 'cha', 'constitution']) {
      expect(await features(ability)).toMatchObject({ auraBonus: 0, advantage: false });
    }
  });

  /** The Boss Move line for a hero with this sheet. The window strikes either hero, so both get it. */
  async function bossMove(
    input: Sheet,
    effect: { kind: 'strike' | 'burst' | 'frighten'; ability: string } = {
      kind: 'burst',
      ability: 'dex',
    },
    seed = 5,
  ): Promise<string> {
    for (const who of ['hero', 'ally'] as const) await sheet(who, input);
    await db
      .update(combatParticipants)
      .set({
        bossMoves: [
          {
            slot: 'Opener',
            name: 'Ash Burst',
            effect,
            tell: 'Ash swirls.',
            telegraph: null,
            counterplay: 'none',
          },
        ],
        monsterAttack: {
          attacks: [
            { name: 'Claw', attackBonus: 4, damageDice: '1d6', damageBonus: 2, damageType: 'fire' },
          ],
        },
      })
      .where(eq(combatParticipants.id, seats.foe));
    try {
      await db.delete(combatBossState).where(eq(combatBossState.encounterId, encounterId));
      setRngSeed(seed);
      const { lines } = await runBossMoveWindow({
        encounterId,
        userId,
        state: { encounter: { id: encounterId, sessionId, currentRound: 1 } } as never,
      });
      return lines.join(' ');
    } finally {
      await db.delete(combatBossState).where(eq(combatBossState.encounterId, encounterId));
      await db
        .update(combatParticipants)
        .set({ bossMoves: null, monsterAttack: null })
        .where(eq(combatParticipants.id, seats.foe));
    }
  }

  test('a Boss Move save gets both features, and its line says why', async () => {
    const line = await bossMove({
      class: 'Paladin',
      level: 8,
      charisma: 16,
      classLevels: [
        { className: 'Paladin', level: 6 },
        { className: 'Barbarian', level: 2 },
      ],
    });
    expect(line).toMatch(
      /\(DEX save \d+ \+ 3 = \d+; \+3 Aura of Protection; advantage: Danger Sense; rolled \d+ and \d+\)$/,
    );
  });

  // #2281: one hero, one save bonus, on every path that rolls a save for him.
  const saver = (extra: Sheet): Sheet => ({
    level: 5,
    dexterity: 16,
    constitution: 14,
    ...extra,
  });
  test.each<[string, Sheet, number, number]>([
    ['a Rogue with nothing stored', saver({ class: 'Rogue' }), 6, 2],
    ['a Fighter with nothing stored', saver({ class: 'Fighter' }), 3, 5],
    ['a stored list', saver({ class: 'Wizard', saves: 'dexterity, constitution' }), 6, 5],
    ['a stored list wins over the class', saver({ class: 'Rogue', saves: 'Wisdom' }), 3, 2],
    ['short names', saver({ class: 'Wizard', saves: 'DEX' }), 6, 2],
    ['a weak hero', saver({ class: 'Cleric', dexterity: 7, constitution: 8 }), -2, -1],
    ['a Paladin 6 with his aura', saver({ class: 'Paladin', level: 6, charisma: 16 }), 6, 5],
  ])('%s: spell, Boss Move and concentration add the whole bonus', async (_n, input, dex, con) => {
    const bare = (await save(7)).saveRoll;
    await sheet('hero', input);
    expect((await save(7)).saveRoll).toBe(bare + dex);

    await startConcentration(characterIds[0], { name: 'Fly', id: 'fly' });
    const held = await checkConcentrationOnDamage(characterIds[0], 5, { rollD20Fn: () => 9 });
    expect(held).toMatchObject({ total: 9 + con, success: 9 + con >= 10 });

    for (const [ability, bonus] of [
      ['dex', dex],
      ['con', con],
    ] as const) {
      const line = await bossMove(input, { kind: 'burst', ability });
      const [, saved, name, d20, sign, added, total] =
        /(saves|fails), takes \d+ fire \((\w+) save (\d+) ([+-]) (\d+) = (-?\d+)[);]/.exec(line)!;
      expect(name).toBe(ability.toUpperCase());
      expect(Number(`${sign}${added}`)).toBe(bonus);
      expect(Number(total)).toBe(Number(d20) + bonus);
      expect(saved).toBe(Number(total) >= 12 ? 'saves' : 'fails');
    }
  });

  // #2261: Boss Move damage was the only damage that asked for no concentration save.
  const STRIKE = { kind: 'strike', ability: 'dex' } as const;
  const BURST = { kind: 'burst', ability: 'dex' } as const;
  const concentrationOf = async (index: number) =>
    (
      await db
        .select({ spell: characterConcentration.spellName })
        .from(characterConcentration)
        .where(eq(characterConcentration.characterId, characterIds[index]))
    )[0]?.spell;
  // The window strikes the first standing hero of an unsorted read, so both hold a spell.
  const bothHold = async (name: string) => {
    for (const id of characterIds) {
      await startConcentration(id, { name, id: name.toLowerCase() }, Object.values(seats));
    }
  };

  test.each([
    ['a strike', STRIKE],
    ['a burst', BURST],
  ])('%s by a Boss Move asks for a concentration save', async (_name, effect) => {
    // Constitution 10 against DC 10: some of these rolls fail.
    let kept = 0;
    let lost = 0;
    for (let seed = 1; seed <= 14; seed += 1) {
      await bothHold('Fly');
      const line = await bossMove({}, effect, seed);
      const held = await Promise.all([concentrationOf(0), concentrationOf(1)]);
      if (/misses|takes 0 /.test(line)) {
        expect(line).not.toContain('concentration');
        expect(held).toEqual(['Fly', 'Fly']);
      } else if (line.includes('loses concentration on Fly.')) {
        lost += 1;
        expect(held.filter(Boolean)).toHaveLength(1);
      } else {
        kept += 1;
        expect(line).toMatch(/\. \w+ maintains concentration on Fly \(CON save \d+ vs DC 10\)\.$/);
        expect(held).toEqual(['Fly', 'Fly']);
      }
    }
    expect(kept).toBeGreaterThan(0);
    expect(lost).toBeGreaterThan(0);
  });

  test('a hero who holds no spell gets no concentration line', async () => {
    expect(await bossMove({}, BURST)).not.toContain('concentration');
  });

  test('Bless adds its die to a Boss Move save and to a concentration save', async () => {
    const plain = await bossMove({}, BURST);
    expect(plain).not.toContain('Bless');
    await bothHold('Bless');
    const line = await bossMove({}, BURST);
    const [, d20, die, total] = /\(DEX save (\d+) \+ 0 \+ (\d) Bless = (\d+)\)/.exec(line)!;
    expect(Number(die)).toBeGreaterThanOrEqual(1);
    expect(Number(die)).toBeLessThanOrEqual(4);
    expect(Number(total)).toBe(Number(d20) + Number(die));

    await bothHold('Bless');
    const save = await checkConcentrationOnDamage(characterIds[0], 5, { rollD20Fn: () => 7 });
    // A Fighter's 7 + 2 against DC 10: every face of the die turns the failure into a success.
    expect(save).toMatchObject({ success: true, total: 9 + save.blessDie! });
    expect(save.blessDie).toBeGreaterThanOrEqual(1);
  });

  test("a friend's Bless counts only for the heroes that it names", async () => {
    await startConcentration(characterIds[0], { name: 'Fly', id: 'fly' });
    const roll = () => checkConcentrationOnDamage(characterIds[0], 1, { rollD20Fn: () => 15 });
    await startConcentration(characterIds[1], { name: 'Bless', id: 'bless' }, [seats.hero]);
    expect((await roll()).blessDie).toBeGreaterThanOrEqual(1);
    await startConcentration(characterIds[1], { name: 'Bless', id: 'bless' }, [seats.ally]);
    expect(await roll()).not.toHaveProperty('blessDie');
  });

  test('exhaustion on the sheet gives disadvantage on a check in a fight, and the line says why', async () => {
    const hide = async (seed: number): Promise<string> => {
      const expectedVersion = await turnOf(0);
      setRngSeed(seed);
      const body = combatCheckMenuIntentBody('hide', { actorId: seats.hero });
      return JSON.stringify(
        await post('intent', { ...body, intent: { ...body.intent, expectedVersion } }),
      );
    };
    expect(await hide(3)).not.toContain('exhaustion');
    await db
      .insert(conditionsLibrary)
      .values({ name: 'exhaustion', description: 'x', mechanicalEffects: 'x' })
      .onConflictDoNothing({ target: conditionsLibrary.name });
    const [{ id: conditionId }] = await db
      .select({ id: conditionsLibrary.id })
      .from(conditionsLibrary)
      .where(sql`lower(${conditionsLibrary.name}) = 'exhaustion'`);
    await db
      .insert(characterConditions)
      .values({ characterId: characterIds[0], conditionId, isActive: true });
    try {
      expect(await hide(3)).toContain('(disadvantage: exhaustion)');
    } finally {
      await db
        .delete(characterConditions)
        .where(eq(characterConditions.characterId, characterIds[0]));
    }
  });

  test('a Boss Move that frightens shows the sum', async () => {
    const line = await bossMove(
      { class: 'Wizard', level: 5 },
      { kind: 'frighten', ability: 'wis' },
    );
    expect(line).toMatch(/(resists|is frightened) \(WIS save \d+ \+ 3 = \d+\)$/);
  });

  test.each<[string, Sheet, number]>([
    ['Paladin 5', { class: 'Paladin', level: 5, charisma: 16 }, 0],
    ['Paladin 6', { class: 'Paladin', level: 6, charisma: 16 }, 3],
    ['Paladin 6 with Charisma 8', { class: 'Paladin', level: 6, charisma: 8 }, 1],
    [
      'Paladin 5 / Sorcerer 5',
      {
        class: 'Paladin',
        level: 10,
        charisma: 16,
        classLevels: [
          { className: 'Paladin', level: 5 },
          { className: 'Sorcerer', level: 5 },
        ],
      },
      0,
    ],
  ])('Aura of Protection on his own save, %s', async (_name, input, bonus) => {
    const plain = await save(7);
    await sheet('hero', input);
    const result = await save(7);
    expect(result.saveRoll).toBe(plain.saveRoll + bonus);
    expect(result.saveFeatures).toBe(bonus ? `+${bonus} Aura of Protection` : undefined);
    expect(result.saved).toBe(result.saveRoll >= result.saveDC);
  });

  test.each<[string, Sheet, number | null, number]>([
    ['10 ft away', { level: 6 }, 2, 3],
    ['15 ft away', { level: 6 }, 3, 0],
    ['30 ft away at level 18', { level: 18 }, 6, 3],
    ['on no board', { level: 6 }, null, 0],
  ])('an ally Paladin %s', async (_name, input, cells, bonus) => {
    await board(cells);
    const plain = await save(7);
    await sheet('ally', { class: 'Paladin', charisma: 16, ...input });
    expect((await save(7)).saveRoll).toBe(plain.saveRoll + bonus);
  });

  test('two auras do not add up, and an unconscious Paladin has none', async () => {
    const plain = await save(7);
    await sheet('hero', { class: 'Paladin', level: 6, charisma: 14 });
    await sheet('ally', { class: 'Paladin', level: 6, charisma: 18 });
    expect((await save(7)).saveRoll).toBe(plain.saveRoll + 4);
    await condition('ally', 'Unconscious');
    expect((await save(7)).saveRoll).toBe(plain.saveRoll + 2);
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: 0, isConscious: false })
      .where(eq(combatParticipantStatus.participantId, seats.ally));
    expect((await save(7)).saveRoll).toBe(plain.saveRoll + 2);
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: HP, isConscious: true })
      .where(eq(combatParticipantStatus.participantId, seats.ally));
  });

  test('a creature beside a Paladin gets nothing', async () => {
    await db
      .update(characters)
      .set({ cantrips: 'sacred-flame' })
      .where(eq(characters.id, characterIds[1]));
    const plain = await save(7, 'foe');
    await sheet('hero', { class: 'Paladin', level: 6, charisma: 18 });
    const result = await save(7, 'foe');
    expect(result.saveRoll).toBe(plain.saveRoll);
    expect(result.saveFeatures).toBeUndefined();
  });

  test('the engine line and the card say why', async () => {
    await sheet('hero', {
      class: 'Paladin',
      level: 8,
      charisma: 16,
      classLevels: [
        { className: 'Paladin', level: 6 },
        { className: 'Barbarian', level: 2 },
      ],
    });
    const result = await save(7);
    const [{ line, card }] = formatSpellEngineParts(
      { action_type: 'spell', actor_id: seats.foe, target_ids: [seats.hero] },
      { results: [result] },
      [
        { id: seats.hero, name: 'Bram' },
        { id: seats.foe, name: 'Cultist' },
      ],
    );
    const why = result.saveFeatures!;
    expect(why).toMatch(bothDice('+3 Aura of Protection; advantage: Danger Sense'));
    expect(line).toContain(
      `DEX save ${result.saveRoll} vs DC ${result.saveDC} — ${result.saved ? 'PASS' : 'FAIL'} (${why}).`,
    );
    expect(card.detail).toBe(why);
  });

  test('a concentration save gets the aura, in a fight and outside one', async () => {
    const roll = async () => {
      await startConcentration(characterIds[0], { name: 'Fly', id: 'fly' });
      return checkConcentrationOnDamage(characterIds[0], 5, { rollD20Fn: () => 8 });
    };
    // A Rogue: his class gives no proficiency in Constitution saves.
    await sheet('hero', { class: 'Rogue' });
    expect(await roll()).toMatchObject({ total: 8, success: false });
    await sheet('hero', { class: 'Paladin', level: 6, charisma: 16 });
    expect(await roll()).toMatchObject({ total: 11, success: true, auraBonus: 3 });
    await db
      .update(combatEncounters)
      .set({ status: 'paused' })
      .where(eq(combatEncounters.id, encounterId));
    const outside = await roll();
    await db
      .update(combatEncounters)
      .set({ status: 'active' })
      .where(eq(combatEncounters.id, encounterId));
    expect(outside).toMatchObject({ total: 11, success: true, auraBonus: 3 });
  });

  const check = async (
    kind: 'grapple' | 'shove' | 'hide',
    options: Parameters<typeof combatCheckMenuIntentBody>[1],
  ): Promise<any> => {
    await turnOf(0);
    const body = combatCheckMenuIntentBody(kind, { actorId: seats.hero, d20: 10, ...options });
    return (await post('intent', body)).result;
  };

  const chip = async (kind: string): Promise<number> => {
    await turnOf(0);
    await db
      .update(combatParticipants)
      .set({ actionUsed: false })
      .where(eq(combatParticipants.id, seats.hero));
    const response = await app!.handle(
      new Request(`http://localhost/v1/combat/${encounterId}/legal-actions`, {
        headers: { authorization: `Bearer ${userId}` },
      }),
    );
    const { actions } = (await response.json()) as { actions: any[] };
    return actions.find((action) => action.checkKind === kind).checkModifier;
  };

  const bard = (level: number, extra: Sheet = {}): Sheet => ({ class: 'Bard', level, ...extra });

  test.each<[string, Sheet, 'grapple' | 'shove' | 'hide', number, string]>([
    ['no feature', {}, 'grapple', 0, ''],
    ['proficient', { class: 'Rogue', skills: 'athletics' }, 'grapple', 2, ''],
    [
      'Expertise',
      { class: 'Rogue', skills: 'Athletics', expertise: 'athletics' },
      'grapple',
      4,
      ' with Expertise',
    ],
    [
      'Expertise at level 5',
      { class: 'Rogue', level: 5, skills: 'Athletics', expertise: 'Athletics' },
      'shove',
      6,
      ' with Expertise',
    ],
    [
      'Expertise in another skill',
      { class: 'Rogue', skills: 'athletics,stealth', expertise: 'stealth' },
      'grapple',
      2,
      '',
    ],
    ['Expertise without proficiency', { expertise: 'athletics' }, 'grapple', 0, ''],
    ['Bard 1', bard(1), 'grapple', 0, ''],
    ['Bard 2', bard(2), 'grapple', 1, ' with Jack of All Trades'],
    ['Bard 5', bard(5), 'shove', 1, ' with Jack of All Trades'],
    ['Bard 9', bard(9), 'hide', 2, ' with Jack of All Trades'],
    ['Bard 9, proficient', bard(9, { skills: 'stealth' }), 'hide', 4, ''],
    [
      'Rogue 8 / Bard 1',
      {
        class: 'Rogue',
        level: 9,
        classLevels: [
          { className: 'Rogue', level: 8 },
          { className: 'Bard', level: 1 },
        ],
      },
      'hide',
      0,
      '',
    ],
  ])('%s: the check, its line and its chip agree', async (_name, input, kind, modifier, why) => {
    await sheet('hero', input);
    expect(await chip(kind)).toBe(modifier);
    const result = await check(kind, {
      ...(kind === 'hide' ? {} : { targetId: seats.foe }),
      ...(kind === 'shove' ? { shoveOutcome: 'prone' as const } : {}),
    });
    expect(result.actorRoll).toMatchObject({ d20: 10, modifier, total: 10 + modifier });
    expect(result.engineLine).toContain(`${10 + modifier} (nat 10+${modifier})${why} vs `);
  });

  test.each<[string, Sheet, string, number]>([
    ['no proficiency', { strength: 14 }, 'Athletics', 2],
    ['Athletics', { strength: 14, skills: 'athletics' }, 'Athletics', 4],
    [
      'Acrobatics beats a stronger arm',
      { strength: 14, dexterity: 12, skills: 'Acrobatics' },
      'Acrobatics',
      3,
    ],
    [
      'Expertise',
      { class: 'Rogue', skills: 'acrobatics', expertise: 'acrobatics' },
      'Acrobatics',
      4,
    ],
    ['Bard 2', bard(2), 'Athletics', 1],
  ])('a hero who defends against a shove, %s (#2281)', async (_name, input, skill, modifier) => {
    await sheet('ally', input);
    // The check service rolls the target's die with Math.random: 0.5 is an 11.
    const random = spyOn(Math, 'random').mockReturnValue(0.5);
    const result = await check('shove', {
      targetId: seats.ally,
      shoveOutcome: 'prone',
    }).finally(() => random.mockRestore());
    expect(result.opposedBy).toBe(11 + modifier);
    expect(result.engineLine).toContain(` vs ${skill} ${11 + modifier}`);
  });

  test.each([
    ['Bard 1', bard(1), 2],
    ['Bard 2', bard(2), 3],
    ['Bard 9', bard(9), 4],
    ['Rogue 9', { class: 'Rogue', level: 9 }, 2],
  ])('initiative of a %s', async (_name, input, modifier) => {
    await sheet('hero', input);
    await db
      .update(characterStats)
      .set({ dexterity: 14 })
      .where(eq(characterStats.characterId, characterIds[0]));
    const [{ id }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId: characterIds[0], sessionNumber: 2, status: 'active' })
      .returning({ id: gameSessions.id });
    const state = await CombatEncounterService.startCombat(
      id,
      [
        {
          encounterId: '',
          characterId: characterIds[0],
          name: 'Bram',
          initiativeModifier: 0,
          initiativeRoll: 10,
        },
      ],
      false,
      userId,
    );
    const seat = state.participants.find((row) => row.characterId === characterIds[0]);
    await db
      .delete(combatParticipants)
      .where(eq(combatParticipants.encounterId, state.encounter.id));
    await db.delete(combatEncounters).where(eq(combatEncounters.id, state.encounter.id));
    await db.delete(gameSessions).where(eq(gameSessions.id, id));
    await db
      .update(characterStats)
      .set({ dexterity: 10 })
      .where(eq(characterStats.characterId, characterIds[0]));
    expect(seat).toMatchObject({ initiative: 10 + modifier, initiativeModifier: modifier });
  });
});
