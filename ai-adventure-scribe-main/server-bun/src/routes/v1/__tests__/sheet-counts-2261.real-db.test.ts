/**
 * #2261: the sheet's counts are the counts the server spends by. Real database, real routes:
 * heroes from POST /v1/characters, uses through the use route, counts from the GET the sheet reads.
 */
import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';

import { campaigns, characterFeatures, characters } from '../../../../../db/schema/index';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
  grantLegendPlan,
} from '../../../services/__tests__/fixtures/real-db.js';

let userId = '';

mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId, email: 'sheet-counts-2261@example.test', plan: 'free' },
    error: null,
  }),
}));

if (hasRealDb && !process.env.DATABASE_URL && process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
}
if (hasRealDb) {
  process.env.CORS_ORIGIN ??= 'http://localhost:5173';
  process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
  process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';
  process.env.PORT ??= '8888';
}

/** The seeder's wire body (the #829 starter-template shape), per class. */
const body = (
  campaignId: string,
  input: { name: string; className: string; level: number; stats: Record<string, number> },
): Record<string, unknown> => ({
  name: input.name,
  race: 'Human',
  subrace: null,
  class: input.className,
  level: input.level,
  background: 'Soldier',
  backstory_elements: null,
  description: null,
  campaign_id: campaignId,
  skill_proficiencies: 'Athletics, Perception',
  languages: ['Common'],
  image_url: null,
  avatar_url: null,
  background_image: null,
  cantrips: '',
  known_spells: '',
  prepared_spells: '',
  total_level: input.level,
  stats: input.stats,
  equipment: [],
});

const STATS = {
  strength: 16,
  dexterity: 12,
  constitution: 14,
  intelligence: 10,
  wisdom: 14,
  charisma: 16,
};

describeWithDb("the sheet's counts are the server's (#2261)", () => {
  const db = hasRealDb ? realDb() : (null as never);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let app: any;
  let campaignId = '';
  const ids: string[] = [];

  const api = async (path: string, method = 'GET', payload?: unknown) => {
    const response: Response = await app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: { 'content-type': 'application/json', authorization: 'Bearer test' },
        body: payload !== undefined ? JSON.stringify(payload) : undefined,
      }),
    );
    expect(response.status).toBeLessThan(300);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (await response.json()) as Record<string, any>;
  };
  const create = async (name: string, className: string, level: number): Promise<string> => {
    const created = await api(
      '/v1/characters',
      'POST',
      body(campaignId, { name, className, level, stats: STATS }),
    );
    const id = (created.id ?? created.character?.id) as string;
    ids.push(id);
    return id;
  };
  const sheet = (id: string) => api(`/v1/class-features/characters/${id}/features`);
  const use = async (id: string, featureName: string) => {
    const row = (await sheet(id)).features.find((candidate: { feature: { featureName: string } }) =>
      candidate.feature.featureName.startsWith(featureName),
    );
    await api(`/v1/class-features/characters/${id}/features/${row.featureId}/use`, 'POST', {});
  };

  beforeAll(async () => {
    if (!hasRealDb) return;
    userId = testId('user-2261-sheet');
    await grantLegendPlan(userId);
    const pipeline = await importWithRealDb(async () => {
      const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
      const { charactersRoutes } = await import('../characters.js');
      const { classFeaturesRoutes } = await import('../class-features.js');
      return { createRequestPipelineApp, charactersRoutes, classFeaturesRoutes };
    });
    app = pipeline
      .createRequestPipelineApp()
      .use(pipeline.charactersRoutes)
      .use(pipeline.classFeaturesRoutes);
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('2261-sheet-campaign') })
      .returning({ id: campaigns.id });
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    if (ids.length > 0) {
      await db.delete(characterFeatures).where(inArray(characterFeatures.characterId, ids));
      await db.delete(characters).where(inArray(characters.id, ids));
    }
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  test('a count moves with a use, and a rest brings it back', async () => {
    const barbarian = await create('Brakka', 'Barbarian', 5);
    expect((await sheet(barbarian)).counts.rage).toEqual({ currentUses: 3, maxUses: 3 });
    await use(barbarian, 'Rage');
    expect((await sheet(barbarian)).counts.rage).toEqual({ currentUses: 2, maxUses: 3 });
    await api(`/v1/class-features/characters/${barbarian}/features/restore`, 'POST', {
      restType: 'long',
    });
    expect((await sheet(barbarian)).counts.rage).toEqual({ currentUses: 3, maxUses: 3 });
  });

  test('Action Surge and Bardic Inspiration: the maximum is the server rule', async () => {
    const fighter = await create('Dunn', 'Fighter', 5);
    await use(fighter, 'Action Surge');
    expect((await sheet(fighter)).counts).toMatchObject({
      action_surge: { currentUses: 0, maxUses: 1 },
      second_wind: { currentUses: 1, maxUses: 1 },
    });
    // Charisma 16 (+1 Human): 3 at level 1, where the level table said 2.
    const bard = await create('Lute', 'Bard', 1);
    expect((await sheet(bard)).counts).toEqual({
      bardic_inspiration: { currentUses: 3, maxUses: 3 },
    });
  });

  test('a paladin pool is full before the first use; a hero with no rows has no other count', async () => {
    const paladin = await create('Sir Hale', 'Paladin', 3);
    const monk = await create('Quiet Reed', 'Monk', 3);
    await db
      .delete(characterFeatures)
      .where(inArray(characterFeatures.characterId, [paladin, monk]));
    expect((await sheet(monk)).counts).toEqual({});
    expect((await sheet(paladin)).counts).toEqual({
      lay_on_hands: { currentUses: 15, maxUses: 15 },
      divine_sense: { currentUses: 4, maxUses: 4 },
    });
  });
});
