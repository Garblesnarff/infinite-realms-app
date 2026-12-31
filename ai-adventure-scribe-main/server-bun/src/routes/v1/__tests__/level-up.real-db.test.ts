/**
 * #2213: the Level Up button, on the real route and a real database.
 *
 * The hero is built the way a premade is: POST /v1/characters at level 4, which gives it 2,700
 * XP. The fight XP is what `awardCombatVictoryXp` adds (8,400 for The Jersey Devil), written here
 * to the same column. Auth is stubbed; the services are not.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL — see fixtures/real-db.ts.
 */
import { afterAll, beforeAll, expect, it, mock } from 'bun:test';
import { eq, inArray, sql } from 'drizzle-orm';

import {
  campaigns,
  characterEquipment,
  characterFeatures,
  characterLevelChoices,
  characters,
  characterSpells,
  characterSpellSlots,
  characterStats,
  characterSubclasses,
  classes,
  classFeaturesLibrary,
  combatEncounters,
  combatParticipants,
  gameSessions,
  levelProgression,
  classSpells,
  spells,
} from '../../../../../db/schema/index';
import { SRD_SUBCLASSES } from '../../../../../shared/level-up-choices';
import { LONGEST_SPELL_LINE, spellLine } from '../../../../../shared/spell-lines';
import {
  LONGEST_PLAIN_TEXT,
  subclassFeatureWords,
} from '../../../../../shared/subclass-feature-lines';
import {
  ABILITY_SCORE_CHOICE_BODY,
  EXPERTISE_CHOICE_BODY,
  FIGHTING_STYLE_CHOICE_BODY,
  HUNTERS_PREY_CHOICE_BODY,
  INVOCATION_CHOICE_BODY,
  METAMAGIC_CHOICE_BODY,
  SPELL_CHOICE_BODY,
  SUBCLASS_CHOICE_BODY,
} from '../../../../../shared/test-fixtures/level-choice';
import { LEVEL_UP_BODY, SET_LEVEL_BODY } from '../../../../../shared/test-fixtures/level-up';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
  grantLegendPlan,
} from '../../../services/__tests__/fixtures/real-db.ts';

import type { LevelChoices } from '../../../../../shared/level-up-choices';
import type { EngineMetamagicId } from '../../../../../shared/metamagic-options';

let userId = '';

mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId, email: 'user@example.test', plan: 'free' },
    error: null,
  }),
}));

if (hasRealDb) {
  process.env.CORS_ORIGIN ??= 'http://localhost:5173';
  process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
  process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';
  process.env.PORT ??= '8888';
}

describeWithDb('POST /v1/characters/:id/level-up (#2213)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  let request: (path: string, body: unknown, method?: string) => Promise<Response>;
  let get: (path: string) => Promise<Response>;

  beforeAll(async () => {
    userId = testId('level-up-user');
    await grantLegendPlan(userId);
    const app = await importWithRealDb(async () => {
      const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
      const { charactersRoutes } = await import('../characters.js');
      const { classFeaturesRoutes } = await import('../class-features.js');
      return createRequestPipelineApp().use(charactersRoutes).use(classFeaturesRoutes);
    });
    get = (path) => app.handle(new Request(`http://localhost${path}`));
    request = (path, body, method = 'POST') =>
      app.handle(
        new Request(`http://localhost${path}`, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    await db.delete(campaigns).where(eq(campaigns.userId, userId));
    await closeRealDb();
  });

  const createHero = async (className: string, level: number, subclass?: string) => {
    const [campaign] = await db
      .insert(campaigns)
      .values({ userId, name: testId('camp') })
      .returning({ id: campaigns.id });
    const created = await request('/v1/characters', {
      name: testId('hero'),
      race: 'Dwarf',
      subrace: 'Hill Dwarf',
      class: className,
      ...(subclass ? { subclass } : {}),
      // As the wizard sends it: a Fighter has a Fighting Style from level 1.
      ...(className === 'Fighter' ? { fighting_styles: ['archery'] } : {}),
      level,
      campaign_id: campaign.id,
      stats: {
        strength: 16,
        dexterity: 12,
        constitution: 16,
        intelligence: 10,
        wisdom: 16,
        charisma: 10,
      },
    });
    expect(created.status, await created.clone().text()).toBe(201);
    const { id } = (await created.json()) as { id: string };
    return { id, campaignId: campaign.id };
  };
  const setXp = (id: string, experiencePoints: number) =>
    db.update(characters).set({ experiencePoints }).where(eq(characters.id, id));
  const read = async (id: string) => {
    const [hero] = await db.select().from(characters).where(eq(characters.id, id));
    const [stats] = await db
      .select()
      .from(characterStats)
      .where(eq(characterStats.characterId, id));
    const slots = await db
      .select()
      .from(characterSpellSlots)
      .where(eq(characterSpellSlots.characterId, id));
    const features = await db
      .select({ name: classFeaturesLibrary.featureName })
      .from(characterFeatures)
      .innerJoin(classFeaturesLibrary, eq(characterFeatures.featureId, classFeaturesLibrary.id))
      .where(eq(characterFeatures.characterId, id))
      .orderBy(classFeaturesLibrary.featureName, classFeaturesLibrary.id);
    return {
      level: hero.level,
      xp: hero.experiencePoints,
      maxHp: stats.maxHitPoints,
      hp: stats.currentHitPoints,
      slots: Object.fromEntries(slots.map((slot) => [slot.spellLevel, slot.totalSlots])),
      features: features.map((feature) => feature.name),
    };
  };
  const press = (id: string) => request(`/v1/characters/${id}/level-up`, LEVEL_UP_BODY);
  const setLevel = (id: string, level: unknown = SET_LEVEL_BODY.level) =>
    request(`/v1/characters/${id}/level`, { ...SET_LEVEL_BODY, level });
  const setMode = (campaignId: string, levelingMode: string) =>
    db.update(campaigns).set({ rulesConfig: { levelingMode } }).where(eq(campaigns.id, campaignId));

  it('a level down and up again does not heal a hurt hero', async () => {
    const { id } = await createHero('Fighter', 8);
    const read = async () =>
      (
        await db
          .select({ now: characterStats.currentHitPoints, max: characterStats.maxHitPoints })
          .from(characterStats)
          .where(eq(characterStats.characterId, id))
      )[0];
    const { max } = await read();
    const hurt = max - 10;
    await db
      .update(characterStats)
      .set({ currentHitPoints: hurt })
      .where(eq(characterStats.characterId, id));
    expect((await setLevel(id, 7)).status).toBe(200);
    const lower = await read();
    // The damage stays the same: 10 below the maximum at each level.
    expect(lower.max).toBeLessThan(max);
    expect(lower.now).toBe(lower.max - 10);
    expect((await setLevel(id, 8)).status).toBe(200);
    expect(await read()).toEqual({ now: hurt, max });
  });

  it('gives one level for each press, keeps the XP, and stops at the XP', async () => {
    const { id } = await createHero('Fighter', 4);
    await db
      .update(characterStats)
      .set({ currentHitPoints: 10 })
      .where(eq(characterStats.characterId, id));
    const before = await read(id);
    // Hill Dwarf Fighter, CON 16: 14 at level 1, then 10 a level.
    expect([before.level, before.xp, before.maxHp]).toEqual([4, 2700, 44]);
    await setXp(id, 2700 + 8400);

    const first = await press(id);
    expect(first.status, await first.clone().text()).toBe(200);
    expect(await first.json()).toEqual({ newLevel: 5, hpGained: 10 });
    const after = await read(id);
    expect([after.level, after.xp, after.maxHp, after.hp]).toEqual([5, 11100, 54, 20]);
    expect(before.features).not.toContain('Extra Attack');
    expect(after.features).toContain('Extra Attack');
    const [progression] = await db
      .select({ level: levelProgression.currentLevel })
      .from(levelProgression)
      .where(eq(levelProgression.characterId, id));
    expect(progression.level).toBe(5);

    // 11,100 is below the level 6 threshold, 14,000.
    const second = await press(id);
    expect(second.status).toBe(422);
    expect((await read(id)).level).toBe(5);
  });

  it('raises a caster’s spell slots, and two presses at once give one level each', async () => {
    const { id } = await createHero('Cleric', 4);
    await setXp(id, 14000);
    const statuses = (await Promise.all([press(id), press(id)])).map((response) => response.status);
    expect(statuses).toEqual([200, 200]);
    const after = await read(id);
    // Two levels of XP were waiting: 4 → 6. Hill Dwarf Cleric, CON 16: 12 + 5 × 9.
    expect([after.level, after.maxHp]).toEqual([6, 57]);
    expect(after.slots).toEqual({ 1: 4, 2: 3, 3: 3 });
  });

  it('the end of a fight says the level-up is ready, and only then', async () => {
    const { awardCombatVictoryXp } = await import('../../../services/combat/combat-xp.js');
    const notices: string[] = [];
    const win = async (xpValue: number, classLevels?: unknown, levelingMode = 'xp') => {
      const { id, campaignId } = await createHero('Fighter', 4);
      await setMode(campaignId, levelingMode);
      if (classLevels) {
        await db.update(characters).set({ classLevels }).where(eq(characters.id, id));
      }
      const [session] = await db
        .insert(gameSessions)
        .values({ campaignId, characterId: id, sessionNumber: 1, status: 'active' })
        .returning({ id: gameSessions.id });
      const [encounter] = await db
        .insert(combatEncounters)
        .values({ sessionId: session.id, status: 'completed', currentRound: 1 })
        .returning({ id: combatEncounters.id });
      const seat = { encounterId: encounter.id, armorClass: 15, maxHp: 44, speed: 25 };
      await db.insert(combatParticipants).values([
        {
          ...seat,
          characterId: id,
          name: 'Hero',
          participantType: 'player',
          initiative: 10,
          turnOrder: 0,
        },
        {
          ...seat,
          name: 'Devil',
          participantType: 'monster',
          initiative: 5,
          turnOrder: 1,
          xpValue,
        },
      ]);
      await awardCombatVictoryXp(
        { encounterId: encounter.id, sessionId: session.id, userId },
        { noticeWriter: async (line) => void notices.push(line.text) },
      );
    };

    await win(100);
    await win(8400);
    await win(8400, [
      { className: 'Fighter', level: 3 },
      { className: 'Wizard', level: 1 },
    ]);
    expect(notices[0]).not.toContain('can level up');
    expect(notices[1]).toContain('can level up: press Level Up on the character sheet.');
    // The button refuses a hero with two classes, so the line does not offer it.
    expect(notices[2]).not.toContain('can level up');
    // Nor in a milestone campaign.
    await win(8400, undefined, 'milestone');
    expect(notices[3]).toContain('XP');
    expect(notices[3]).not.toContain('can level up');
  });

  it('Quick Level Set gives what the same number of Level Ups gives, and takes it back', async () => {
    const { id: stepped } = await createHero('Cleric', 4);
    await setXp(stepped, 23000);
    for (let count = 0; count < 3; count += 1) expect((await press(stepped)).status).toBe(200);

    const { id } = await createHero('Cleric', 4);
    const before = await read(id);
    const up = await setLevel(id, 7);
    expect(up.status, await up.clone().text()).toBe(200);
    // Hill Dwarf Cleric, CON 16: 9 for each level.
    expect(await up.json()).toEqual({ oldLevel: 4, newLevel: 7, hitPointsGained: 27 });
    expect(await read(id)).toEqual(await read(stepped));

    expect((await setLevel(id, 4)).status).toBe(200);
    expect(await read(id)).toEqual(before);
    const [progression] = await db
      .select()
      .from(levelProgression)
      .where(eq(levelProgression.characterId, id));
    expect([progression.currentLevel, progression.currentXp]).toEqual([4, 2700]);
  });

  it('a lower level takes back the domain spells of the lost levels, not a spell the player picked', async () => {
    const { id } = await createHero('Cleric', 3);
    await db.insert(characterSubclasses).values({
      characterId: id,
      className: 'Cleric',
      subclassName: 'Life Domain',
      chosenAtLevel: 1,
    });
    const spellsOf = async () => {
      const rows = await db
        .select({ name: spells.name, always: characterSpells.isAlwaysPrepared })
        .from(characterSpells)
        .innerJoin(spells, eq(characterSpells.spellId, spells.id))
        .where(eq(characterSpells.characterId, id));
      const [hero] = await db.select().from(characters).where(eq(characters.id, id));
      const always = rows.filter((row) => row.always).map((row) => row.name);
      return { rows, always: always.sort(), known: hero.knownSpells?.split(',').sort() };
    };
    const [picked] = await db.select().from(spells).where(eq(spells.name, 'Revivify')).limit(1);
    const [cleric] = await db.select().from(classes).where(eq(classes.name, 'Cleric')).limit(1);
    await db
      .insert(characterSpells)
      .values({ characterId: id, spellId: picked.id, sourceClassId: cleric.id });

    expect((await setLevel(id, 5)).status).toBe(200);
    const raised = await spellsOf();
    expect(raised.always).toEqual(expect.arrayContaining(['Beacon of Hope', 'Bless', 'Revivify']));
    expect((await setLevel(id, 3)).status).toBe(200);
    const lowered = await spellsOf();
    expect(lowered.always).toContain('Bless');
    expect(lowered.always).not.toContain('Beacon of Hope');
    expect(lowered.known).not.toContain('Beacon of Hope');
    expect(lowered.rows).toContainEqual({ name: 'Revivify', always: false });
    expect(lowered.rows.map((row) => row.name)).not.toContain('Beacon of Hope');
    // Up again gives them again.
    expect((await setLevel(id, 5)).status).toBe(200);
    expect((await spellsOf()).always).toEqual(raised.always);
  });

  it('a set level keeps rolled hit points, a hero at 0, the XP on top and the choices made', async () => {
    const { id } = await createHero('Fighter', 1);
    await db
      .update(characterStats)
      .set({ maxHitPoints: 20, currentHitPoints: 0 })
      .where(eq(characterStats.characterId, id));
    await setXp(id, 7000);
    expect((await setLevel(id)).status).toBe(200);
    expect(await read(id)).toMatchObject({ level: 5, xp: 7000, maxHp: 60, hp: 0 });

    const choices = `/v1/characters/${id}/level-choices`;
    const raised = await request(choices, {
      kind: 'ability-score',
      level: 4,
      increases: { strength: 2 },
    });
    expect(raised.status).toBe(200);
    // Down and up again: the raise stays and is not owed a second time.
    expect((await setLevel(id, 3)).status).toBe(200);
    expect((await setLevel(id, 5)).status).toBe(200);
    const { owed } = (await (await get(choices)).json()) as LevelChoices;
    expect(owed.map((entry) => entry.kind)).toEqual(['subclass']);
    // The lower level put the XP at its own threshold.
    expect(await read(id)).toMatchObject({ level: 5, xp: 6500, maxHp: 60, hp: 0 });
  });

  it('a milestone campaign refuses the button for XP and takes a set level', async () => {
    const { id, campaignId } = await createHero('Fighter', 4);
    await setXp(id, 6500);
    await setMode(campaignId, 'milestone');
    const refused = await press(id);
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ details: { reason: 'milestone' } });
    const choicesOf = async () =>
      (await (await get(`/v1/characters/${id}/level-choices`)).json()) as LevelChoices;
    expect((await choicesOf()).milestone).toBe(true);
    expect((await read(id)).level).toBe(4);
    expect((await setLevel(id)).status).toBe(200);
    expect((await read(id)).level).toBe(5);

    await setXp(id, 14000);
    await setMode(campaignId, 'xp');
    expect((await choicesOf()).milestone).toBeUndefined();

    // The campaign that the hero plays now counts, not the one it was made in.
    const other = await createHero('Fighter', 1);
    await setMode(other.campaignId, 'milestone');
    await db.insert(gameSessions).values({
      campaignId: other.campaignId,
      characterId: id,
      sessionNumber: 1,
      status: 'active',
    });
    expect((await press(id)).status).toBe(422);
    await setMode(other.campaignId, 'xp');
    expect((await press(id)).status).toBe(200);
  });

  it('refuses a level that is not one, a fight, two classes and another player’s hero', async () => {
    const { id, campaignId } = await createHero('Fighter', 4);
    const before = await read(id);
    for (const level of [0, 21, 4.5, 'five', null]) {
      expect((await setLevel(id, level)).status, String(level)).toBe(422);
    }
    // The same level again writes nothing.
    expect(await (await setLevel(id, 4)).json()).toEqual({
      oldLevel: 4,
      newLevel: 4,
      hitPointsGained: 0,
    });
    const [session] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId: id, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    const [encounter] = await db
      .insert(combatEncounters)
      .values({ sessionId: session.id, status: 'active', currentRound: 1, currentTurnOrder: 0 })
      .returning({ id: combatEncounters.id });
    await db.insert(combatParticipants).values({
      encounterId: encounter.id,
      characterId: id,
      name: 'Hero',
      participantType: 'player',
      turnOrder: 0,
      initiative: 10,
      armorClass: 15,
      maxHp: 44,
      speed: 25,
    });
    expect((await setLevel(id)).status).toBe(422);
    await db
      .update(combatEncounters)
      .set({ status: 'completed' })
      .where(eq(combatEncounters.id, encounter.id));

    const classLevels = [
      { className: 'Fighter', level: 3 },
      { className: 'Wizard', level: 1 },
    ];
    await db.update(characters).set({ classLevels }).where(eq(characters.id, id));
    expect((await setLevel(id)).status).toBe(422);
    await db.update(characters).set({ classLevels: null }).where(eq(characters.id, id));

    const owner = userId;
    userId = testId('someone-else');
    expect((await setLevel(id)).status).toBe(404);
    userId = owner;
    expect(await read(id)).toEqual(before);
  });

  it('two set levels and a Level Up at the same moment leave one whole result', async () => {
    const { id } = await createHero('Cleric', 4);
    await setXp(id, 6500);
    const replies = await Promise.all([setLevel(id, 7), press(id), setLevel(id, 7)]);
    expect(replies.filter((reply) => reply.status >= 500)).toEqual([]);
    const after = await read(id);
    // 12 at level 1 and 9 for each level, whatever the order was.
    expect(after.maxHp).toBe(12 + 9 * (after.level - 1));
  });

  it('refuses during a fight and for another player’s hero', async () => {
    const { id, campaignId } = await createHero('Fighter', 4);
    await setXp(id, 6500);
    const [session] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId: id, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    const [encounter] = await db
      .insert(combatEncounters)
      .values({ sessionId: session.id, status: 'active', currentRound: 1, currentTurnOrder: 0 })
      .returning({ id: combatEncounters.id });
    await db.insert(combatParticipants).values({
      encounterId: encounter.id,
      characterId: id,
      name: 'Hero',
      participantType: 'player',
      turnOrder: 0,
      initiative: 10,
      armorClass: 15,
      maxHp: 44,
      speed: 25,
    });
    const inFight = await press(id);
    expect(inFight.status).toBe(422);
    expect((await read(id)).level).toBe(4);

    await db.delete(gameSessions).where(eq(gameSessions.id, session.id));
    const owner = userId;
    userId = testId('someone-else');
    const other = await press(id);
    userId = owner;
    expect(other.status).toBe(404);
    expect((await read(id)).level).toBe(4);
  });

  // ---- #2232: the choices a level gives ----

  const choicesPath = (id: string) => `/v1/characters/${id}/level-choices`;
  const choose = (id: string, body: unknown = ABILITY_SCORE_CHOICE_BODY) =>
    request(choicesPath(id), body);
  const owedBy = async (id: string) => {
    const response = await get(choicesPath(id));
    expect(response.status, await response.clone().text()).toBe(200);
    const { owed } = (await response.json()) as { owed: { kind: string; level: number }[] };
    return owed.map((entry) => `${entry.kind} ${entry.level}`);
  };
  const levelTo = async (id: string, level: number) => {
    await setXp(id, 355000);
    while ((await read(id)).level < level) expect((await press(id)).status).toBe(200);
  };
  const statsOf = async (id: string) =>
    (await db.select().from(characterStats).where(eq(characterStats.characterId, id)))[0];

  it('owes what the levels taken in play gave, and not what the starting scores include', async () => {
    const { id } = await createHero('Fighter', 4);
    // Level 4 is in the starting scores of a hero made at level 4.
    expect(await owedBy(id)).toEqual(['subclass 3']);
    await levelTo(id, 8);
    expect(await owedBy(id)).toEqual(['subclass 3', 'ability-score 6', 'ability-score 8']);
    expect((await choose(id)).status).toBe(422);
  });

  it('+2 Constitution gives hit points for every level, keeps rolled ones, and is taken once', async () => {
    const { id } = await createHero('Fighter', 1);
    await levelTo(id, 5);
    // Four hit points above the average, as earlier rolls leave them.
    await db
      .update(characterStats)
      .set({ maxHitPoints: 58, currentHitPoints: 20 })
      .where(eq(characterStats.characterId, id));

    const statuses = (await Promise.all([choose(id), choose(id)])).map((r) => r.status);
    expect(statuses.sort()).toEqual([200, 422]);
    const stats = await statsOf(id);
    // CON 16 → 18 is +1 for each of 5 levels.
    expect([stats.constitution, stats.maxHitPoints, stats.currentHitPoints]).toEqual([18, 63, 25]);
    expect(await owedBy(id)).toEqual(['subclass 3']);
    const [row] = await db
      .select()
      .from(characterLevelChoices)
      .where(eq(characterLevelChoices.characterId, id));
    expect([row.className, row.classLevel, row.choice]).toEqual([
      'Fighter',
      4,
      { constitution: 2 },
    ]);

    // A hero at 0 hit points does not wake up.
    const { id: downed } = await createHero('Fighter', 1);
    await levelTo(downed, 4);
    await db
      .update(characterStats)
      .set({ currentHitPoints: 0 })
      .where(eq(characterStats.characterId, downed));
    expect((await choose(downed)).status).toBe(200);
    expect((await statsOf(downed)).currentHitPoints).toBe(0);
  });

  it('an old wizard tab does not write the starting scores over a raise', async () => {
    const { id } = await createHero('Fighter', 1);
    await levelTo(id, 4);
    const wizardSave = {
      strength: 16,
      dexterity: 12,
      constitution: 16,
      intelligence: 10,
      wisdom: 16,
      charisma: 10,
    };
    const put = (body: unknown) =>
      request(`/v1/characters/${id}/stats`, body, 'PUT').then((res) =>
        expect(res.status).toBe(200),
      );
    // Before a raise the wizard still sets the scores.
    await put({ ...wizardSave, strength: 15 });
    expect((await statsOf(id)).strength).toBe(15);

    expect((await choose(id, ABILITY_SCORE_CHOICE_BODY)).status).toBe(200);
    const raised = await statsOf(id);
    await put(wizardSave);
    const after = await statsOf(id);
    expect({ con: after.constitution, str: after.strength, hp: after.maxHitPoints }).toEqual({
      con: 18,
      str: 15,
      hp: raised.maxHitPoints,
    });
  });

  it('gives the picker the scores and the hit points that Constitution would add', async () => {
    const { id } = await createHero('Fighter', 1);
    expect(await (await get(choicesPath(id))).json()).toEqual({ owed: [] });
    await levelTo(id, 4);
    await db
      .update(characterStats)
      .set({ constitution: 15 })
      .where(eq(characterStats.characterId, id));
    expect(await (await get(choicesPath(id))).json()).toEqual({
      owed: [
        { kind: 'subclass', level: 3 },
        { kind: 'ability-score', level: 4 },
      ],
      subclass: {
        name: 'Champion',
        features: [
          {
            name: 'Improved Critical',
            level: 3,
            description: 'Your weapon attacks score a critical hit on a roll of 19 or 20.',
          },
        ],
      },
      abilityScores: {
        className: 'Fighter',
        scores: {
          strength: 16,
          dexterity: 12,
          constitution: 15,
          intelligence: 10,
          wisdom: 16,
          charisma: 10,
        },
        // 15 → 16 and 15 → 17 both give +1 for each of 4 levels.
        constitutionHitPoints: [4, 4],
      },
    });
  });

  it('armour class follows the raised scores, with and without armour', async () => {
    const { id: monk } = await createHero('Monk', 1);
    await levelTo(monk, 4);
    // DEX 12, WIS 16: 10 + 1 + 3.
    expect((await statsOf(monk)).armorClass).toBe(14);
    const raised = await choose(monk, {
      ...ABILITY_SCORE_CHOICE_BODY,
      increases: { dexterity: 2 },
    });
    expect(raised.status, await raised.clone().text()).toBe(200);
    expect(await raised.json()).toEqual({
      raised: { dexterity: 14 },
      hitPointsGained: 0,
      owed: [{ kind: 'subclass', level: 3 }],
    });
    expect((await statsOf(monk)).armorClass).toBe(15);

    const { id: fighter } = await createHero('Fighter', 1);
    await db
      .insert(characterEquipment)
      .values({ characterId: fighter, itemName: 'Chain Mail', itemType: 'armor', equipped: true });
    await levelTo(fighter, 4);
    await choose(fighter, { ...ABILITY_SCORE_CHOICE_BODY, increases: { dexterity: 2 } });
    expect((await statsOf(fighter)).armorClass).toBe(16);
  });

  it('refuses what the hero does not owe or may not take, and changes nothing', async () => {
    const { id, campaignId } = await createHero('Fighter', 1);
    await levelTo(id, 4);
    await db.update(characterStats).set({ strength: 19 }).where(eq(characterStats.characterId, id));
    const before = await statsOf(id);
    const body = ABILITY_SCORE_CHOICE_BODY;
    const refused: [string, unknown][] = [
      ['a level not reached', { ...body, level: 6 }],
      ['a level that gives none', { ...body, level: 3 }],
      ['above 20', { ...body, increases: { strength: 2 } }],
      ['+3', { ...body, increases: { constitution: 3 } }],
      ['+3 and -1', { ...body, increases: { constitution: 3, charisma: -1 } }],
      ['three scores', { ...body, increases: { constitution: 1, wisdom: 1, charisma: 1 } }],
      ['nothing', { ...body, increases: {} }],
      ['half a point', { ...body, increases: { constitution: 1.5, wisdom: 0.5 } }],
      ['a number as text', { ...body, increases: { constitution: 'two' } }],
      ['a score that is not an ability', { ...body, increases: { maxHitPoints: 2 } }],
      ['an unknown kind', { ...body, kind: 'feat' }],
    ];
    for (const [name, bad] of refused) {
      expect((await choose(id, bad)).status, name).toBe(422);
    }

    const owner = userId;
    userId = testId('someone-else');
    expect((await choose(id)).status).toBe(404);
    expect((await get(choicesPath(id))).status).toBe(404);
    userId = owner;

    const [session] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId: id, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    const [encounter] = await db
      .insert(combatEncounters)
      .values({ sessionId: session.id, status: 'active', currentRound: 1, currentTurnOrder: 0 })
      .returning({ id: combatEncounters.id });
    await db.insert(combatParticipants).values({
      encounterId: encounter.id,
      characterId: id,
      name: 'Hero',
      participantType: 'player',
      turnOrder: 0,
      initiative: 10,
      armorClass: 15,
      maxHp: 44,
      speed: 25,
    });
    expect((await choose(id)).status).toBe(422);
    const inCombat = async () =>
      ((await (await get(choicesPath(id))).json()) as LevelChoices).inCombat;
    expect(await inCombat()).toBe(true);
    await db
      .update(combatEncounters)
      .set({ status: 'completed' })
      .where(eq(combatEncounters.id, encounter.id));
    expect(await inCombat()).toBeUndefined();

    expect(await statsOf(id)).toEqual(before);
    expect(await owedBy(id)).toEqual(['subclass 3', 'ability-score 4']);
  });

  const subclassFeatures = async (id: string, subclassName: string) =>
    (
      await db
        .select({ name: classFeaturesLibrary.featureName })
        .from(characterFeatures)
        .innerJoin(classFeaturesLibrary, eq(characterFeatures.featureId, classFeaturesLibrary.id))
        .where(
          sql`${characterFeatures.characterId} = ${id} and ${classFeaturesLibrary.subclassName} = ${subclassName}`,
        )
    )
      .map((row) => row.name)
      .sort();

  it('the picker has a short line for every subclass feature, and names the picks the game lacks', async () => {
    const lacking: string[] = [];
    for (const [className, subclassName] of Object.entries(SRD_SUBCLASSES)) {
      const rows = await db
        .select({
          name: classFeaturesLibrary.featureName,
          description: classFeaturesLibrary.description,
        })
        .from(classFeaturesLibrary)
        .where(
          sql`${classFeaturesLibrary.className} = ${className} and ${classFeaturesLibrary.subclassName} = ${subclassName}`,
        );
      expect(rows.length, subclassName).toBeGreaterThan(3);
      for (const row of rows) {
        const words = subclassFeatureWords(subclassName, row);
        expect(words.line.length, row.name).toBeLessThanOrEqual(LONGEST_PLAIN_TEXT);
        if (words.pickNotInGame) lacking.push(row.name);
      }
    }
    expect(lacking.sort()).toEqual([
      'Additional Fighting Style',
      'Additional Magical Secrets',
      'Bonus Proficiencies',
      'Defensive Tactics',
      'Dragon Ancestor',
      'Multiattack',
      "Superior Hunter's Defense",
    ]);
  });

  it('a late subclass gives every feature up to the level, and only once', async () => {
    const { id } = await createHero('Fighter', 1);
    await levelTo(id, 7);
    // A level taken before Level Up kept class_levels in step: the hero's level counts.
    await db
      .update(characters)
      .set({ classLevels: [{ className: 'Fighter', level: 1 }] })
      .where(eq(characters.id, id));
    const offer = (await (await get(choicesPath(id))).json()) as LevelChoices;
    expect(offer.owed[0]).toEqual({ kind: 'subclass', level: 3 });
    expect(offer.subclass?.name).toBe('Champion');
    expect(offer.subclass?.features.map((feature) => [feature.name, feature.level])).toEqual([
      ['Improved Critical', 3],
      ['Remarkable Athlete', 7],
    ]);
    expect(offer.subclass?.features.every((feature) => feature.description.length > 0)).toBe(true);

    const before = await statsOf(id);
    const replies = await Promise.all([
      choose(id, SUBCLASS_CHOICE_BODY),
      choose(id, SUBCLASS_CHOICE_BODY),
    ]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 422]);
    expect(await owedBy(id)).toEqual(['ability-score 4', 'ability-score 6']);
    expect(await subclassFeatures(id, 'Champion')).toEqual([
      'Improved Critical',
      'Remarkable Athlete',
    ]);
    const rows = await db
      .select()
      .from(characterSubclasses)
      .where(eq(characterSubclasses.characterId, id));
    expect(rows.map((row) => [row.subclassName, row.chosenAtLevel])).toEqual([['Champion', 7]]);
    // Champion changes no hit points and no AC.
    const after = await statsOf(id);
    expect([after.maxHitPoints, after.armorClass]).toEqual([
      before.maxHitPoints,
      before.armorClass,
    ]);
  });

  it('Draconic Resilience: +1 hit point for each level and AC 13 + DEX', async () => {
    const { id } = await createHero('Sorcerer', 5);
    const before = await statsOf(id);
    const reply = await choose(id, {
      kind: 'subclass',
      level: 1,
      subclassName: 'Draconic Bloodline',
    });
    expect(reply.status, await reply.clone().text()).toBe(200);
    expect(((await reply.json()) as { hitPointsGained: number }).hitPointsGained).toBe(5);
    const after = await statsOf(id);
    expect(after.maxHitPoints).toBe(before.maxHitPoints + 5);
    expect(after.currentHitPoints).toBe(before.currentHitPoints + 5);
    expect([before.armorClass, after.armorClass]).toEqual([11, 14]);
  });

  it('two subclass requests at the same moment, one on each route, give the hit points once', async () => {
    const { id } = await createHero('Sorcerer', 5);
    const before = await statsOf(id);
    const older = () =>
      request(`/v1/class-features/characters/${id}/subclass`, {
        className: 'Sorcerer',
        subclassName: 'Draconic Bloodline',
        level: 5,
      });
    const newer = () =>
      choose(id, { kind: 'subclass', level: 1, subclassName: 'Draconic Bloodline' });
    // Hold the hero row, so that every request is past its first reads when it is let go.
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const holder = db.transaction(async (tx) => {
      await tx.select().from(characters).where(eq(characters.id, id)).for('update');
      await held;
    });
    const waiting = Promise.all([older(), newer(), older(), older()]);
    await Bun.sleep(300);
    release();
    await holder;
    const replies = await waiting;
    const statuses = replies.map((reply) => reply.status);
    expect(statuses.filter((status) => status < 300)).toHaveLength(1);
    // Each loser is told no; none dies in a deadlock.
    expect(statuses.filter((status) => status >= 500)).toEqual([]);
    expect((await statsOf(id)).maxHitPoints).toBe(before.maxHitPoints + 5);
  });

  it('refuses a subclass the hero does not owe or may not take', async () => {
    const { id } = await createHero('Fighter', 3);
    const { id: cleric } = await createHero('Cleric', 4);
    // The wizard's choice string alone counts for a domain that has features.
    await db
      .update(characters)
      .set({ classFeatures: { 'divine-domain': { choice: 'War Domain: battle' } } })
      .where(eq(characters.id, cleric));
    const { id: veteran } = await createHero('Fighter', 5);
    await db.insert(characterSubclasses).values({
      characterId: veteran,
      className: 'Fighter',
      subclassName: 'Battle Master',
      chosenAtLevel: 3,
    });
    const { id: novice } = await createHero('Fighter', 2);

    for (const [hero, change] of [
      [id, { subclassName: 'Battle Master' }],
      [id, { subclassName: 'Thief' }],
      [id, { subclassName: 'champion' }],
      [id, { subclassName: '' }],
      [id, { level: 7 }],
      [cleric, { level: 1, subclassName: 'Life Domain' }],
      [veteran, {}],
      [novice, {}],
    ] as const) {
      const reply = await choose(hero, { ...SUBCLASS_CHOICE_BODY, ...change });
      expect(reply.status, JSON.stringify(change)).toBe(422);
    }
    expect(await subclassFeatures(id, 'Champion')).toEqual([]);
    expect(await owedBy(veteran)).toEqual([]);
    // #2327: this Cleric has no cantrip at all, so the first level that owes one is level 1.
    expect(await owedBy(cleric)).toEqual(['cantrips 1']);

    // The older subclass route no longer believes the level it is sent.
    const early = await request(`/v1/class-features/characters/${novice}/subclass`, {
      className: 'Fighter',
      subclassName: 'Champion',
      level: 20,
    });
    expect(early.ok).toBe(false);
    expect(await subclassFeatures(novice, 'Champion')).toEqual([]);
  });

  /** A hero that holds these spells, saved through the route the creation wizard uses. */
  const createCaster = async (
    className: string,
    level: number,
    names: string[],
    race: { race: string; subrace?: string } = { race: 'Human' },
  ) => {
    const { id } = await createHero(className, level);
    await db
      .update(characters)
      .set({ race: race.race, subrace: race.subrace ?? null })
      .where(eq(characters.id, id));
    const rows = await db.select().from(spells).where(inArray(spells.name, names));
    expect(rows).toHaveLength(names.length);
    const saved = await request(`/v1/characters/${id}/spells`, {
      spells: rows.map((row) => row.id),
      className,
    });
    expect(saved.status, await saved.clone().text()).toBe(200);
    return id;
  };
  const spellColumns = async (id: string) => {
    const [row] = await db.select().from(characters).where(eq(characters.id, id));
    return {
      cantrips: (row.cantrips ?? '').split(',').filter(Boolean).sort(),
      known: (row.knownSpells ?? '').split(',').filter(Boolean).sort(),
    };
  };
  const spellsOwed = async (id: string) =>
    ((await (await get(choicesPath(id))).json()) as LevelChoices).owed.filter(
      (entry) => entry.kind === 'cantrips' || entry.kind === 'spells',
    );
  const WIZARD_CANTRIPS = ['Fire Bolt', 'Mage Hand', 'Light'];
  const WIZARD_BOOK = ['Sleep', 'Alarm', 'Mage Armor', 'Detect Magic', 'Grease', 'Identify'];

  const preyRows = (id: string) =>
    db.select().from(characterLevelChoices).where(eq(characterLevelChoices.characterId, id));
  const sheetPicks = async (id: string) =>
    (
      (await (await get(`/v1/class-features/characters/${id}/features`)).json()) as {
        picks?: Record<string, string[]>;
      }
    ).picks;

  it("Hunter's Prey is owed right after the subclass, once, and the sheet names the pick", async () => {
    const { id } = await createHero('Ranger', 1);
    await levelTo(id, 2);
    expect(await owedBy(id)).not.toContain('hunters-prey 3');
    await levelTo(id, 3);
    expect((await choose(id, HUNTERS_PREY_CHOICE_BODY)).status).toBe(422);
    const taken = await choose(id, { ...SUBCLASS_CHOICE_BODY, subclassName: 'Hunter' });
    expect(taken.status, await taken.clone().text()).toBe(200);
    expect(await owedBy(id)).toContain('hunters-prey 3');
    expect(await sheetPicks(id)).toBeUndefined();

    const replies = await Promise.all([
      choose(id, HUNTERS_PREY_CHOICE_BODY),
      choose(id, HUNTERS_PREY_CHOICE_BODY),
    ]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 422]);
    expect(await owedBy(id)).not.toContain('hunters-prey 3');
    expect((await preyRows(id)).map((row) => [row.classLevel, row.kind, row.choice])).toEqual([
      [3, 'hunters-prey', { option: 'colossus-slayer' }],
    ]);
    expect(await sheetPicks(id)).toEqual({ "Hunter's Prey": ['Colossus Slayer'] });
  });

  it("a hero made as a Hunter of level 5 or 7 owes Hunter's Prey, and others never do", async () => {
    for (const level of [5, 7]) {
      const { id } = await createHero('Ranger', level, 'Hunter');
      expect(await owedBy(id)).toContain('hunters-prey 3');
      expect((await choose(id, HUNTERS_PREY_CHOICE_BODY)).status).toBe(200);
      expect(await owedBy(id)).not.toContain('hunters-prey 3');
    }
    const { id: fighter } = await createHero('Fighter', 5, 'Champion');
    expect(await owedBy(fighter)).toEqual([]);
    expect((await choose(fighter, HUNTERS_PREY_CHOICE_BODY)).status).toBe(422);
    const { id: noSubclass } = await createHero('Ranger', 5);
    expect(await owedBy(noSubclass)).not.toContain('hunters-prey 3');
  });

  it("refuses a Hunter's Prey option that is not built, and a hero who has one changes it once", async () => {
    const { id } = await createHero('Ranger', 5, 'Hunter');
    const body = HUNTERS_PREY_CHOICE_BODY;
    for (const bad of [
      { ...body, option: 'giant-killer' },
      { ...body, option: 'horde-breaker' },
      { ...body, option: 'Colossus Slayer' },
      { ...body, option: ['colossus-slayer'] },
      { ...body, level: 7 },
      { kind: 'hunters-prey', level: 3 },
    ]) {
      expect((await choose(id, bad)).status, JSON.stringify(bad)).toBe(422);
    }
    const owner = userId;
    userId = testId('someone-else');
    expect((await choose(id, body)).status).toBe(404);
    userId = owner;
    const picks = async () =>
      (await preyRows(id)).filter((row) => row.kind === 'hunters-prey').map((row) => row.choice);
    expect(await picks()).toEqual([]);

    await db.insert(characterLevelChoices).values({
      characterId: id,
      className: 'Ranger',
      classLevel: 3,
      kind: 'hunters-prey',
      choice: { option: 'giant-killer' },
    });
    expect(await owedEntry(id, 'hunters-prey')).toEqual({
      kind: 'hunters-prey',
      level: 3,
      held: 'giant-killer',
    });
    expect((await choose(id, body)).status).toBe(200);
    expect(await picks()).toEqual([{ option: 'colossus-slayer' }]);
    expect((await choose(id, body)).status).toBe(422);
  });

  const setCantrips = (id: string, cantrips: string) =>
    db.update(characters).set({ cantrips }).where(eq(characters.id, id));
  const invocationsOwed = async (id: string) =>
    ((await (await get(choicesPath(id))).json()) as LevelChoices).owed.find(
      ({ kind }) => kind === 'invocations',
    );

  it('a Warlock owes the invocations that the game has, from level 2, and learns one once', async () => {
    const { id } = await createHero('Warlock', 1);
    await setCantrips(id, 'eldritch-blast,chill-touch');
    expect(await invocationsOwed(id)).toBeUndefined();
    expect((await choose(id, INVOCATION_CHOICE_BODY)).status).toBe(422);
    await levelTo(id, 2);
    expect(await invocationsOwed(id)).toEqual({
      kind: 'invocations',
      level: 2,
      count: 1,
      waiting: 1,
    });
    const replies = await Promise.all([
      choose(id, INVOCATION_CHOICE_BODY),
      choose(id, INVOCATION_CHOICE_BODY),
    ]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 422]);
    expect(await invocationsOwed(id)).toBeUndefined();
    expect((await preyRows(id)).map((row) => [row.classLevel, row.kind, row.choice])).toEqual([
      [2, 'invocations', { options: ['agonizing-blast'] }],
    ]);
    expect(await sheetPicks(id)).toEqual({ 'Eldritch Invocations': ['Agonizing Blast'] });
    await levelTo(id, 5);
    expect(await invocationsOwed(id)).toBeUndefined();
  });

  it('a Fiend of level 7 has four open picks, and one without Eldritch Blast is not asked', async () => {
    const { id } = await createHero('Warlock', 7, 'The Fiend');
    await setCantrips(id, 'chill-touch');
    expect(await invocationsOwed(id)).toBeUndefined();
    expect((await choose(id, INVOCATION_CHOICE_BODY)).status).toBe(422);
    await setCantrips(id, 'Eldritch Blast');
    expect(await invocationsOwed(id)).toMatchObject({ level: 2, count: 1, waiting: 3 });
    const { id: fighter } = await createHero('Fighter', 5, 'Champion');
    await setCantrips(fighter, 'eldritch-blast');
    expect(await invocationsOwed(fighter)).toBeUndefined();
    expect((await choose(fighter, INVOCATION_CHOICE_BODY)).status).toBe(422);
  });

  it('refuses an invocation that is not built, two of one, and another player', async () => {
    const { id } = await createHero('Warlock', 5);
    await setCantrips(id, 'eldritch-blast');
    const body = INVOCATION_CHOICE_BODY;
    for (const bad of [
      { ...body, options: ['devils-sight'] },
      { ...body, options: ['agonizing-blast', 'agonizing-blast'] },
      { ...body, options: ['agonizing-blast', 'repelling-blast'] },
      { ...body, options: ['Agonizing Blast'] },
      { ...body, options: ['x'.repeat(5000)] },
      { ...body, options: [] },
      { ...body, options: 'agonizing-blast' },
      { ...body, level: 5 },
    ]) {
      expect((await choose(id, bad)).status, JSON.stringify(bad).slice(0, 80)).toBe(422);
    }
    const owner = userId;
    userId = testId('someone-else');
    expect((await choose(id, body)).status).toBe(404);
    userId = owner;
    expect((await preyRows(id)).filter((row) => row.kind === 'invocations')).toEqual([]);
    expect((await choose(id, body)).status).toBe(200);
  });

  const set = (id: string, values: Partial<typeof characters.$inferInsert>) =>
    db.update(characters).set(values).where(eq(characters.id, id));
  const heroRow = async (id: string) =>
    (await db.select().from(characters).where(eq(characters.id, id)))[0];
  const owedEntry = async (id: string, kind: string) =>
    ((await (await get(choicesPath(id))).json()) as LevelChoices).owed.find(
      (entry) => entry.kind === kind,
    );

  it('a Paladin and a Ranger owe a Fighting Style at level 2, and Defense raises the armor class', async () => {
    for (const className of ['Paladin', 'Ranger']) {
      const { id } = await createHero(className, 1);
      await db
        .insert(characterEquipment)
        .values({ characterId: id, itemName: 'Chain Mail', itemType: 'armor', equipped: true });
      expect(await owedEntry(id, 'fighting-style')).toBeUndefined();
      expect((await choose(id, FIGHTING_STYLE_CHOICE_BODY)).status).toBe(422);
      await levelTo(id, 2);
      expect(await owedEntry(id, 'fighting-style')).toEqual({
        kind: 'fighting-style',
        level: 2,
        className,
        held: [],
      });
      const replies = await Promise.all([
        choose(id, FIGHTING_STYLE_CHOICE_BODY),
        choose(id, FIGHTING_STYLE_CHOICE_BODY),
      ]);
      expect(replies.map((reply) => reply.status).sort()).toEqual([200, 422]);
      expect((await heroRow(id)).fightingStyles).toEqual(['defense']);
      expect(await owedEntry(id, 'fighting-style')).toBeUndefined();
      // Chain mail 16, and 1 for Defense.
      expect((await statsOf(id)).armorClass).toBe(17);
    }
  });

  it('refuses a style of another class, an unbuilt one, one the hero has, and another player', async () => {
    const { id } = await createHero('Paladin', 2);
    const body = FIGHTING_STYLE_CHOICE_BODY;
    for (const style of ['archery', 'protection', 'Defense', '', 'x'.repeat(5000)]) {
      expect((await choose(id, { ...body, style })).status, style.slice(0, 20)).toBe(422);
    }
    expect((await choose(id, { ...body, style: ['defense'] })).status).toBe(422);
    const owner = userId;
    userId = testId('someone-else');
    expect((await choose(id, body)).status).toBe(404);
    userId = owner;
    expect((await heroRow(id)).fightingStyles).toBeNull();
    // Fighter 1 gave Defense; Paladin 2 gives another one.
    await set(id, {
      level: 3,
      fightingStyles: ['Defense'],
      classLevels: [
        { className: 'Fighter', level: 1 },
        { className: 'Paladin', level: 2 },
      ],
    });
    expect((await choose(id, body)).status).toBe(422);
    expect((await choose(id, { ...body, style: 'dueling' })).status).toBe(200);
    expect((await heroRow(id)).fightingStyles).toEqual(['Defense', 'dueling']);
  });

  it('a premade Fighter with no style on the sheet owes the one of level 1', async () => {
    const { id } = await createHero('Fighter', 5, 'Champion');
    await set(id, { fightingStyles: null });
    expect(await owedBy(id)).toEqual(['fighting-style 1']);
  });

  it('a Rogue at 6 and a Bard at 3 and 10 owe Expertise in skills that they have', async () => {
    const { id: rogue } = await createHero('Rogue', 1);
    await set(rogue, {
      skillProficiencies: 'Stealth, Acrobatics, Perception, Deception',
      expertiseProficiencies: 'Stealth, Acrobatics',
    });
    await levelTo(rogue, 5);
    expect(await owedEntry(rogue, 'expertise')).toBeUndefined();
    await levelTo(rogue, 6);
    expect(await owedEntry(rogue, 'expertise')).toEqual({
      kind: 'expertise',
      level: 6,
      count: 2,
      offer: ['Perception', 'Deception'],
    });

    const { id } = await createHero('Bard', 1);
    await set(id, { skillProficiencies: 'Stealth,Persuasion,Arcana,Insight,History' });
    await levelTo(id, 2);
    expect(await owedEntry(id, 'expertise')).toBeUndefined();
    await levelTo(id, 3);
    const body = EXPERTISE_CHOICE_BODY;
    for (const skills of [
      ['Stealth', 'Stealth'],
      ['Stealth', 'Persuasion', 'Arcana'],
      ['Athletics'],
      ['stealth'],
      [],
    ]) {
      expect((await choose(id, { ...body, skills })).status, skills.join()).toBe(422);
    }
    // One now, one later.
    expect((await choose(id, { ...body, skills: ['Stealth'] })).status).toBe(200);
    expect(await owedEntry(id, 'expertise')).toMatchObject({ level: 3, count: 1 });
    expect((await choose(id, body)).status).toBe(422);
    expect((await choose(id, { ...body, skills: ['Persuasion'] })).status).toBe(200);
    expect((await heroRow(id)).expertiseProficiencies).toBe('Stealth,Persuasion');
    expect(await owedEntry(id, 'expertise')).toBeUndefined();
    await levelTo(id, 10);
    expect(await owedEntry(id, 'expertise')).toMatchObject({ level: 10, count: 2 });
  });

  it('a Sorcerer owes Metamagic at 3, 10 and 17, and the other notes on the sheet stay', async () => {
    const { id } = await createHero('Sorcerer', 1);
    const notes = { traits: ['Brave'], inspiration: true, custom: 1 };
    await set(id, { personalityNotes: JSON.stringify(notes) });
    await levelTo(id, 2);
    expect(await owedEntry(id, 'metamagic')).toBeUndefined();
    await levelTo(id, 3);
    expect(await owedEntry(id, 'metamagic')).toMatchObject({ level: 3, count: 2 });
    const body = METAMAGIC_CHOICE_BODY;
    for (const options of [['subtle'], ['empowered', 'empowered'], ['haste'], []]) {
      expect((await choose(id, { ...body, options })).status, options.join()).toBe(422);
    }
    expect((await choose(id, body)).status).toBe(200);
    expect(JSON.parse((await heroRow(id)).personalityNotes!)).toEqual({
      ideals: [],
      bonds: [],
      flaws: [],
      ...notes,
      metamagicOptions: ['empowered', 'quickened'],
    });
    await levelTo(id, 9);
    expect(await owedEntry(id, 'metamagic')).toBeUndefined();
    await levelTo(id, 10);
    expect(await owedEntry(id, 'metamagic')).toEqual({
      kind: 'metamagic',
      level: 10,
      count: 1,
      offer: ['distant', 'heightened'],
    });
    await levelTo(id, 17);
    expect(await owedEntry(id, 'metamagic')).toMatchObject({ level: 10, count: 2 });
  });

  it('a Sorcerer set from 10 to 9 keeps two options in a fight, saves a note, and gets the third back', async () => {
    const { id } = await createHero('Sorcerer', 10);
    const options: EngineMetamagicId[] = ['distant', 'empowered', 'quickened'];
    expect((await choose(id, { ...METAMAGIC_CHOICE_BODY, options })).status).toBe(200);
    expect((await setLevel(id, 9)).status).toBe(200);
    const { metamagicOptionsLedger } = await import('../../../services/combat/resource-ledger.js');
    expect(await metamagicOptionsLedger(id)).toEqual(['distant', 'empowered']);
    const save = (metamagicOptions: string[]) =>
      request(
        `/v1/characters/${id}`,
        { personality_notes: JSON.stringify({ traits: ['New note'], metamagicOptions }) },
        'PUT',
      );
    const saved = await save(options);
    expect(saved.status, await saved.clone().text()).toBe(200);
    expect(JSON.parse((await heroRow(id)).personalityNotes!)).toMatchObject({
      traits: ['New note'],
      metamagicOptions: options,
    });
    // It is not a way to a fourth option.
    expect((await save([...options, 'heightened'])).status).toBe(400);
    expect(await owedEntry(id, 'metamagic')).toBeUndefined();
    expect((await setLevel(id, 10)).status).toBe(200);
    expect(await metamagicOptionsLedger(id)).toEqual(options);
  });

  it('the usual choices stand before the picks inside a feature', async () => {
    const { id } = await createHero('Ranger', 1);
    await levelTo(id, 4);
    expect((await choose(id, { ...SUBCLASS_CHOICE_BODY, subclassName: 'Hunter' })).status).toBe(
      200,
    );
    expect((await owedBy(id)).map((entry) => entry.split(' ')[0])).toEqual([
      'ability-score',
      'spells',
      'hunters-prey',
      'fighting-style',
    ]);
  });

  it('a premade’s stored skill keys are offered and stored as they are', async () => {
    const { id } = await createHero('Rogue', 3, 'Thief');
    // The Impossible Vault's rogue, as the seeder writes the row.
    await set(id, { skillProficiencies: 'stealth, sleight_of_hand, investigation, perception' });
    expect(await owedEntry(id, 'expertise')).toMatchObject({
      offer: ['stealth', 'sleight_of_hand', 'investigation', 'perception'],
    });
    const body = { kind: 'expertise', level: 1, skills: ['sleight_of_hand', 'stealth'] };
    expect((await choose(id, body)).status).toBe(200);
    expect((await heroRow(id)).expertiseProficiencies).toBe('sleight_of_hand,stealth');
  });

  it('Metamagic keeps old notes that are plain text', async () => {
    const { id } = await createHero('Sorcerer', 3);
    await set(id, { personalityNotes: 'Afraid of "goats"' });
    expect((await choose(id, METAMAGIC_CHOICE_BODY)).status).toBe(200);
    expect(JSON.parse((await heroRow(id)).personalityNotes!)).toMatchObject({
      legacyNotes: 'Afraid of "goats"',
      metamagicOptions: ['empowered', 'quickened'],
    });
  });

  it('a hero with two classes owes the picks of each class at the level in that class', async () => {
    const { id } = await createHero('Wizard', 5);
    const twoClasses = (className: string, level: number) =>
      set(id, {
        level: 5 + level,
        classLevels: [
          { className: 'Wizard', level: 5 },
          { className, level },
        ],
      });
    await set(id, { skillProficiencies: 'Arcana,Stealth,Persuasion', cantrips: 'eldritch-blast' });
    const cases: [string, number, string[]][] = [
      ['Fighter', 1, ['fighting-style 1']],
      ['Paladin', 1, []],
      ['Paladin', 2, ['fighting-style 2']],
      ['Ranger', 2, ['fighting-style 2']],
      ['Rogue', 1, ['expertise 1']],
      ['Bard', 2, []],
      ['Bard', 3, ['expertise 3']],
      ['Sorcerer', 2, []],
      ['Sorcerer', 3, ['metamagic 3']],
      ['Warlock', 1, []],
      ['Warlock', 2, ['invocations 2']],
    ];
    for (const [className, level, owed] of cases) {
      await twoClasses(className, level);
      expect(await owedBy(id), `${className} ${level}`).toEqual(owed);
    }
    expect((await choose(id, INVOCATION_CHOICE_BODY)).status).toBe(200);
    await twoClasses('Bard', 3);
    expect((await choose(id, EXPERTISE_CHOICE_BODY)).status).toBe(200);
    // The choices that count the hero's own level still wait for one class.
    expect((await choose(id, ABILITY_SCORE_CHOICE_BODY)).status).toBe(422);
  });

  it('a wizard writes two spells in the book at level 2, one at a time or both', async () => {
    const id = await createCaster('Wizard', 1, [...WIZARD_CANTRIPS, ...WIZARD_BOOK]);
    expect(await spellsOwed(id)).toEqual([]);
    await levelTo(id, 2);
    const answer = (await (await get(choicesPath(id))).json()) as LevelChoices;
    expect(answer.owed).toContainEqual({ kind: 'spells', level: 2, count: 2 });
    expect(answer.spells?.every((spell) => spell.level === 1)).toBe(true);
    expect(answer.spells?.some((spell) => WIZARD_BOOK.includes(spell.name))).toBe(false);

    const [first, second] = SPELL_CHOICE_BODY.spellIds;
    expect((await choose(id, { ...SPELL_CHOICE_BODY, spellIds: [first] })).status).toBe(200);
    expect(await spellsOwed(id)).toEqual([{ kind: 'spells', level: 2, count: 1 }]);
    // The same picks again: one is held now, and two is more than is owed.
    expect((await choose(id, { ...SPELL_CHOICE_BODY, spellIds: [first] })).status).toBe(422);
    expect((await choose(id, SPELL_CHOICE_BODY)).status).toBe(422);
    expect((await choose(id, { ...SPELL_CHOICE_BODY, spellIds: [second] })).status).toBe(200);
    expect(await spellsOwed(id)).toEqual([]);

    expect((await spellColumns(id)).known).toEqual(
      [...WIZARD_BOOK, 'Magic Missile', 'Shield'].sort(),
    );
    const rows = await db
      .select()
      .from(characterSpells)
      .where(
        sql`${characterSpells.characterId} = ${id} and ${inArray(characterSpells.spellId, [first, second])}`,
      );
    // In the book, not prepared.
    expect(rows.map((row) => row.isPrepared)).toEqual([false, false]);
  });

  it('two Confirms at the same moment learn the spells once, and the DM engine can cast them', async () => {
    const id = await createCaster('Sorcerer', 1, [
      'Fire Bolt',
      'Light',
      'Mage Hand',
      'Prestidigitation',
      'Sleep',
      'Shield',
    ]);
    await levelTo(id, 3);
    const { owed, spells: offer = [] } = (await (
      await get(choicesPath(id))
    ).json()) as LevelChoices;
    expect(owed).toContainEqual({ kind: 'spells', level: 2, count: 2 });
    expect(Math.max(...offer.map((spell) => spell.level))).toBe(2);
    const web = offer.find((spell) => spell.name === 'Web');
    const missile = offer.find((spell) => spell.name === 'Magic Missile');
    const body = { kind: 'spells', level: 2, spellIds: [web?.id, missile?.id] };
    const replies = await Promise.all([choose(id, body), choose(id, body)]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 422]);
    expect((await spellColumns(id)).known).toEqual(['Magic Missile', 'Shield', 'Sleep', 'Web']);
    const { castableSpells } = await import('../../../services/dm/castable-spells.js');
    const [hero] = await db.select().from(characters).where(eq(characters.id, id));
    expect(await castableSpells(hero)).toContain('Web');
  });

  it('cantrips: racial ones do not fill the class table, and old heroes with only lists count', async () => {
    const cleric = ['Sacred Flame', 'Light', 'Guidance'];
    const tiefling = await createCaster('Cleric', 4, [...cleric, 'Thaumaturgy'], {
      race: 'Tiefling',
    });
    expect(await spellsOwed(tiefling)).toEqual([{ kind: 'cantrips', level: 4, count: 1 }]);

    // The High Elf's extra wizard cantrip is the fourth of these.
    const highElf = await createCaster('Wizard', 4, [...WIZARD_CANTRIPS, 'Ray of Frost'], {
      race: 'Elf',
      subrace: 'High Elf',
    });
    expect(await spellsOwed(highElf)).toContainEqual({ kind: 'cantrips', level: 4, count: 1 });

    // Only the comma lists, by slug, as a legacy hero has them.
    const { id: legacy } = await createHero('Cleric', 4);
    await db
      .update(characters)
      .set({ race: 'Human', cantrips: 'sacred-flame, light,guidance,Homebrew Spark' })
      .where(eq(characters.id, legacy));
    expect(await spellsOwed(legacy)).toEqual([]);

    // Only the rows: the first pick must not leave a list with one name.
    await db.update(characters).set({ cantrips: '' }).where(eq(characters.id, tiefling));
    const { cantrips: offer = [] } = (await (
      await get(choicesPath(tiefling))
    ).json()) as LevelChoices;
    const mending = offer.find((spell) => spell.name === 'Mending');
    const reply = await choose(tiefling, { kind: 'cantrips', level: 4, spellIds: [mending?.id] });
    expect(reply.status, await reply.clone().text()).toBe(200);
    expect((await spellColumns(tiefling)).cantrips).toEqual(
      [...cleric, 'Thaumaturgy', 'Mending'].sort(),
    );
  });

  it('a spell from a race that the app does not give fills the class table', async () => {
    // Hellish Rebuke is a class spell here: the race gives it at 3, and only once a day.
    const warlock = await createCaster(
      'Warlock',
      2,
      ['Eldritch Blast', 'Chill Touch', 'Thaumaturgy', 'Hex', 'Charm Person', 'Hellish Rebuke'],
      { race: 'Tiefling' },
    );
    expect(await spellsOwed(warlock)).toEqual([]);
  });

  it('a spell choice and a Level Up at the same moment both finish', async () => {
    // Life Domain has spells at 5, so this Level Up writes spells too.
    const id = await createCaster('Cleric', 4, ['Sacred Flame', 'Light', 'Guidance']);
    await choose(id, { kind: 'subclass', level: 1, subclassName: 'Life Domain' });
    await db.update(characters).set({ experiencePoints: 6500 }).where(eq(characters.id, id));
    const { cantrips = [] } = (await (await get(choicesPath(id))).json()) as LevelChoices;

    // Hold the spell lock, so that the choice waits first and the Level Up comes after it.
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const holder = db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${id}::text, 0))`);
      await held;
    });
    const choice = choose(id, { kind: 'cantrips', level: 4, spellIds: [cantrips[0].id] });
    await Bun.sleep(200);
    const levelUp = press(id);
    await Bun.sleep(400);
    release();
    await holder;
    expect((await choice).status).toBe(200);
    expect((await levelUp).status).toBe(200);
  });

  it('every spell on every class list has a written line of 120 characters or fewer', async () => {
    const rows = await db
      .selectDistinct({ name: spells.name })
      .from(classSpells)
      .innerJoin(spells, eq(classSpells.spellId, spells.id));
    expect(rows.length).toBeGreaterThan(300);
    // With no description to fall back on, a spell without a written line gives an empty one.
    expect(rows.filter((row) => spellLine(row.name) === '').map((row) => row.name)).toEqual([]);
    expect(
      rows.filter((row) => spellLine(row.name).length > LONGEST_SPELL_LINE).map((row) => row.name),
    ).toEqual([]);
  });

  it('a bard at level 10 is told of the other class lists, a bard at level 9 is not', async () => {
    const { id } = await createHero('Bard', 1);
    await levelTo(id, 9);
    const at9 = (await (await get(choicesPath(id))).json()) as LevelChoices;
    expect(at9.owed.some((entry) => entry.kind === 'spells')).toBe(true);
    expect(at9.otherLists).toBeUndefined();
    await levelTo(id, 10);
    expect(((await (await get(choicesPath(id))).json()) as LevelChoices).otherLists).toBe(true);
  });

  it('refuses a spell the hero may not learn', async () => {
    const id = await createCaster('Wizard', 1, [...WIZARD_CANTRIPS, ...WIZARD_BOOK]);
    await levelTo(id, 2);
    const idsOf = async (...names: string[]) =>
      (await db.select({ id: spells.id }).from(spells).where(inArray(spells.name, names))).map(
        (row) => row.id,
      );
    const before = await spellColumns(id);
    const [shield] = SPELL_CHOICE_BODY.spellIds;
    for (const [change, why] of [
      [{ spellIds: await idsOf('Fireball') }, 'too high a level'],
      [{ spellIds: await idsOf('Cure Wounds') }, 'another class'],
      [{ spellIds: await idsOf('Sleep') }, 'in the book'],
      [{ spellIds: await idsOf('Ray of Frost') }, 'a cantrip'],
      [{ spellIds: [shield, shield] }, 'the same two times'],
      [{ spellIds: await idsOf('Shield', 'Magic Missile', 'Thunderwave') }, 'more than owed'],
      [{ spellIds: ["'; drop table spells; --"] }, 'not an id'],
      [{ spellIds: [] }, 'empty'],
      [{ kind: 'cantrips' }, 'no cantrip owed'],
      [{ level: 3 }, 'a later level'],
    ] as const) {
      const reply = await choose(id, { ...SPELL_CHOICE_BODY, ...change });
      expect(reply.status, why).toBe(422);
    }
    expect(await spellColumns(id)).toEqual(before);
  });

  // The backfill of migration 0051 on heroes made a day before it ran.
  it('migration 0051 gives an older hero its owed choices, and a premade no free ones', async () => {
    const { readFileSync } = await import('node:fs');
    const file = readFileSync(
      new URL('../../../../../db/migrations/0051_character_level_choices.sql', import.meta.url),
      'utf8',
    );
    const backfill = file.slice(file.indexOf('INSERT INTO "character_level_choices"'));

    type Shape = {
      name: string;
      class: string;
      madeAt: number;
      levelledTo?: number;
      origin?: 'starter' | 'import' | 'custom';
      noCreationFeatures?: boolean;
      storedClass?: string;
      /** What the player did after the hero was a day old. */
      later?: (id: string) => Promise<Response>;
      owes: number[];
    };
    const shapes: Shape[] = [
      // The creation wizard starts at 1, so the increase at 4 was never given.
      { name: 'wizard hero 1 to 4', class: 'Rogue', madeAt: 1, levelledTo: 4, owes: [4] },
      // Nothing to owe below 4; the level 4 that a level-up gave is owed.
      { name: 'premade at 3', class: 'Fighter', madeAt: 3, origin: 'starter', owes: [] },
      {
        name: 'premade 3 to 4',
        class: 'Fighter',
        madeAt: 3,
        levelledTo: 4,
        origin: 'starter',
        owes: [4],
      },
      // Creation gave the features of levels 1 to 5 with the hero: the scores include level 4.
      { name: 'premade at 5', class: 'Ranger', madeAt: 5, origin: 'starter', owes: [] },
      { name: 'premade 4 to 6', class: 'Fighter', madeAt: 4, levelledTo: 6, owes: [6] },
      { name: 'API hero at 6', class: 'Fighter', madeAt: 6, owes: [] },
      // No feature proves the level, but only a file could give it.
      {
        name: 'import with no features',
        class: 'Fighter',
        madeAt: 6,
        origin: 'import',
        noCreationFeatures: true,
        owes: [],
      },
      // An old premade: 4 and 8 are in the scores, a level-up gave 10. Stored class names are not
      // all clean; the code still reads this one as Rogue.
      {
        name: 'old premade 8 to 10',
        class: 'Rogue',
        madeAt: 8,
        levelledTo: 10,
        origin: 'starter',
        noCreationFeatures: true,
        storedClass: 'rogue ',
        owes: [10],
      },
      // Two later rows that carry level 4 and are no level-up: the pool that opening a paladin's
      // sheet writes, and a late subclass pick.
      {
        name: 'old paladin at 4, sheet opened',
        class: 'Paladin',
        madeAt: 4,
        origin: 'starter',
        noCreationFeatures: true,
        later: (id) => get(`/v1/characters/${id}?include=spell-slots`),
        owes: [],
      },
      {
        name: 'old fighter at 4, late subclass',
        class: 'Fighter',
        madeAt: 4,
        origin: 'starter',
        noCreationFeatures: true,
        later: (id) =>
          request(`/v1/class-features/characters/${id}/subclass`, {
            className: 'Fighter',
            subclassName: 'Champion',
            level: 4,
          }),
        owes: [],
      },
      // A wizard hero whose level was typed in on the Advancement tab.
      {
        name: 'typed level',
        class: 'Rogue',
        madeAt: 8,
        noCreationFeatures: true,
        owes: [4, 8],
      },
    ];

    const heroes: Array<Shape & { id: string }> = [];
    for (const shape of shapes) {
      const { id } = await createHero(shape.class, shape.madeAt);
      heroes.push({ ...shape, id });
      await db.execute(
        sql`UPDATE characters SET created_at = created_at - interval '1 day' WHERE id = ${id}`,
      );
      await db.execute(
        sql`UPDATE character_features SET created_at = created_at - interval '1 day' WHERE character_id = ${id}`,
      );
      if (shape.noCreationFeatures) {
        await db.delete(characterFeatures).where(eq(characterFeatures.characterId, id));
      }
      await db
        .update(characters)
        .set({ origin: shape.origin ?? 'custom' })
        .where(eq(characters.id, id));
      if (shape.later) {
        const done = await shape.later(id);
        expect(done.ok, await done.clone().text()).toBe(true);
        const [row] = await db
          .select({ level: characterFeatures.acquiredAtLevel })
          .from(characterFeatures)
          .where(eq(characterFeatures.characterId, id));
        expect(row?.level).toBe(shape.madeAt);
      }
      if (shape.levelledTo) await levelTo(id, shape.levelledTo);
      if (shape.storedClass) {
        await db.update(characters).set({ class: shape.storedClass }).where(eq(characters.id, id));
      }
      await db.delete(characterLevelChoices).where(eq(characterLevelChoices.characterId, id));
    }

    await db.execute(sql.raw(backfill));
    await db.execute(sql.raw(backfill));

    const owed: Record<string, string[]> = {};
    for (const hero of heroes) {
      owed[hero.name] = (await owedBy(hero.id)).filter((entry) =>
        entry.startsWith('ability-score'),
      );
    }
    expect(owed).toEqual(
      Object.fromEntries(
        shapes.map((shape) => [shape.name, shape.owes.map((level) => `ability-score ${level}`)]),
      ),
    );
  });
});
