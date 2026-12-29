/**
 * #2413: a new Cleric, Sorcerer or Warlock takes the one subclass the game has whole, and a hero
 * that holds an empty one may change it. Real routes, real database, stubbed auth.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL — see fixtures/real-db.ts.
 */
import { afterAll, beforeAll, expect, it, mock, test } from 'bun:test';
import { eq, sql } from 'drizzle-orm';

import {
  characterFeatures,
  characters,
  characterSpells,
  characterStats,
  characterSubclasses,
  classFeaturesLibrary,
  spells,
} from '../../../../../db/schema/index';
import { SRD_SUBCLASSES } from '../../../../../shared/level-up-choices';
import { WIZARD_SUBCLASS_FEATURES } from '../../../../../shared/test-fixtures/first-level-subclass-2413';
import { SUBCLASS_CHOICE_BODY } from '../../../../../shared/test-fixtures/level-choice';
import { LEVEL_UP_BODY } from '../../../../../shared/test-fixtures/level-up';
import { premadeCreateBody } from '../../../../../shared/test-fixtures/premade-create-body';
import wizardBody from '../../../../../shared/test-fixtures/sorcerer-898-create-payload.json';
import {
  closeRealDb,
  describeWithDb,
  grantLegendPlan,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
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

type Caster = keyof typeof WIZARD_SUBCLASS_FEATURES;

const REFUSED: Array<[Caster, string]> = [
  ...['Light', 'War', 'Storm', 'Nature', 'Tempest'].map((name): [Caster, string] => [
    'Cleric',
    `${name} Domain`,
  ]),
  ...['Wild Magic', 'Divine Soul', 'Storm Sorcery', 'Umbral Magic'].map(
    (name): [Caster, string] => ['Sorcerer', name],
  ),
  ...['The Archfey', 'The Great Old One', 'The Celestial', 'The Bladebound'].map(
    (name): [Caster, string] => ['Warlock', name],
  ),
];

const FEATURE_ID = {
  Cleric: 'divine-domain',
  Sorcerer: 'sorcerous-origin',
  Warlock: 'otherworldly-patron',
} as const;

const choiceOf = (className: Caster, name: string) => ({
  [FEATURE_ID[className]]: { name: 'x', description: 'x', choice: `${name}: old wizard words` },
});

describeWithDb('the subclass of a level-1 hero (#2413)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  let request: (path: string, body?: unknown) => Promise<Response>;

  beforeAll(async () => {
    userId = testId('subclass-2413-user');
    await grantLegendPlan(userId);
    const app = await importWithRealDb(async () => {
      const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
      const { charactersRoutes } = await import('../characters.js');
      const { classFeaturesRoutes } = await import('../class-features.js');
      return createRequestPipelineApp().use(charactersRoutes).use(classFeaturesRoutes);
    });
    request = (path, body) =>
      app.handle(
        new Request(
          `http://localhost${path}`,
          body === undefined
            ? undefined
            : {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
              },
        ),
      );
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    await db.delete(characters).where(eq(characters.userId, userId));
    await closeRealDb();
  });

  const bodyFor = (className: Caster, change: Record<string, unknown> = {}) => ({
    ...wizardBody,
    name: testId('hero'),
    class: className,
    class_levels: null,
    class_features: WIZARD_SUBCLASS_FEATURES[className],
    ...change,
  });
  const create = async (className: Caster) => {
    const made = await request('/v1/characters', bodyFor(className));
    expect(made.status, await made.clone().text()).toBe(201);
    return ((await made.json()) as { id: string }).id;
  };
  const heroesOfUser = async () =>
    (await db.select().from(characters).where(eq(characters.userId, userId))).length;
  const subclassRows = async (id: string) =>
    (
      await db.select().from(characterSubclasses).where(eq(characterSubclasses.characterId, id))
    ).map((row) => row.subclassName);
  const owed = async (id: string) =>
    (
      (await (await request(`/v1/characters/${id}/level-choices`)).json()) as {
        owed: Array<{ kind: string; level: number; held?: string }>;
      }
    ).owed.filter((entry) => entry.kind === 'subclass');
  const sheet = async (id: string) => {
    const [hero] = await db.select().from(characters).where(eq(characters.id, id));
    const [stats] = await db
      .select()
      .from(characterStats)
      .where(eq(characterStats.characterId, id));
    const features = await db
      .select({ name: classFeaturesLibrary.featureName })
      .from(characterFeatures)
      .innerJoin(classFeaturesLibrary, eq(characterFeatures.featureId, classFeaturesLibrary.id))
      .where(eq(characterFeatures.characterId, id));
    const held = await db
      .select({ name: spells.name })
      .from(characterSpells)
      .innerJoin(spells, eq(characterSpells.spellId, spells.id))
      .where(eq(characterSpells.characterId, id));
    return {
      level: hero.level,
      classFeatures: hero.classFeatures as Record<string, { choice?: string }>,
      maxHp: stats.maxHitPoints,
      armorClass: stats.armorClass,
      features: features.map((feature) => feature.name),
      spells: held.map((spell) => spell.name),
    };
  };
  /** A hero as the old wizard left it: the choice string, and the row when the table knew it. */
  const oldHero = async (className: Caster, name: string, withRow: boolean) => {
    const id = await create(className);
    await db.delete(characterSubclasses).where(eq(characterSubclasses.characterId, id));
    await db.delete(characterFeatures).where(eq(characterFeatures.characterId, id));
    await db.delete(characterSpells).where(eq(characterSpells.characterId, id));
    await db
      .update(characters)
      .set({ classFeatures: choiceOf(className, name) })
      .where(eq(characters.id, id));
    if (withRow) {
      await db
        .insert(characterSubclasses)
        .values({ characterId: id, className, subclassName: name, chosenAtLevel: 1 });
    }
    if (className === 'Sorcerer') {
      // Without Draconic Resilience: one hit point less, and no 13 + DEX.
      await db
        .update(characterStats)
        .set({ maxHitPoints: 8, currentHitPoints: 8, armorClass: 12 })
        .where(eq(characterStats.characterId, id));
    }
    return id;
  };

  test.each(REFUSED)(
    'create refuses a %s with %s, in the choice or the body',
    async (cls, name) => {
      const before = await heroesOfUser();
      for (const change of [
        { class_features: choiceOf(cls, name) },
        { class_features: {}, subclass: name },
      ]) {
        const reply = await request('/v1/characters', bodyFor(cls, change));
        expect(reply.status).toBe(400);
        const { error } = (await reply.json()) as { error: string };
        expect(error).toBe(
          `A ${cls} in this game can only take ${SRD_SUBCLASSES[cls]}. Choose ${SRD_SUBCLASSES[cls]} for this hero, then try again.`,
        );
      }
      expect(await heroesOfUser()).toBe(before);
    },
  );

  test.each(Object.keys(WIZARD_SUBCLASS_FEATURES) as Caster[])(
    'the wizard body makes a %s with the whole subclass',
    async (cls) => {
      const id = await create(cls);
      expect(await subclassRows(id)).toEqual([SRD_SUBCLASSES[cls]]);
      expect(await owed(id)).toEqual([]);
    },
  );

  it.each<[Caster, string, boolean, string | undefined]>([
    ['Sorcerer', 'Wild Magic', true, 'Wild Magic'],
    ['Cleric', 'Light Domain', false, 'Light Domain'],
    ['Cleric', 'War Domain', true, undefined],
  ])('an exported old %s with %s comes back after he is deleted', async (cls, name, row, held) => {
    const id = await oldHero(cls, name, row);
    const file = await (await request(`/v1/characters/${id}/export`)).json();
    await db.delete(characters).where(eq(characters.id, id));

    const imported = await request('/v1/characters/import', file);
    expect(imported.status, await imported.clone().text()).toBe(201);
    const back = ((await imported.json()) as { id: string }).id;
    expect((await sheet(back)).classFeatures[FEATURE_ID[cls]].choice).toStartWith(name);
    expect(await subclassRows(back)).toEqual([name]);
    expect(await owed(back)).toEqual(held ? [{ kind: 'subclass', level: 1, held }] : []);
  });

  it('a premade whose row spells the subclass another way still starts', async () => {
    const campaignId = testId('subclass-2413-camp');
    const templateId = crypto.randomUUID();
    await db.execute(sql`INSERT INTO starter_campaigns
        (id, slug, title, genre, tone, difficulty, premise, is_complete, is_published)
      VALUES (${campaignId}, ${campaignId}, 'Subclass 2413', ARRAY['fantasy']::text[],
        ARRAY['heroic']::text[], 'medium', 'Fixture.', false, false)`);
    await db.execute(sql`INSERT INTO starter_character_templates
        (id, starter_campaign_id, template_key, name, race, class, background, level,
         ability_scores, skills, languages, equipment)
      VALUES (${templateId}, ${campaignId}, 'healer', 'Healer', 'Human', 'Cleric', 'Acolyte', 1,
        '{}'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb)`);

    const made = await request('/v1/characters', {
      ...premadeCreateBody(templateId, 'Healer'),
      class: 'Cleric',
      subclass: 'Life domain',
      level: 1,
      total_level: 1,
    });
    expect(made.status, await made.clone().text()).toBe(201);
    await db.execute(sql`DELETE FROM starter_character_templates WHERE id = ${templateId}`);
    await db.execute(sql`DELETE FROM starter_campaigns WHERE id = ${campaignId}`);
  });

  it('the old subclass route refuses an empty subclass', async () => {
    const bare = await create('Warlock');
    await db.delete(characterSubclasses).where(eq(characterSubclasses.characterId, bare));
    const taken = await request(`/v1/class-features/characters/${bare}/subclass`, {
      className: 'Warlock',
      subclassName: 'The Archfey',
      level: 1,
    });
    expect(taken.status).toBe(400);
    expect(await subclassRows(bare)).toEqual([]);
  });

  it.each([
    ['Light Domain', true],
    ['Storm Domain', false],
  ])('an old %s cleric levels up, is offered Life Domain, and takes it', async (name, withRow) => {
    const id = await oldHero('Cleric', name, withRow);
    expect(await owed(id)).toEqual([{ kind: 'subclass', level: 1, held: name }]);

    await db.update(characters).set({ experiencePoints: 300 }).where(eq(characters.id, id));
    const up = await request(`/v1/characters/${id}/level-up`, LEVEL_UP_BODY);
    expect(up.status, await up.clone().text()).toBe(200);
    // Nothing changed behind the player's back.
    expect((await sheet(id)).classFeatures['divine-domain'].choice).toStartWith(name);
    expect(await subclassRows(id)).toEqual(withRow ? [name] : []);

    const chosen = await request(`/v1/characters/${id}/level-choices`, {
      ...SUBCLASS_CHOICE_BODY,
      level: 1,
      subclassName: 'Life Domain',
    });
    expect(chosen.status, await chosen.clone().text()).toBe(200);
    expect(await subclassRows(id)).toEqual(['Life Domain']);
    const after = await sheet(id);
    expect(after.features).toContain('Disciple of Life');
    expect(after.spells).toEqual(expect.arrayContaining(['Bless', 'Cure Wounds']));
    expect(after.classFeatures['divine-domain'].choice).toStartWith('Life Domain: ');
    expect(await owed(id)).toEqual([]);
  });

  it('an old Wild Magic sorcerer gets the hit points and armor of Draconic Bloodline', async () => {
    const id = await oldHero('Sorcerer', 'Wild Magic', true);
    const chosen = await request(`/v1/characters/${id}/level-choices`, {
      ...SUBCLASS_CHOICE_BODY,
      level: 1,
      subclassName: 'Draconic Bloodline',
    });
    expect(chosen.status, await chosen.clone().text()).toBe(200);
    // Level 1, CON 15, DEX 14: one more hit point, and 13 + 2.
    expect(await sheet(id)).toMatchObject({ maxHp: 9, armorClass: 15 });
  });

  it('a War Domain cleric keeps its domain: it has features', async () => {
    const id = await oldHero('Cleric', 'War Domain', true);
    expect(await owed(id)).toEqual([]);
  });
});
