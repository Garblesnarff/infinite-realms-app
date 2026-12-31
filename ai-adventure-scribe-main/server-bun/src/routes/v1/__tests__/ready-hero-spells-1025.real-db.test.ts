/**
 * #1025: the 12 shipped ready-made heroes whose spells the seeder picks, through the real create
 * route on a real database, and read back as the game reads them.
 *
 * The bodies are what the client sends. `ready-made-hero-spells-1025.test.ts` holds the client to
 * exactly these. Requires TEST_DATABASE_URL or DATABASE_URL, see fixtures/real-db.ts.
 */
import { readFileSync } from 'node:fs';

import { afterAll, beforeAll, expect, it, mock } from 'bun:test';
import { inArray } from 'drizzle-orm';

import { characters } from '../../../../../db/schema/index';
import { assessPlayerCombatSpell } from '../../../data/spellData';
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
  process.env.DATABASE_URL ??= process.env.TEST_DATABASE_URL;
  process.env.CORS_ORIGIN ??= 'http://localhost:5173';
  process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
  process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';
  process.env.PORT ??= '8888';
}

type Body = Record<string, unknown> & { name: string; class: string };
const BODIES = (
  JSON.parse(
    readFileSync(
      new URL('../../../../../shared/test-fixtures/ready-made-heroes-1025.json', import.meta.url),
      'utf8',
    ),
  ) as Array<{ payload?: Body }>
).flatMap(({ payload }) => payload ?? []);

/** Hit points and armor class by hand from the 2014 rules; the spells that each fight casts first. */
const EXPECTED: Record<string, { hp: number; ac: number; fight: string[] }> = {
  'The Thespian': { hp: 9, ac: 13, fight: ['vicious-mockery', 'thunderwave', 'healing-word'] },
  'The Storyteller': { hp: 9, ac: 13, fight: ['vicious-mockery', 'thunderwave', 'healing-word'] },
  'The Lovesick': { hp: 9, ac: 15, fight: ['fire-bolt', 'burning-hands', 'magic-missile'] },
  'The Hedgewitch': { hp: 10, ac: 12, fight: ['produce-flame', 'thunderwave', 'cure-wounds'] },
  'The Faithful': { hp: 10, ac: 16, fight: ['sacred-flame', 'guiding-bolt', 'cure-wounds'] },
  Rainmoss: { hp: 24, ac: 14, fight: ['produce-flame', 'thunderwave', 'cure-wounds'] },
  'Tavo Brejo': { hp: 28, ac: 15, fight: ['cure-wounds'] },
  'Clarice Faro': { hp: 23, ac: 14, fight: ['fire-bolt', 'burning-hands', 'scorching-ray'] },
  'Iolanda of the Coil': { hp: 28, ac: 18, fight: ['cure-wounds', 'bless'] },
  'Hedvika Tichá': { hp: 20, ac: 12, fight: ['fire-bolt', 'mage-armor', 'scorching-ray'] },
  'Vojtěch Zvonař': { hp: 27, ac: 18, fight: ['sacred-flame', 'guiding-bolt', 'healing-word'] },
  'Rozálie Černá': { hp: 21, ac: 13, fight: ['vicious-mockery', 'healing-word', 'shatter'] },
};

const ids = (column: unknown): string[] =>
  String(column ?? '')
    .split(/,\s*/)
    .filter(Boolean);

describeWithDb('ready-made heroes with picked spells (#1025)', () => {
  let call: (path: string, body?: unknown) => Promise<Response>;
  const created: string[] = [];

  beforeAll(async () => {
    userId = testId('user-1025-heroes');
    await grantLegendPlan(userId);
    const { createRequestPipelineApp, charactersRoutes } = await importWithRealDb(async () => ({
      ...(await import('../../../http-pipeline.ts')),
      ...(await import('../characters.ts')),
    }));
    const app = createRequestPipelineApp().use(charactersRoutes);
    call = async (path, body) =>
      app.handle(
        new Request(`http://localhost${path}`, {
          method: body ? 'POST' : 'GET',
          headers: { 'Content-Type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        }),
      );
  });

  afterAll(async () => {
    if (created.length > 0)
      await realDb().delete(characters).where(inArray(characters.id, created));
    await closeRealDb();
  });

  it('has all 12', () => {
    expect(BODIES.map(({ name }) => name).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(BODIES.map((body) => [body.name, body] as const))('%s', async (name, body) => {
    const res = await call('/v1/characters', body);
    const text = await res.text();
    expect(res.status, text.slice(0, 300)).toBe(201);
    const { id } = JSON.parse(text) as { id: string };
    created.push(id);

    const sheet = await (await call(`/v1/characters/${id}`)).json();
    const { hp, ac, fight } = EXPECTED[name];
    expect([sheet.stats.max_hit_points, sheet.stats.armor_class]).toEqual([hp, ac]);
    // The server adds the domain and oath spells to the known column; the picks stay as sent.
    expect(ids(sheet.cantrips)).toEqual(ids(body.cantrips));
    expect(ids(sheet.prepared_spells)).toEqual(ids(body.prepared_spells));
    if (body.known_spells) expect(ids(sheet.known_spells)).toEqual(ids(body.known_spells));

    // What the hero can cast in a fight: cantrips, and the prepared spells or the known ones.
    const held = [...ids(sheet.cantrips), ...ids(sheet.prepared_spells || sheet.known_spells)];
    for (const spell of fight) {
      expect(held, spell).toContain(spell);
      expect(assessPlayerCombatSpell(spell, null, 9).castable, spell).toBe(true);
    }

    // The sheet does not ask for a spell or a cantrip: the race's cantrip is not counted as one.
    const { owed } = await (await call(`/v1/characters/${id}/level-choices`)).json();
    const kinds = (owed as Array<{ kind: string }>).map(({ kind }) => kind);
    expect(kinds).not.toContain('cantrips');
    expect(kinds).not.toContain('spells');
  });
});
