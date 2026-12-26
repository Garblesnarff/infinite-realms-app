/**
 * #2271: healing spells in a fight, through the real routes against a real database. On main every
 * one of them was refused with "has no attack roll or damage the combat engine resolves".
 *
 * The bodies are the ones the action bar sends (shared/test-fixtures/spell-chip-casts.ts).
 * Requires TEST_DATABASE_URL or DATABASE_URL — see services/__tests__/fixtures/real-db.ts.
 */
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { and, eq } from 'drizzle-orm';

import {
  campaigns,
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
import { PLAYER_COMBAT_HEALING_SPELLS } from '../../../../../shared/player-combat-spells';
import { healingChipIntent } from '../../../../../shared/test-fixtures/spell-chip-casts';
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

const USER_PREFIX = 'healing-spells-2271-user-';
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
const { combatRoutes } = await importWithRealDb(() => import('../combat/index.js'));
const { heldFightSpells } = await importWithRealDb(
  () => import('../../../services/dm/held-fight-spells.js'),
);

if (!hasRealDb) {
  console.warn('[healing-spells-2271] SKIPPED: set TEST_DATABASE_URL to run these.');
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const CURE = PLAYER_COMBAT_HEALING_SPELLS[0];
const WORD = PLAYER_COMBAT_HEALING_SPELLS[1];
const MASS = PLAYER_COMBAT_HEALING_SPELLS[2];

describeWithDb('healing spells in a fight (#2271)', () => {
  const app = hasRealDb ? createRequestPipelineApp().use(combatRoutes) : (null as never);
  const db = hasRealDb ? realDb() : (null as never);
  const seeded: Array<{ campaignId: string; characterIds: string[]; sessionId: string }> = [];
  let fight: {
    encounterId: string;
    sessionId: string;
    addaId: string;
    bramId: string;
    wolfId: string;
    addaSheet: string;
    bramSheet: string;
  };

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

  const cast = (intent: unknown) =>
    call('POST', `/v1/combat/${fight.encounterId}/intent`, {
      source: 'dm',
      intent,
      dmStartedAt: 1730000000000,
      origin: 'action_bar',
    });

  /** Adda, a level 9 Cleric (Wisdom 16), her companion Bram beside her, and a wolf. */
  const seedFight = async () => {
    const [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('2271-camp') })
      .returning({ id: campaigns.id });
    const sheets = await db
      .insert(characters)
      .values([
        {
          userId,
          campaignId,
          name: 'Adda',
          class: 'Cleric',
          level: 9,
          cantrips: 'Sacred Flame',
          preparedSpells: 'Cure Wounds, Healing Word, Mass Healing Word, Bless',
        },
        { userId, campaignId, name: 'Bram Stone', class: 'Fighter', level: 9 },
      ])
      .returning({ id: characters.id, name: characters.name });
    const addaSheet = sheets.find((row) => row.name === 'Adda')!.id;
    const bramSheet = sheets.find((row) => row.name !== 'Adda')!.id;
    await db.insert(characterStats).values(
      [addaSheet, bramSheet].map((characterId) => ({
        characterId,
        wisdom: 16,
        currentHitPoints: 10,
        maxHitPoints: 100,
        armorClass: 12,
        speed: 30,
      })),
    );
    await db.insert(characterSpellSlots).values(
      [1, 2, 3, 4, 5].map((spellLevel) => ({
        characterId: addaSheet,
        spellLevel,
        totalSlots: 2,
        usedSlots: 0,
      })),
    );
    const [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId: addaSheet, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    seeded.push({ campaignId, characterIds: [addaSheet, bramSheet], sessionId });
    const [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const person = { encounterId, initiative: 10, armorClass: 12, maxHp: 100, speed: 30 };
    const rows = await db
      .insert(combatParticipants)
      .values([
        {
          ...person,
          characterId: addaSheet,
          name: 'Adda',
          participantType: 'player',
          turnOrder: 0,
        },
        {
          ...person,
          characterId: bramSheet,
          name: 'Bram Stone',
          participantType: 'player',
          turnOrder: 1,
        },
        { ...person, name: 'Wolf', participantType: 'monster', turnOrder: 2 },
      ])
      .returning({ id: combatParticipants.id, turnOrder: combatParticipants.turnOrder });
    const [addaId, bramId, wolfId] = [0, 1, 2].map(
      (order) => rows.find((row) => row.turnOrder === order)!.id,
    );
    await db.insert(combatParticipantStatus).values(
      [addaId, bramId, wolfId].map((participantId) => ({
        participantId,
        currentHp: 10,
        maxHp: 100,
        isConscious: true,
      })),
    );
    fight = { encounterId, sessionId, addaId, bramId, wolfId, addaSheet, bramSheet };
    await saveBoard({ bramX: 4 });
  };

  /** Adda stands at (3, 3), the wolf far off at (11, 9). */
  const saveBoard = async ({ bramX, wall }: { bramX: number; wall?: boolean }) => {
    const { sessionId, addaId, bramId, wolfId } = fight;
    await db.delete(tacticalMaps).where(eq(tacticalMaps.sessionId, sessionId));
    const id = crypto.randomUUID();
    const entity = { size: 'medium' as const, speedFeet: 30, movementRemaining: 30 };
    const state: TacticalMap = {
      id,
      sessionId,
      width: 20,
      height: 10,
      round: 1,
      sceneDescription: 'A yard',
      cells: Array.from({ length: 10 }, () =>
        Array.from({ length: 20 }, (_, x) => ({
          terrain: wall && x === 5 ? ('wall' as const) : ('floor' as const),
          blocksMovement: !!wall && x === 5,
          blocksSight: !!wall && x === 5,
          cover: 0 as const,
          elevation: 0,
        })),
      ),
      entities: [
        { ...entity, id: addaId, slug: 'adda', x: 3, y: 3, type: 'pc' },
        { ...entity, id: bramId, slug: 'bram-stone', x: bramX, y: 3, type: 'pc' },
        { ...entity, id: wolfId, slug: 'wolf', x: 11, y: 9, type: 'monster' },
      ],
      pendingDmCorrection: '',
      pendingDmFacts: [],
      pendingDmFactActions: [],
      dmSilentTurns: 0,
    };
    await db.insert(tacticalMaps).values({ id, sessionId, state, active: true });
  };

  const setStatus = (
    participantId: string,
    values: Partial<typeof combatParticipantStatus.$inferInsert>,
  ) =>
    db
      .update(combatParticipantStatus)
      .set(values)
      .where(eq(combatParticipantStatus.participantId, participantId));
  const statusOf = async (participantId: string) =>
    (
      await db
        .select()
        .from(combatParticipantStatus)
        .where(eq(combatParticipantStatus.participantId, participantId))
    )[0];
  const sheetHpOf = async (characterId: string) =>
    (
      await db
        .select({ hp: characterStats.currentHitPoints })
        .from(characterStats)
        .where(eq(characterStats.characterId, characterId))
    )[0].hp;
  const usedSlots = async (): Promise<number[]> =>
    (
      await db
        .select()
        .from(characterSpellSlots)
        .where(eq(characterSpellSlots.characterId, fight.addaSheet))
        .orderBy(characterSpellSlots.spellLevel)
    ).map((row) => row.usedSlots);
  const turnOf = async (participantId: string) =>
    (
      await db
        .select({
          action: combatParticipants.actionUsed,
          bonus: combatParticipants.bonusActionUsed,
        })
        .from(combatParticipants)
        .where(eq(combatParticipants.id, participantId))
    )[0];
  const pendingFacts = async (): Promise<string[]> =>
    (
      (
        await db
          .select({ state: tacticalMaps.state })
          .from(tacticalMaps)
          .where(eq(tacticalMaps.sessionId, fight.sessionId))
      )[0].state as TacticalMap
    ).pendingDmFacts ?? [];
  const spellChips = async (): Promise<Json[]> => {
    const legal = await call('GET', `/v1/combat/${fight.encounterId}/legal-actions`);
    expect(legal.status).toBe(200);
    return (legal.json.actions as Json[]).filter((action) => action.type === 'spell');
  };

  /** A refusal spends nothing and heals nobody. */
  const expectRefusal = async (answer: { status: number; json: Json }, words: string) => {
    expect(answer.status, JSON.stringify(answer.json)).toBe(422);
    expect(JSON.stringify(answer.json)).toContain(words);
  };

  beforeEach(async () => {
    if (hasRealDb) await seedFight();
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    for (const row of seeded) {
      await db.delete(tacticalMaps).where(eq(tacticalMaps.sessionId, row.sessionId));
      await db.delete(gameSessions).where(eq(gameSessions.id, row.sessionId));
      for (const id of row.characterIds) await db.delete(characters).where(eq(characters.id, id));
      await db.delete(campaigns).where(eq(campaigns.id, row.campaignId));
    }
    await closeRealDb();
  });

  // SRD 5.1: Cure Wounds 1d8 (+1d8 a slot), Healing Word 1d4 (+1d4), Mass Healing Word 1d4 (+1d4).
  test.each([
    { spell: CURE, slot: 1, dice: 1, sides: 8, bonus: false },
    { spell: CURE, slot: 2, dice: 2, sides: 8, bonus: false },
    { spell: CURE, slot: 5, dice: 5, sides: 8, bonus: false },
    { spell: WORD, slot: 1, dice: 1, sides: 4, bonus: true },
    { spell: WORD, slot: 3, dice: 3, sides: 4, bonus: true },
    { spell: MASS, slot: 3, dice: 1, sides: 4, bonus: true },
    { spell: MASS, slot: 5, dice: 3, sides: 4, bonus: true },
  ])(
    '$spell.name with a level $slot slot: $dice d$sides + 3, one slot, one action',
    async ({ spell, slot, dice, sides, bonus }) => {
      const { addaId, bramId, bramSheet } = fight;
      const targets = spell === MASS ? [addaId, bramId] : [bramId];
      const answer = await cast(healingChipIntent(addaId, targets, spell, slot));
      expect(answer.status, JSON.stringify(answer.json)).toBe(200);
      const outcomes = answer.json.result.results as Json[];
      expect(outcomes).toHaveLength(targets.length);
      for (const [index, targetId] of targets.entries()) {
        const { healing, targetNewHp } = outcomes[index];
        expect(healing).toMatchObject({ dice: `${dice}d${sides}`, modifier: 3 });
        expect(healing.rolled).toBeGreaterThanOrEqual(dice + 3);
        expect(healing.rolled).toBeLessThanOrEqual(dice * sides + 3);
        expect(healing.restored).toBe(healing.rolled);
        expect(targetNewHp).toBe(10 + healing.rolled);
        expect((await statusOf(targetId)).currentHp).toBe(targetNewHp);
      }
      // The sheet moves with the fight.
      expect(await sheetHpOf(bramSheet)).toBe(outcomes.at(-1)!.targetNewHp);
      expect(await usedSlots()).toEqual([1, 2, 3, 4, 5].map((level) => (level === slot ? 1 : 0)));
      expect(await turnOf(addaId)).toEqual({ action: !bonus, bonus });
    },
  );

  test('the engine line and the DM fact say how much and the new hit points', async () => {
    const { addaId, bramId } = fight;
    const intent = healingChipIntent(addaId, [bramId]);
    const answer = await cast(intent);
    const [{ healing, targetNewHp }] = answer.json.result.results as Json[];
    const words = `Bram Stone regains ${healing.restored} hit points (1d8 + 3 = ${healing.rolled}) and is now at ${targetNewHp} HP.`;
    const [part] = formatCombatEngineParts(
      { actor_id: addaId, action_type: 'cast_spell', target_ids: [bramId] },
      answer.json.result,
      [
        { id: addaId, name: 'Adda', participantType: 'player' },
        { id: bramId, name: 'Bram Stone', participantType: 'player' },
      ],
    );
    expect(part.line).toBe(`⚙️ Engine: Adda cast Cure Wounds at Bram Stone — HEALS. ${words}`);
    expect(part.card).toMatchObject({ badge: { word: 'HEALS' }, effect: words });
    expect((await pendingFacts()).join('\n')).toContain(words);
  });

  test('healing stops at the maximum', async () => {
    const { addaId } = fight;
    await setStatus(addaId, { currentHp: 99 });
    const answer = await cast(healingChipIntent(addaId, [addaId]));
    expect(answer.json.result.results[0]).toMatchObject({
      targetNewHp: 100,
      healing: { restored: 1 },
    });
    expect((await statusOf(addaId)).currentHp).toBe(100);
  });

  // #2261: the Life cleric (SRD 5.1). The levels are Cleric levels, not hero levels.
  const makeCleric = async (
    clericLevel: number,
    { domain = 'Life Domain', fighterLevel = 0 }: { domain?: string; fighterLevel?: number } = {},
  ) => {
    await db
      .update(characters)
      .set({
        level: clericLevel + fighterLevel,
        classLevels: fighterLevel
          ? [
              { className: 'Cleric', level: clericLevel },
              { className: 'Fighter', level: fighterLevel },
            ]
          : null,
      })
      .where(eq(characters.id, fight.addaSheet));
    await db.insert(characterSubclasses).values({
      characterId: fight.addaSheet,
      className: 'Cleric',
      subclassName: domain,
      chosenAtLevel: 1,
    });
  };

  test.each([
    { spell: CURE, slot: 1, extra: 3 },
    { spell: CURE, slot: 2, extra: 4 },
    { spell: WORD, slot: 5, extra: 7 },
    { spell: MASS, slot: 3, extra: 5 },
  ])(
    'Disciple of Life: $spell.name with a level $slot slot gives each creature $extra more',
    async ({ spell, slot, extra }) => {
      const { addaId, bramId } = fight;
      await makeCleric(1);
      const targets = spell === MASS ? [addaId, bramId] : [bramId];
      const answer = await cast(healingChipIntent(addaId, targets, spell, slot));
      expect(answer.status, JSON.stringify(answer.json)).toBe(200);
      const outcomes = answer.json.result.results as Json[];
      expect(outcomes).toHaveLength(targets.length);
      for (const [index, targetId] of targets.entries()) {
        const { healing, targetNewHp } = outcomes[index];
        expect(healing.disciple).toBe(extra);
        expect(healing.restored).toBe(healing.rolled + extra);
        expect(healing.blessedHealer).toBeUndefined();
        expect((await statusOf(targetId)).currentHp).toBe(10 + healing.rolled + extra);
        expect(targetNewHp).toBe(10 + healing.rolled + extra);
      }
      expect((await pendingFacts()).join('\n')).toContain(` (+${extra} Disciple of Life)`);
    },
  );

  test('a Cleric of another domain gets no Disciple of Life', async () => {
    const { addaId, bramId } = fight;
    await makeCleric(9, { domain: 'War Domain' });
    const [{ healing }] = (await cast(healingChipIntent(addaId, [bramId]))).json.result.results;
    expect(healing).not.toHaveProperty('disciple');
    expect(healing.restored).toBe(healing.rolled);
  });

  test('Blessed Healer: the cleric regains 2 + the slot level once, and the line says so', async () => {
    const { addaId, bramId, addaSheet } = fight;
    await makeCleric(6);
    const answer = await cast(healingChipIntent(addaId, [bramId], CURE, 2));
    const [{ healing }] = answer.json.result.results as Json[];
    expect(healing.blessedHealer).toEqual({ name: 'Adda', restored: 4, newHp: 14 });
    expect((await statusOf(addaId)).currentHp).toBe(14);
    expect(await sheetHpOf(addaSheet)).toBe(14);
    const words = `(+4 Disciple of Life) and is now at ${10 + healing.restored} HP. Adda regains 4 hit points (Blessed Healer) and is now at 14 HP.`;
    const [part] = formatCombatEngineParts(
      { actor_id: addaId, action_type: 'cast_spell', target_ids: [bramId] },
      answer.json.result,
      [
        { id: addaId, name: 'Adda', participantType: 'player' },
        { id: bramId, name: 'Bram Stone', participantType: 'player' },
      ],
    );
    expect(part.line).toContain(words);
    expect((await pendingFacts()).join('\n')).toContain(words);
  });

  test('Blessed Healer counts one time for Mass Healing Word on both of them', async () => {
    const { addaId, bramId } = fight;
    await makeCleric(6);
    const answer = await cast(healingChipIntent(addaId, [addaId, bramId], MASS, 3));
    const [own, other] = answer.json.result.results as Json[];
    expect(own.healing.blessedHealer).toBeUndefined();
    expect(other.healing.blessedHealer.restored).toBe(5);
    const now = 10 + own.healing.restored + 5;
    expect(own.targetNewHp).toBe(now);
    expect((await statusOf(addaId)).currentHp).toBe(now);
  });

  test.each([
    { name: 'Cleric 5', level: 5, self: false, hp: 10 },
    { name: 'Cleric 5 / Fighter 4', level: 5, fighterLevel: 4, self: false, hp: 10 },
    { name: 'a spell on the cleric alone', level: 6, self: true, hp: 10 },
    { name: 'a cleric at full health', level: 6, self: false, hp: 100 },
  ])('no Blessed Healer: $name', async ({ level, fighterLevel, self, hp }) => {
    const { addaId, bramId } = fight;
    await makeCleric(level, { fighterLevel });
    await setStatus(addaId, { currentHp: hp });
    const answer = await cast(healingChipIntent(addaId, [self ? addaId : bramId]));
    const [{ healing }] = answer.json.result.results as Json[];
    expect(healing.disciple).toBe(3);
    expect(healing.blessedHealer).toBeUndefined();
    expect((await statusOf(addaId)).currentHp).toBe(self ? hp + healing.restored : hp);
  });

  test('Supreme Healing: the dice are at their highest at Cleric 17, and not at 16', async () => {
    const { addaId, bramId } = fight;
    await makeCleric(17);
    const answer = await cast(healingChipIntent(addaId, [bramId], CURE, 5));
    expect(answer.json.result.results[0].healing).toMatchObject({
      dice: '5d8',
      rolled: 43,
      disciple: 7,
      restored: 50,
      supreme: true,
    });
    expect((await pendingFacts()).join('\n')).toContain('(5d8 + 3 = 43, Supreme Healing)');
    await seedFight();
    await makeCleric(16);
    const [{ healing }] = (await cast(healingChipIntent(fight.addaId, [fight.bramId]))).json.result
      .results;
    expect(healing.supreme).toBeUndefined();
  });

  test('a dying companion wakes and the death saves end', async () => {
    const { addaId, bramId } = fight;
    await setStatus(bramId, {
      currentHp: 0,
      isConscious: false,
      deathSavesFailures: 2,
      deathSavesSuccesses: 1,
    });
    const answer = await cast(healingChipIntent(addaId, [bramId], WORD));
    expect(answer.status, JSON.stringify(answer.json)).toBe(200);
    expect(answer.json.result.results[0].healing.woke).toBe(true);
    expect(await statusOf(bramId)).toMatchObject({
      currentHp: answer.json.result.results[0].healing.rolled,
      isConscious: true,
      deathSavesFailures: 0,
      deathSavesSuccesses: 0,
    });
    expect((await pendingFacts()).join('\n')).toContain('Bram Stone wakes up.');
  });

  test.each([
    {
      name: 'a dead companion',
      status: { currentHp: 0, isConscious: false, deathSavesFailures: 3 },
      words: 'dead',
    },
    { name: 'an undead creature', type: 'undead', words: 'does nothing for undead and constructs' },
    { name: 'a construct', type: 'Construct', words: 'does nothing for undead and constructs' },
    {
      name: 'a companion at full health',
      status: { currentHp: 100 },
      words: 'Bram Stone is already at full health',
    },
    { name: 'a companion 10 feet away', bramX: 5, words: 'out of its 5-foot reach' },
  ])(
    'Cure Wounds on $name is refused and costs nothing',
    async ({ status, type, bramX, words }) => {
      const { addaId, bramId } = fight;
      if (status) await setStatus(bramId, status);
      if (type) {
        await db
          .update(combatParticipants)
          .set({ creatureType: type })
          .where(eq(combatParticipants.id, bramId));
      }
      if (bramX) await saveBoard({ bramX });
      const before = (await statusOf(bramId)).currentHp;
      await expectRefusal(await cast(healingChipIntent(addaId, [bramId])), words);
      expect((await statusOf(bramId)).currentHp).toBe(before);
      expect(await usedSlots()).toEqual([0, 0, 0, 0, 0]);
      expect(await turnOf(addaId)).toEqual({ action: false, bonus: false });
    },
  );

  test('Healing Word reaches 60 feet, not 65, and not through a wall', async () => {
    const { addaId, bramId } = fight;
    await saveBoard({ bramX: 16 });
    await expectRefusal(
      await cast(healingChipIntent(addaId, [bramId], WORD)),
      'out of its 60-foot reach',
    );
    await saveBoard({ bramX: 8, wall: true });
    await expectRefusal(
      await cast(healingChipIntent(addaId, [bramId], WORD)),
      'you cannot see Bram Stone',
    );
    expect(await usedSlots()).toEqual([0, 0, 0, 0, 0]);
    await saveBoard({ bramX: 15 });
    expect((await cast(healingChipIntent(addaId, [bramId], WORD))).status).toBe(200);
  });

  test.each([
    {
      name: 'dead',
      status: { currentHp: 0, isConscious: false, deathSavesFailures: 3 },
      bramX: 4,
      why: 'dead',
    },
    { name: 'out of reach', status: {}, bramX: 16, why: 'out of reach' },
  ])(
    'Mass Healing Word passes over a companion who is $name and heals the others',
    async ({ status, bramX, why }) => {
      const { addaId, bramId } = fight;
      await setStatus(bramId, { currentHp: 10, ...status });
      await saveBoard({ bramX });
      const before = (await statusOf(bramId)).currentHp;
      const intent = healingChipIntent(addaId, [bramId, addaId], MASS, 3);
      const answer = await cast(intent);
      expect(answer.status, JSON.stringify(answer.json)).toBe(200);
      // The results stay in the order of the targets.
      const [bram, adda] = answer.json.result.results as Json[];
      expect(bram.healing).toEqual({ passedOver: why });
      expect(adda.healing.restored).toBeGreaterThan(0);
      expect((await statusOf(bramId)).currentHp).toBe(before);
      expect(await usedSlots()).toEqual([0, 0, 1, 0, 0]);
      const [line] = formatCombatEngineParts(
        { actor_id: addaId, action_type: 'cast_spell', target_ids: intent.targetIds },
        answer.json.result,
        [{ id: bramId, name: 'Bram Stone', participantType: 'player' }],
      );
      expect(line.line).toBe(`⚙️ Engine: Mass Healing Word: Bram Stone gets nothing: ${why}.`);
      expect((await pendingFacts()).join('\n')).toContain(`Bram Stone gets nothing: ${why}.`);
    },
  );

  test('Mass Healing Word that reaches nobody who is hurt is refused and costs nothing', async () => {
    const { addaId, bramId } = fight;
    await setStatus(addaId, { currentHp: 100 });
    await saveBoard({ bramX: 16 });
    await expectRefusal(
      await cast(healingChipIntent(addaId, [bramId, addaId], MASS, 3)),
      'nobody that it reaches is hurt',
    );
    expect(await usedSlots()).toEqual([0, 0, 0, 0, 0]);
  });

  test('one creature for each cast: a second target is refused', async () => {
    const { addaId, bramId } = fight;
    await expectRefusal(
      await cast(healingChipIntent(addaId, [addaId, bramId])),
      'it heals at most one creature',
    );
  });

  test('a cast with no slot named spends the lowest slot left, one time', async () => {
    const { addaId, bramId, addaSheet } = fight;
    await db
      .update(characterSpellSlots)
      .set({ usedSlots: 2 })
      .where(
        and(eq(characterSpellSlots.characterId, addaSheet), eq(characterSpellSlots.spellLevel, 1)),
      );
    const { slotLevel: _slotLevel, ...typed } = healingChipIntent(addaId, [bramId]);
    const answer = await cast(typed);
    expect(answer.status, JSON.stringify(answer.json)).toBe(200);
    expect(answer.json.result.results[0].healing.dice).toBe('2d8');
    expect(await usedSlots()).toEqual([2, 1, 0, 0, 0]);
    await expectRefusal(await cast(typed), 'Action already used');
    expect(await usedSlots()).toEqual([2, 1, 0, 0, 0]);
  });

  test('a typed "I heal Bram": the sheet gives the spells, and the board names reach the engine', async () => {
    const { sessionId, bramId } = fight;
    expect(await heldFightSpells(sessionId, userId)).toEqual([
      'sacred-flame',
      'cure-wounds',
      'healing-word',
      'mass-healing-word',
    ]);
    expect(await heldFightSpells(sessionId, 'another-user')).toEqual([]);
    // What the reply carries for a typed heal (declared-heal-2271.test.ts): board names, no slot.
    const answer = await call('POST', `/v1/combat/${fight.encounterId}/intent`, {
      source: 'dm',
      intent: {
        type: 'spell',
        actorId: 'adda',
        targetIds: ['bram-stone'],
        spellId: 'cure-wounds',
        spellName: 'Cure Wounds',
      },
      dmStartedAt: 1730000000000,
      origin: 'typed',
    });
    expect(answer.status, JSON.stringify(answer.json)).toBe(200);
    expect((await statusOf(bramId)).currentHp).toBeGreaterThan(10);
    expect(await usedSlots()).toEqual([1, 0, 0, 0, 0]);
  });

  test('the bonus-action spell rule: after Healing Word the action casts only a cantrip', async () => {
    const { addaId, bramId, wolfId } = fight;
    expect((await cast(healingChipIntent(addaId, [bramId], WORD))).status).toBe(200);
    await expectRefusal(
      await cast(healingChipIntent(addaId, [bramId])),
      'your action can cast only a cantrip',
    );
    expect(
      (await spellChips()).filter((chip) => !chip.narrated).map((chip) => chip.spellId),
    ).toEqual(['sacred-flame']);
    const cantrip = await cast({
      type: 'spell',
      actorId: addaId,
      targetIds: [wolfId],
      spellId: 'sacred-flame',
      spellName: 'Sacred Flame',
    });
    expect(cantrip.status, JSON.stringify(cantrip.json)).toBe(200);
    expect(await usedSlots()).toEqual([1, 0, 0, 0, 0]);
  });

  test('the other way round: after Cure Wounds a bonus-action spell waits for the next turn', async () => {
    const { addaId, bramId, encounterId } = fight;
    expect((await cast(healingChipIntent(addaId, [bramId]))).status).toBe(200);
    expect((await spellChips()).filter((chip) => !chip.narrated)).toEqual([]);
    await expectRefusal(
      await cast(healingChipIntent(addaId, [bramId], WORD)),
      'a bonus-action spell must wait for your next turn',
    );
    // Her next turn: the entry of the last round does not count.
    await db
      .update(combatEncounters)
      .set({ currentRound: 2 })
      .where(eq(combatEncounters.id, encounterId));
    expect((await cast(healingChipIntent(addaId, [bramId], WORD))).status).toBe(200);
  });

  test('the action bar offers each healing spell on the hurt party members it reaches', async () => {
    const { addaId, bramId } = fight;
    await setStatus(bramId, { currentHp: 4 });
    const heals = (await spellChips()).filter((chip) => chip.spellId !== 'sacred-flame');
    expect(heals).toEqual([
      {
        type: 'spell',
        label: 'Cast Cure Wounds',
        spellId: 'cure-wounds',
        slotLevel: 1,
        slotsLeft: 2,
        targetIds: [bramId, addaId],
      },
      {
        type: 'spell',
        label: 'Cast Healing Word',
        spellId: 'healing-word',
        slotLevel: 1,
        slotsLeft: 2,
        targetIds: [bramId, addaId],
      },
      {
        type: 'spell',
        label: 'Cast Mass Healing Word: Bram Stone, Adda',
        spellId: 'mass-healing-word',
        slotLevel: 3,
        slotsLeft: 2,
        groupTargetIds: [bramId, addaId],
      },
      // Bless keeps its old row.
      { type: 'spell', label: 'Bless', spellId: 'bless', narrated: true },
    ]);
    // Bram 10 feet away: the touch spell offers Adda alone.
    await saveBoard({ bramX: 5 });
    expect((await spellChips()).find((chip) => chip.spellId === 'cure-wounds')?.targetIds).toEqual([
      addaId,
    ]);
    // Nobody hurt: no healing chip.
    await setStatus(bramId, { currentHp: 100 });
    await setStatus(addaId, { currentHp: 100 });
    expect(
      (await spellChips()).filter((chip) => !chip.narrated).map((chip) => chip.spellId),
    ).toEqual(['sacred-flame']);
  });
});
