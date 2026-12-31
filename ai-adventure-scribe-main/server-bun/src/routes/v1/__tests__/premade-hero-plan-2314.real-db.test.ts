/**
 * #2314: on the Free plan a premade plays in his own campaign and stays who he is. Real database,
 * real routes, the plan from the users table through the strict lookup. Auth is a stub.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL (see fixtures/real-db.ts).
 */
import { afterAll, beforeAll, beforeEach, expect, it, mock } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';

import {
  campaigns,
  characterEquipment,
  characters,
  characterStats,
  gameSessions,
} from '../../../../../db/schema/index';
import { ABILITY_SCORE_CHOICE_BODY } from '../../../../../shared/test-fixtures/level-choice';
import { LEVEL_UP_BODY, SET_LEVEL_BODY } from '../../../../../shared/test-fixtures/level-up';
import {
  PREMADE_TEMPLATE_ID,
  PREMADE_TEMPLATE_ROW,
  premadeCreateBody,
} from '../../../../../shared/test-fixtures/premade-create-body';
import {
  BACKGROUND_IMAGE_SAVE,
  SHEET_SAVE_EVERY_FIELD,
  sheetSaveEquipment,
} from '../../../../../shared/test-fixtures/sheet-save-every-field';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

let userId = '';
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId, email: 'premade@example.test', plan: 'free' },
    error: null,
  }),
}));

// Only the plan lookup can be made to fail; every other query is the real one.
const planLookup = { fails: false, count: 0 };
if (hasRealDb) {
  process.env.DATABASE_URL ??= process.env.TEST_DATABASE_URL;
  process.env.CORS_ORIGIN ??= 'http://localhost:5173';
  process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
  process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';
  process.env.PORT ??= '8888';
  const real = await import('../../../lib/db.js');
  const { sql: realSql } = real;
  mock.module('../../../lib/db.js', () => ({
    ...real,
    sql: Object.assign((strings: TemplateStringsArray, ...values: never[]) => {
      if (strings.join('').includes('SELECT plan FROM users')) {
        planLookup.count += 1;
        if (planLookup.fails) return Promise.reject(new Error('the database is away'));
      }
      return realSql(strings, ...values);
    }, realSql),
  }));
}

describeWithDb('a premade hero and the plan (#2314)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const starterId = testId('starter-2314');
  const people: string[] = [];
  let app: { handle: (request: Request) => Promise<Response> };
  let forgetPlan: (id: string) => void;
  let ownCampaign = '';
  let otherCampaign = '';
  let heroId = '';

  const send = async (
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: Record<string, unknown> }> => {
    const res = await app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const setPlan = async (plan: 'free' | 'pro'): Promise<void> => {
    const { sql } = await import('../../../lib/db.js');
    await sql`UPDATE users SET plan = ${plan} WHERE id = ${userId}`;
    forgetPlan(userId);
  };
  const newCampaign = async (name: string): Promise<string> => {
    const [row] = await db
      .insert(campaigns)
      .values({ userId, name: testId(name) })
      .returning({ id: campaigns.id });
    return row.id;
  };
  /** The body of the picker (campaign-selection-modal.tsx). */
  const play = (campaignId: string, characterId = heroId) =>
    send('POST', '/v1/sessions', {
      campaign_id: campaignId,
      character_id: characterId,
      status: 'active',
    });
  const sessionsOf = (characterId = heroId) =>
    db.select().from(gameSessions).where(eq(gameSessions.characterId, characterId));
  const row = async () => (await db.select().from(characters).where(eq(characters.id, heroId)))[0];
  const scores = async () =>
    (await db.select().from(characterStats).where(eq(characterStats.characterId, heroId)))[0];

  const LEGEND_REQUIRED = { status: 403, body: { code: 'LEGEND_REQUIRED' } };
  const PLAN_UNAVAILABLE = { status: 503, body: { code: 'PLAN_UNAVAILABLE' } };

  beforeAll(async () => {
    const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
    const { charactersRoutes } = await import('../characters.js');
    const { campaignsRoutes } = await import('../campaigns.js');
    const { restRoutes } = await import('../rest.js');
    const { sessionsRoutes } = await import('../sessions.js');
    const { UserPlanCache } = await import('../../../lib/user-plan-cache.js');
    const { sql } = await import('../../../lib/db.js');
    forgetPlan = (id) => UserPlanCache.delete(id);
    app = createRequestPipelineApp()
      .use(campaignsRoutes)
      .use(charactersRoutes)
      .use(restRoutes)
      .use(sessionsRoutes);

    await sql`DELETE FROM starter_character_templates WHERE id = ${PREMADE_TEMPLATE_ID}`;
    await sql`INSERT INTO starter_campaigns (id, slug, title, genre, tone, difficulty, premise, is_complete, is_published)
      VALUES (${starterId}, ${starterId}, 'Plan 2314', ARRAY['fantasy']::text[], ARRAY['heroic']::text[],
              CAST(${'medium'} AS campaign_difficulty), 'Fixture for #2314.', false, false)`;
    const { name, race, level, background, abilityScores, skills, languages } =
      PREMADE_TEMPLATE_ROW;
    await sql`INSERT INTO starter_character_templates
        (id, starter_campaign_id, template_key, name, race, class, background, level,
         ability_scores, skills, languages, equipment)
      VALUES (${PREMADE_TEMPLATE_ID}, ${starterId}, 'plan-2314', ${name}, ${race},
              ${PREMADE_TEMPLATE_ROW.class}, ${background}, ${level},
              CAST(${JSON.stringify(abilityScores)} AS jsonb), CAST(${JSON.stringify(skills)} AS jsonb),
              CAST(${JSON.stringify(languages)} AS jsonb), CAST(${'[]'} AS jsonb))`;
  });

  beforeEach(async () => {
    planLookup.fails = false;
    const { sql } = await import('../../../lib/db.js');
    userId = testId('premade-plan');
    people.push(userId);
    await sql`INSERT INTO users (id, email, plan) VALUES (${userId}, ${`${userId}@fixture.test`}, 'free')`;
    ownCampaign = await newCampaign('own');
    otherCampaign = await newCampaign('other');
    const created = await send('POST', '/v1/characters', {
      ...premadeCreateBody(),
      campaign_id: ownCampaign,
    });
    expect(created.status).toBe(201);
    heroId = created.body.id as string;
    expect((await row()).origin).toBe('starter');
    planLookup.count = 0;
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    const { sql } = await import('../../../lib/db.js');
    await db.delete(campaigns).where(inArray(campaigns.userId, people));
    await db.delete(characters).where(inArray(characters.userId, people));
    await sql`DELETE FROM starter_character_templates WHERE id = ${PREMADE_TEMPLATE_ID}`;
    await sql`DELETE FROM starter_campaigns WHERE id = ${starterId}`;
    for (const id of people) await sql`DELETE FROM users WHERE id = ${id}`;
    await closeRealDb();
  });

  it('his own campaign is free, again and again, also while the plan lookup is down', async () => {
    planLookup.fails = true;
    expect((await play(ownCampaign)).status).toBe(201);
    // #2326: his story runs, so the second press opens it.
    expect((await play(ownCampaign)).status).toBe(200);
    expect(planLookup.count).toBe(0);
  });

  it('another campaign is refused on Free: nothing is made, and the open game stays open', async () => {
    await play(ownCampaign);

    expect(await play(otherCampaign)).toMatchObject(LEGEND_REQUIRED);

    const sessions = await sessionsOf();
    expect(sessions.map((one) => [one.campaignId, one.status])).toEqual([[ownCampaign, 'active']]);
  });

  it('another campaign works on Legend', async () => {
    await setPlan('pro');
    expect((await play(otherCampaign)).status).toBe(201);
  });

  it('a game that a Free account already has with him goes on', async () => {
    await db
      .insert(gameSessions)
      .values({ campaignId: otherCampaign, characterId: heroId, status: 'completed' });

    expect((await play(otherCampaign)).status).toBe(201);
    expect(await play(await newCampaign('third'))).toMatchObject(LEGEND_REQUIRED);
  });

  it('a database fault is 503, never Free: no session, no change', async () => {
    planLookup.fails = true;
    expect(await play(otherCampaign)).toMatchObject(PLAN_UNAVAILABLE);
    expect(await sessionsOf()).toHaveLength(0);
    expect(await send('PUT', `/v1/characters/${heroId}`, { class: 'Wizard' })).toMatchObject(
      PLAN_UNAVAILABLE,
    );
    expect((await row()).class).toBe('Fighter');
  });

  it('a hero of another person is still 404, on Free too', async () => {
    const theirHero = heroId;
    userId = testId('premade-plan-stranger');
    people.push(userId);
    expect((await play(await newCampaign('mine'), theirHero)).status).toBe(404);
  });

  it('a deleted campaign does not lock its hero out: the same adventure starts again', async () => {
    expect((await play(ownCampaign)).status).toBe(201);
    expect((await send('DELETE', `/v1/campaigns/${ownCampaign}`)).status).toBe(200);
    // The hero keeps the id of the campaign that is gone.
    expect((await row()).campaignId).toBe(ownCampaign);

    const again = await newCampaign('own again');
    expect((await play(again)).status).toBe(201);
    expect((await play(again)).status).toBe(200);
    // Now this one is his adventure.
    expect(await play(otherCampaign)).toMatchObject(LEGEND_REQUIRED);
  });

  it('a hero without any campaign starts his first one', async () => {
    const homeless = await send('POST', '/v1/characters', premadeCreateBody());
    const id = homeless.body.id as string;
    expect((await play(ownCampaign, id)).status).toBe(201);
    expect(await play(otherCampaign, id)).toMatchObject(LEGEND_REQUIRED);
  });

  it.each([
    ['name', { name: 'Somebody Else' }],
    ['race', { race: 'Elf' }],
    ['race, emptied', { race: null }],
    ['class', { class: 'Wizard' }],
    ['level', { level: 4 }],
    ['total level', { total_level: 9 }],
    ['class levels', { class_levels: [{ className: 'Wizard', level: 20 }] }],
    ['class, hidden in a plain save', { ...SHEET_SAVE_EVERY_FIELD, class: 'Wizard' }],
  ])('who he is cannot change on Free: %s', async (_name, change) => {
    const before = await row();
    expect(await send('PUT', `/v1/characters/${heroId}`, change)).toMatchObject(LEGEND_REQUIRED);
    expect(await row()).toEqual(before);
  });

  it('his ability scores cannot change on Free, and on Legend all of it can', async () => {
    const stats = `/v1/characters/${heroId}/stats`;
    expect(await send('PUT', stats, { strength: 30 })).toMatchObject(LEGEND_REQUIRED);
    expect((await scores()).strength).toBe(16);

    await setPlan('pro');
    expect((await send('PUT', stats, { strength: 18 })).status).toBe(200);
    expect((await scores()).strength).toBe(18);
    const renamed = await send('PUT', `/v1/characters/${heroId}`, { name: 'Mara', race: 'Elf' });
    expect(renamed.status).toBe(200);
    expect(await row()).toMatchObject({ name: 'Mara', race: 'Elf' });
  });

  it('a save that sends the stored values back is no change', async () => {
    const { name, race, level, totalLevel, classLevels, ...stored } = await row();
    const same = await send('PUT', `/v1/characters/${heroId}`, {
      name,
      race,
      class: stored.class,
      level,
      total_level: totalLevel ?? undefined,
      class_levels: classLevels,
      session_notes: 'A quiet night.',
    });
    expect(same.status).toBe(200);
    expect((await row()).sessionNotes).toBe('A quiet night.');
    const { strength, dexterity } = await scores();
    expect(
      (await send('PUT', `/v1/characters/${heroId}/stats`, { strength, dexterity })).status,
    ).toBe(200);
    expect(planLookup.count).toBe(0);
  });

  it('a Free player plays on: sheet, loot, gold, picture, rest, damage, level-up', async () => {
    const hero = `/v1/characters/${heroId}`;
    const ok = async (method: string, path: string, body: unknown): Promise<void> => {
      const res = await send(method, path, body);
      expect({ path, status: res.status, body: res.status === 200 ? null : res.body }).toEqual({
        path,
        status: 200,
        body: null,
      });
    };
    const { body: session } = await play(ownCampaign);

    // Every field of the sheet, with the pack (loot) and the purse (10 gold, 3 left).
    await ok('PUT', hero, { ...SHEET_SAVE_EVERY_FIELD, equipment: sheetSaveEquipment(heroId) });
    expect(await row()).toMatchObject({ goldPieces: 3, experiencePoints: 2_700 });
    const pack = await db
      .select()
      .from(characterEquipment)
      .where(eq(characterEquipment.characterId, heroId));
    expect(pack.map((item) => item.itemName).sort()).toEqual(['Chain Mail', 'Longsword', 'Shield']);
    await ok('PUT', hero, BACKGROUND_IMAGE_SAVE);

    await ok('POST', `${hero}/damage`, { amount: 5 });
    await ok('POST', `${hero}/heal`, { amount: 2 });
    await ok('POST', `/v1/rest/characters/${heroId}/short`, { sessionId: session.id });
    await ok('POST', `/v1/rest/characters/${heroId}/long`, { sessionId: session.id });

    // 2,700 XP is level 4: the button, then the choice of that level.
    await ok('POST', `${hero}/level-up`, LEVEL_UP_BODY);
    expect((await row()).level).toBe(4);
    await ok('POST', `${hero}/level-choices`, ABILITY_SCORE_CHOICE_BODY);
    expect((await scores()).constitution).toBe(16);
    await ok('POST', `${hero}/level`, SET_LEVEL_BODY);
    expect((await row()).level).toBe(5);

    // After the levels the sheet still saves.
    await ok('PUT', hero, { gold_pieces: 1 });
    expect(planLookup.count).toBe(0);
  });
});
