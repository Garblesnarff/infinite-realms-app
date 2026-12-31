/**
 * #2373: a spell learned at a level-up is on the sheet in the game, can be prepared and unprepared
 * there, and stays so after a reload. Every row of the `spells` table is found again, in a hero who
 * stores names, slugs or uuids. Real: the character routes, the client's loader, view model and
 * Prepare call, the database. Stubbed: the sign-in, and the client's HTTP, which goes to the routes.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL — see services/__tests__/fixtures/real-db.ts.
 */
import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';

import { campaigns, characters, characterStats, spells } from '../../../../../db/schema/index';
import { slugForLookup } from '../../../../../shared/slug-for-lookup';
import { RETIRED_SPELL_ID_TO_CANONICAL } from '../../../../../shared/spell-aliases';
import {
  closeRealDb,
  describeWithDb,
  grantLegendPlan,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db';

process.env.PORT ??= '8894';
process.env.CORS_ORIGIN ??= 'http://localhost:8892';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';

const real = await importWithRealDb(async () => ({
  auth: await import('../../../lib/auth'),
  ...(await import('../../../http-pipeline')),
  ...(await import('../characters')),
}));

// The client modules resolve "@/" from the app's tsconfig, which the server's typecheck does not
// read, so they load by a path that it does not follow.
const clientModule = (path: string) => import(`../../../../../src/${path}`);

interface SheetSpell {
  id: string;
  name: string;
  level: number | null;
  isPrepared: boolean;
}

describeWithDb('#2373 a learned spell on the sheet in the game', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const userId = testId('learned-spells');
  const made: string[] = [];
  const spies: Array<{ mockRestore: () => void }> = [];
  let campaignId = '';
  let app: { handle: (request: Request) => Promise<Response> };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let client: Record<string, any>;
  let table: Array<{ id: string; name: string; level: number }> = [];

  const call = async (method: string, path: string, body?: unknown): Promise<Response> =>
    app.handle(
      new Request(`http://localhost/v1/characters${path}`, {
        method,
        headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );

  beforeAll(async () => {
    app = real.createRequestPipelineApp().use(real.charactersRoutes);
    spies.push(
      spyOn(real.auth, 'authenticateRequest').mockResolvedValue({
        user: { userId, email: 'user@example.test', plan: 'legend' },
        error: null,
      } as never),
    );
    await grantLegendPlan(userId);
    // Another suite can put the two retired rows (#254) back into a shared scratch database.
    table = (
      await db.select({ id: spells.id, name: spells.name, level: spells.level }).from(spells)
    ).filter((spell) => !RETIRED_SPELL_ID_TO_CANONICAL[spell.id]);
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('learned-spells') })
      .returning({ id: campaigns.id });
    client = {
      ...(await clientModule('services/load-character-with-spells')),
      ...(await clientModule('features/game-session/components/game/overhaul/spell-view-model')),
      ...(await clientModule('utils/character-calculations')),
      ...(await clientModule('services/characterSpellApi')),
    };
    const { userDataApi } = await clientModule('services/user-data-api');
    const { issue1784Api } = await clientModule('services/issue-1784-api');
    spies.push(
      spyOn(userDataApi, 'getCharacter').mockImplementation((async (id: string) =>
        (await call('GET', `/${id}`)).json()) as never),
      spyOn(client.characterSpellService, 'fetchWithAuth').mockImplementation((async (
        url: string,
        options: RequestInit = {},
      ) => {
        const response = await call(
          options.method ?? 'GET',
          url.replace('/v1/characters', ''),
          options.body ? JSON.parse(options.body as string) : undefined,
        );
        if (!response.ok) throw new Error(`${response.status}`);
        return response;
      }) as never),
      spyOn(issue1784Api, 'getCharacterEquipment').mockResolvedValue([] as never),
    );
  });

  afterAll(async () => {
    if (made.length) await db.delete(characters).where(inArray(characters.id, made));
    if (campaignId) await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    spies.forEach((spy) => spy.mockRestore());
    await closeRealDb();
  });

  const makeHero = async (values: Partial<typeof characters.$inferInsert>): Promise<string> => {
    const [{ id }] = await db
      .insert(characters)
      .values({ userId, campaignId, name: 'Ilse', race: 'Human', class: 'Wizard', ...values })
      .returning({ id: characters.id });
    made.push(id);
    await db.insert(characterStats).values({
      characterId: id,
      intelligence: 18,
      maxHitPoints: 20,
      currentHitPoints: 20,
    });
    return id;
  };

  /** What the sheet lists after a page load. */
  const sheetOf = async (id: string): Promise<SheetSpell[]> => {
    const hero = await client.loadCharacterWithSpells(id);
    const view = client.buildSpellsViewModel(hero, client.calculateAllCharacterStats(hero));
    return [...view.spells.cantrips, ...view.spells.known];
  };

  const asShown = (list: Array<{ name: string; level: number | null }>): string[] =>
    list.map((spell) => `${spell.name} ${spell.level}`).sort();

  it.each([
    ['names', (spell: { name: string }) => [spell.name]],
    ['slugs', (spell: { name: string }) => [slugForLookup(spell.name)]],
    ['uuids', (spell: { id: string }) => [spell.id]],
    [
      'all three',
      (spell: { id: string; name: string }) => [spell.name, slugForLookup(spell.name), spell.id],
    ],
  ])(
    'every spell of the table is there once, in a hero who stores %s',
    async (_, refs) => {
      expect(table.length).toBeGreaterThan(300);
      const column = (want: (level: number) => boolean) =>
        table
          .filter((spell) => want(spell.level))
          .flatMap(refs as (spell: (typeof table)[number]) => string[])
          .join(',');
      const fireball = table.find((spell) => spell.name === 'Fireball')!;
      const id = await makeHero({
        level: 20,
        cantrips: column((level) => level === 0),
        knownSpells: column((level) => level > 0),
        preparedSpells: (refs as (spell: (typeof table)[number]) => string[])(fireball).join(','),
      });
      const sheet = await sheetOf(id);
      expect(asShown(sheet)).toEqual(asShown(table));
      expect(sheet.filter((spell) => spell.level && spell.isPrepared).map((s) => s.name)).toEqual([
        'Fireball',
      ]);
    },
    60_000,
  );

  it('learned at a level-up: on the sheet, prepared, reloaded, unprepared, reloaded', async () => {
    const id = await makeHero({
      level: 5,
      cantrips: 'Fire Bolt,Light,Mage Hand',
      knownSpells: 'Magic Missile,Shield,Sleep,Mage Armor,Detect Magic,Burning Hands',
      preparedSpells: 'Magic Missile,Shield',
    });
    const learned = [
      'Ray of Sickness',
      'Scorching Ray',
      'Misty Step',
      'Shatter',
      'Web',
      'Counterspell',
    ];
    const idOf = (name: string) => table.find((spell) => spell.name === name)!.id;
    const { owed } = (await (await call('GET', `/${id}/level-choices`)).json()) as {
      owed: Array<{ kind: string; level: number }>;
    };
    for (const [kind, names] of [
      ['spells', learned],
      ['cantrips', ['Poison Spray']],
    ] as const) {
      const level = owed.find((entry) => entry.kind === kind)?.level;
      const taken = await call('POST', `/${id}/level-choices`, {
        kind,
        level,
        spellIds: names.map(idOf),
      });
      expect(taken.status, await taken.clone().text()).toBe(200);
    }

    const names = async (only?: 'prepared') =>
      (await sheetOf(id))
        .filter((spell) => !only || (spell.isPrepared && spell.level))
        .map((spell) => spell.name);
    expect(await names()).toEqual(expect.arrayContaining([...learned, 'Poison Spray']));
    expect(await names()).toHaveLength(4 + 6 + learned.length);

    // The sheet's own Prepare button sends the id that the sheet has.
    const press = async (name: string, on: boolean) => {
      const spell = (await sheetOf(id)).find((entry) => entry.name === name)!;
      await client.characterSpellService.updateSpellPreparation(id, spell.id, on);
    };
    for (const name of learned) {
      await press(name, true);
      expect(await names('prepared')).toEqual(['Magic Missile', 'Shield', name]);
      await press(name, false);
      expect(await names('prepared')).toEqual(['Magic Missile', 'Shield']);
    }
  }, 60_000);
});
