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
import { eq } from 'drizzle-orm';

import {
  campaigns,
  characterFeatures,
  characters,
  characterSpellSlots,
  characterStats,
  classFeaturesLibrary,
  combatEncounters,
  combatParticipants,
  gameSessions,
  levelProgression,
} from '../../../../../db/schema/index';
import { LEVEL_UP_BODY } from '../../../../../shared/test-fixtures/level-up';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
  grantLegendPlan,
} from '../../../services/__tests__/fixtures/real-db.ts';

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
  let request: (path: string, body: unknown) => Promise<Response>;

  beforeAll(async () => {
    userId = testId('level-up-user');
    await grantLegendPlan(userId);
    const app = await importWithRealDb(async () => {
      const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
      const { charactersRoutes } = await import('../characters.js');
      return createRequestPipelineApp().use(charactersRoutes);
    });
    request = (path, body) =>
      app.handle(
        new Request(`http://localhost${path}`, {
          method: 'POST',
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

  const createHero = async (className: string, level: number) => {
    const [campaign] = await db
      .insert(campaigns)
      .values({ userId, name: testId('camp') })
      .returning({ id: campaigns.id });
    const created = await request('/v1/characters', {
      name: testId('hero'),
      race: 'Dwarf',
      subrace: 'Hill Dwarf',
      class: className,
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
      .where(eq(characterFeatures.characterId, id));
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
    const win = async (xpValue: number, classLevels?: unknown) => {
      const { id, campaignId } = await createHero('Fighter', 4);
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
});
