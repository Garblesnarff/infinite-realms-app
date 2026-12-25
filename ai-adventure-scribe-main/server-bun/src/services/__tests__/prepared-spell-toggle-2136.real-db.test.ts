/**
 * #2136 (from #167 item 10): a prepared caster changes a prepared spell, reloads, and the sheet
 * shows the old list.
 *
 * The toggle wrote only `character_spells.is_prepared`. Both reads of a reload,
 * GET /v1/characters/:id (`prepared_spells`) and GET /v1/characters/:id/spells, use the
 * `characters.prepared_spells` column. Also, the sheet names a spell by its catalog slug
 * ("magic-missile", from `convertSpellIdsToFrontend`), and the route compared that slug with a
 * uuid column.
 *
 * Real: the create, save, toggle and read routes and the database. Stubbed: auth and the logger.
 * Requires TEST_DATABASE_URL or DATABASE_URL — see fixtures/real-db.ts.
 */
import { afterAll, beforeAll, expect, it, mock } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';

import {
  closeRealDb,
  describeWithDb,
  grantLegendPlan,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from './fixtures/real-db.js';
import {
  campaigns,
  characterSpells,
  characterStats,
  characters,
  spells,
} from '../../../../db/schema/index';

const stub = () => ({
  info: mock(() => {}),
  warn: mock(() => {}),
  error: mock(() => {}),
  debug: mock(() => {}),
  child: () => stub(),
});
mock.module('../../lib/logger.js', () => ({
  logger: stub(),
  combatLogger: stub(),
  spellLogger: stub(),
  progressionLogger: stub(),
  errorLogSerializers: {},
}));

const userId = testId('prepared-toggle-user');
mock.module('../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) =>
    request.headers.get('authorization') === 'Bearer owner'
      ? { user: { userId, email: 'prepared-toggle@example.test', plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' },
}));

if (hasRealDb) {
  process.env.PORT ??= '3100';
  process.env.CORS_ORIGIN ??= 'http://localhost:3100';
  process.env.WORKOS_API_KEY ??= 'test-dummy-key';
  process.env.WORKOS_CLIENT_ID ??= 'test-dummy-client-id';
}

const pipeline = await importWithRealDb(async () => {
  const { createRequestPipelineApp } = await import('../../http-pipeline.js');
  const { charactersRoutes } = await import('../../routes/v1/characters.js');
  return createRequestPipelineApp().use(charactersRoutes);
});

const CASTERS = [
  { cls: 'Wizard', keep: 'Magic Missile', drop: 'Sleep', add: 'Mage Armor' },
  { cls: 'Cleric', keep: 'Bless', drop: 'Bane', add: 'Cure Wounds' },
  { cls: 'Druid', keep: 'Entangle', drop: 'Goodberry', add: 'Faerie Fire' },
  { cls: 'Paladin', keep: 'Bless', drop: 'Command', add: 'Cure Wounds' },
];

const slug = (name: string): string => name.toLowerCase().replace(/ /g, '-');

describeWithDb('a changed prepared spell survives a reload (#2136)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const created: string[] = [];
  let campaignId = '';

  const call = async (method: string, path: string, body?: unknown): Promise<Response> =>
    (await pipeline).handle(
      new Request(`http://localhost/v1/characters${path}`, {
        method,
        headers: { authorization: 'Bearer owner', 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );

  /** What the two reads of a page reload say is prepared. */
  const reload = async (id: string): Promise<{ record: string[]; list: string[] }> => {
    const record = (await (await call('GET', `/${id}`)).json()) as { prepared_spells: string };
    const list = (await (await call('GET', `/${id}/spells`)).json()) as {
      spells: Array<{ name: string; is_prepared: boolean }>;
    };
    return {
      record: (record.prepared_spells ?? '').split(',').filter(Boolean).sort(),
      list: list.spells
        .filter((spell) => spell.is_prepared)
        .map((spell) => spell.name)
        .sort(),
    };
  };

  const newCaster = async (cls: string, known: string[], prepared: string[]): Promise<string> => {
    const res = await call('POST', '', {
      name: `Reload ${cls}`,
      class: cls,
      level: 5,
      campaign_id: campaignId,
      stats: {
        strength: 10,
        dexterity: 10,
        constitution: 10,
        intelligence: 16,
        wisdom: 16,
        charisma: 16,
      },
      known_spells: known.join(','),
      prepared_spells: prepared.join(','),
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    created.push(id);
    const save = await call('POST', `/${id}/spells`, {
      spells: known.map(slug),
      className: cls,
      prepared: prepared.map(slug),
    });
    expect(save.status).toBe(200);
    return id;
  };

  beforeAll(async () => {
    await grantLegendPlan(userId);
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: 'Prepared reload' })
      .returning({ id: campaigns.id });
  });

  afterAll(async () => {
    if (created.length) {
      await db.delete(characterSpells).where(inArray(characterSpells.characterId, created));
      await db.delete(characterStats).where(inArray(characterStats.characterId, created));
      await db.delete(characters).where(inArray(characters.id, created));
    }
    if (campaignId) await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  it.each(CASTERS)(
    '$cls: one spell off, one spell on, reload',
    async ({ cls, keep, drop, add }) => {
      const id = await newCaster(cls, [keep, drop, add], [keep, drop]);

      const off = await call('PATCH', `/${id}/spells/${slug(drop)}/preparation`, {
        is_prepared: false,
      });
      expect(off.status).toBe(200);
      const on = await call('PATCH', `/${id}/spells/${slug(add)}/preparation`, {
        is_prepared: true,
      });
      expect(on.status).toBe(200);

      const expected = [add, keep].sort();
      expect(await reload(id)).toEqual({ record: expected, list: expected });
    },
  );

  it('takes the spell id of the database too, and a repeated toggle changes nothing', async () => {
    const id = await newCaster('Wizard', ['Magic Missile', 'Sleep'], ['Magic Missile']);
    const [sleep] = await db.select({ id: spells.id }).from(spells).where(eq(spells.name, 'Sleep'));
    for (let i = 0; i < 2; i += 1) {
      const res = await call('PATCH', `/${id}/spells/${sleep.id}/preparation`, {
        is_prepared: true,
      });
      expect(res.status).toBe(200);
    }
    expect((await reload(id)).record).toEqual(['Magic Missile', 'Sleep']);
  });

  it('keeps the other prepared spells when the column was empty', async () => {
    const id = await newCaster('Wizard', ['Magic Missile', 'Sleep', 'Mage Armor'], []);
    await db
      .update(characterSpells)
      .set({ isPrepared: true })
      .where(eq(characterSpells.characterId, id));

    const res = await call('PATCH', `/${id}/spells/sleep/preparation`, { is_prepared: false });

    expect(res.status).toBe(200);
    expect((await reload(id)).record).toEqual(['Mage Armor', 'Magic Missile']);
  });

  // #2291: a premade is saved with its spell columns only, so it has no `character_spells` rows.
  const newPremade = async (known: string, prepared: string): Promise<string> => {
    const res = await call('POST', '', {
      name: 'Premade Wizard',
      class: 'Wizard',
      level: 1,
      campaign_id: campaignId,
      stats: { intelligence: 14 },
      known_spells: known,
      prepared_spells: prepared,
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    created.push(id);
    return id;
  };
  const toggle = async (id: string, spell: string, on: boolean): Promise<number> =>
    (await call('PATCH', `/${id}/spells/${spell}/preparation`, { is_prepared: on })).status;

  it('a premade with no spell rows changes its prepared spells, inside its limit', async () => {
    // Intelligence 14 at level 1: three prepared spells.
    const id = await newPremade('sleep, identify, mage-armor, grease', 'sleep, identify, grease');
    expect(await toggle(id, 'mage-armor', true)).toBe(409);
    expect(await toggle(id, 'grease', false)).toBe(200);
    expect(await toggle(id, 'mage-armor', true)).toBe(200);
    expect((await reload(id)).record).toEqual(['Mage Armor', 'identify', 'sleep']);
    expect(await toggle(id, 'magic-missile', true)).toBe(404);
  });

  it('a premade with nothing recorded as prepared loses only the spell taken off', async () => {
    const id = await newPremade('sleep, identify', '');
    expect(await toggle(id, 'sleep', false)).toBe(200);
    expect((await reload(id)).record).toEqual(['Identify']);
  });

  it('two toggles at the same time on a premade both stay', async () => {
    const id = await newPremade('sleep, identify, mage-armor', 'sleep');
    expect(
      await Promise.all([toggle(id, 'identify', true), toggle(id, 'mage-armor', true)]),
    ).toEqual([200, 200]);
    expect((await reload(id)).record).toEqual(['Identify', 'Mage Armor', 'sleep']);
  });

  it('answers 404 for a spell that does not exist, and changes nothing', async () => {
    const id = await newCaster('Wizard', ['Magic Missile', 'Sleep'], ['Magic Missile']);

    const res = await call('PATCH', `/${id}/spells/no-such-spell/preparation`, {
      is_prepared: true,
    });

    expect(res.status).toBe(404);
    expect((await reload(id)).record).toEqual(['Magic Missile']);
  });
});
