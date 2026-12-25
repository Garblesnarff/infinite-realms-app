/**
 * #2291: every spell that the sheet of a caster shows can be cast from the sheet, or the player can
 * do what the refusal says and then cast it. Nobody is refused for something they cannot repair.
 *
 * The heroes are made as the app makes them: each premade caster through the starter seed, and each
 * caster class through the wizard's save, with every class spell of the level in the spell list.
 * Real: the character routes, the client's loader, the sheet's view model and Cast message, the DM
 * gate, and the database. Stubbed: the sign-in, and the client's HTTP calls, which go to the routes.
 */
import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';

import { campaigns, characters, gameSessions } from '../../../../../db/schema/index';
import { highestSpellLevel } from '../../../../../shared/spell-slot-tables';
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
  ...(await import('../../../services/dm/dm-feature-gate')),
}));

// The client modules resolve "@/" from the app's tsconfig, which the server's typecheck does not
// read, so they load by a path that it does not follow.
const clientModule = (path: string) => import(`../../../../../src/${path}`);

interface SheetSpell {
  id: string;
  name: string;
  level: number | null;
  isPrepared: boolean;
  canPrepare: boolean;
}
interface CatalogSpell {
  id: string;
  name: string;
  level: number;
}
interface Caster {
  name: string;
  payload: Record<string, unknown>;
  save?: { spells: string[]; prepared: string[]; className: string };
}

const CLASSES = ['Bard', 'Cleric', 'Druid', 'Paladin', 'Ranger', 'Sorcerer', 'Warlock', 'Wizard'];
const PREPARING = ['Cleric', 'Druid', 'Paladin', 'Wizard'];
/** The subclasses that keep spells always prepared, as the wizard stores the choice. */
const SUBCLASS_CHOICE: Record<string, Record<string, string>> = {
  Cleric: { 'divine-domain': 'Life Domain: Focuses on healing and protection' },
  Paladin: { 'sacred-oath': 'Oath of Devotion: The ideal of the knight in shining armor' },
};
const SCORES = {
  strength: 10,
  dexterity: 10,
  constitution: 10,
  intelligence: 16,
  wisdom: 16,
  charisma: 16,
};

describeWithDb('#2291 every spell on the sheet can be cast from the sheet', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const userId = testId('sheet-cast-sweep');
  const made: string[] = [];
  const spies: Array<{ mockRestore: () => void }> = [];
  let campaignId = '';
  let app: { handle: (request: Request) => Promise<Response> };
  let client: Record<string, any>;
  let characterSpellService: any;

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
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('sheet-cast-sweep') })
      .returning({ id: campaigns.id });
    client = {
      ...(await clientModule('services/character/starter-character-seeding')),
      ...(await clientModule('services/character/__tests__/seeded-premade-templates')),
      ...(await clientModule('services/load-character-with-spells')),
      ...(await clientModule('features/game-session/components/game/overhaul/spell-view-model')),
      ...(await clientModule('utils/character-calculations')),
      ...(await clientModule('utils/spell-id-mapping')),
      ...(await clientModule('data/spells/api')),
    };
    const { userDataApi } = await clientModule('services/user-data-api');
    ({ characterSpellService } = await clientModule('services/characterSpellApi'));
    const { issue1784Api } = await clientModule('services/issue-1784-api');
    spies.push(
      spyOn(userDataApi, 'getCharacter').mockImplementation((async (id: string) =>
        (await call('GET', `/${id}`)).json()) as never),
      spyOn(characterSpellService, 'fetchWithAuth').mockImplementation((async (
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

  /** A premade as the starter seed makes it. Its trinkets stay out: they have no spell. */
  const premades = (level: number): Caster[] =>
    client
      .readSeededPremadeTemplates()
      .filter((template: { class: string }) => CLASSES.includes(template.class))
      .map((template: { class: string; name: string }) => ({
        name: `premade ${template.name} (${template.class}) ${level}`,
        payload: {
          ...client.buildStarterCharacterSeed({ ...template, level }, campaignId),
          inventory_items: undefined,
        },
      }));

  /**
   * A hero as the wizard saves it (use-character-save.ts): ids in the known column, names in the
   * prepared column, then the spell save. A cleric, druid or paladin has no known list there.
   * - "picks": the number of spells that the level gives.
   * - "every spell": each class spell up to the level, all prepared, so the sheet shows each one.
   * - "a long book": each class spell is known, and only the number of the level is prepared.
   */
  const wizardMade = (
    className: string,
    level: number,
    list: 'picks' | 'every spell' | 'a long book',
  ): Caster => {
    const all = client.getClassSpells(className) as Record<'cantrips' | 'spells', CatalogSpell[]>;
    const seed = client.buildStarterSpellSeed(
      { name: 'x', race: 'Human', class: className, level },
      SCORES,
    );
    const chosen = (ids: string[]) => all.spells.filter((spell) => ids.includes(spell.id));
    const top = highestSpellLevel(className, level);
    const upToLevel = all.spells.filter((spell) => spell.level <= top);
    const known = list === 'picks' ? chosen(seed.knownSpells) : upToLevel;
    const prepared = !PREPARING.includes(className)
      ? []
      : list === 'every spell'
        ? upToLevel
        : chosen(seed.preparedSpells);
    const listsKnown = className === 'Wizard' || !prepared.length || list === 'a long book';
    const cantrips = all.cantrips.map((spell) => spell.id);
    const ids = [...cantrips, ...[...known, ...prepared].map((spell) => spell.id)];
    return {
      name: `wizard-made ${className} ${level}, ${list}`,
      payload: {
        name: `Sweep ${className}`,
        race: 'Human',
        class: className,
        level,
        campaign_id: campaignId,
        stats: SCORES,
        cantrips: cantrips.join(','),
        known_spells: listsKnown ? known.map((spell) => spell.id).join(',') : '',
        prepared_spells: prepared.map((spell) => spell.name).join(','),
        ...(SUBCLASS_CHOICE[className] ? { class_features: SUBCLASS_CHOICE[className] } : {}),
      },
      save: {
        spells: client.convertSpellIdsToDatabase([...new Set(ids)]),
        prepared: client.convertSpellIdsToDatabase(prepared.map((spell) => spell.id)),
        className,
      },
    };
  };

  /** What the sheet lists after a page load, with the Cast message of each button. */
  const sheetOf = async (id: string): Promise<Array<SheetSpell & { message: string }>> => {
    const hero = await client.loadCharacterWithSpells(id);
    const { spells, spellcasting } = client.buildSpellsViewModel(
      hero,
      client.calculateAllCharacterStats(hero),
    );
    return [...spells.cantrips, ...spells.known].map((spell: SheetSpell) => ({
      ...spell,
      message: client.buildSpellCastMessage(spell, spellcasting?.slots),
    }));
  };

  /** One Cast press at the DM gate: the spells it took, or the line that refused. */
  const press = async (
    sessionId: string,
    message: string,
  ): Promise<{ took: string[]; line: string }> => {
    let took: string[] = [];
    const reply = await real.refuseFeaturesCharacterLacks({
      result: { text: JSON.stringify({ text: 'The air hums.' }) } as never,
      userId,
      sessionId,
      playerInput: message,
      onCastsAllowed: (casts) => (took = casts.spells),
    });
    return { took, line: (JSON.parse(reply.text) as { text: string }).text };
  };

  const sweep = async (caster: Caster): Promise<{ pressed: number; stuck: string[] }> => {
    const created = await call('POST', '', caster.payload);
    const hero = (await created.json()) as { id: string };
    expect([caster.name, created.status, created.ok ? '' : hero]).toEqual([caster.name, 201, '']);
    const { id } = hero;
    made.push(id);
    if (caster.save) {
      const saved = await call('POST', `/${id}/spells`, caster.save);
      expect([caster.name, saved.status, saved.ok ? '' : await saved.text()]).toEqual([
        caster.name,
        200,
        '',
      ]);
    }
    const [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId: id, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    const sheet = await sheetOf(id);
    const stuck: string[] = [];
    for (const spell of sheet) {
      const first = await press(sessionId, spell.message);
      if (first.took.join() === spell.name) continue;
      // The refusal says what to do. Do it on the sheet, with room made on the prepared list.
      if (!first.line.endsWith('Prepare it on the sheet first.') || !spell.canPrepare) {
        stuck.push(`${caster.name}: ${spell.message} -> ${first.line}`);
        continue;
      }
      const toggle = (spellId: string, on: boolean): Promise<string> =>
        characterSpellService.updateSpellPreparation(id, spellId, on).then(
          () => 'ok',
          (error: Error) => error.message,
        );
      const off = sheet.find((other) => other.isPrepared && other.canPrepare && other.level);
      const statuses = [off ? await toggle(off.id, false) : 'ok', await toggle(spell.id, true)];
      const now = (await sheetOf(id)).find((other) => other.name === spell.name);
      const second = await press(sessionId, now?.message ?? '');
      if (statuses.join() !== 'ok,ok' || !now?.isPrepared || second.took.join() !== spell.name)
        stuck.push(`${caster.name}: ${spell.name} prepare ${statuses.join()} -> ${second.line}`);
      await toggle(spell.id, false);
      if (off) await toggle(off.id, true);
    }
    return { pressed: sheet.length, stuck };
  };

  const sweepAll = async (casters: Caster[]): Promise<{ pressed: number; stuck: string[] }> => {
    const all = { pressed: 0, stuck: [] as string[] };
    for (const caster of casters) {
      const { pressed, stuck } = await sweep(caster);
      all.pressed += pressed;
      all.stuck.push(...stuck);
    }
    return all;
  };

  it.each([1, 4, 7])(
    'each premade caster at level %i',
    async (level) => {
      const { pressed, stuck } = await sweepAll(premades(level));
      expect(stuck).toEqual([]);
      expect(pressed).toBeGreaterThan(100);
    },
    120_000,
  );

  it.each(CLASSES)(
    'a wizard-made %s at levels 1, 3, 5 and 9',
    async (className) => {
      const { pressed, stuck } = await sweepAll([
        ...[1, 3, 5, 9].map((level) => wizardMade(className, level, 'picks')),
        wizardMade(className, 9, 'every spell'),
        ...(PREPARING.includes(className) ? [wizardMade(className, 9, 'a long book')] : []),
      ]);
      expect(stuck).toEqual([]);
      expect(pressed).toBeGreaterThan(20);
    },
    120_000,
  );
});
