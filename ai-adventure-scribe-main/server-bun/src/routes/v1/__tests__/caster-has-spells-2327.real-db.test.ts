/**
 * #2327: a caster has his spells, through the real routes and a real database. Only the sign-in and
 * the model are stubbed.
 *
 * - A cleric, druid or paladin prepares from the whole class list. Before, only a spell picked at
 *   creation had a row, and every other one was a 404.
 * - Such a spell is then on the action bar, takes its slot in a fight and in the story.
 * - A cantrip of the race never makes the server refuse the whole list.
 * - A hero that was saved without his first spells is offered them.
 */
import { afterAll, beforeAll, expect, it, mock, spyOn } from 'bun:test';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { Elysia } from 'elysia';

import {
  campaigns,
  characters,
  characterSpells,
  characterSpellSlots,
  characterStats,
  classes,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  dialogueHistory,
  gameSessions,
  spells,
} from '../../../../../db/schema/index';
import { prepareSpellRequest } from '../../../../../shared/test-fixtures/prepared-spell-2327';
import { healingChipIntent } from '../../../../../shared/test-fixtures/spell-chip-casts';
import {
  closeRealDb,
  describeWithDb,
  grantLegendPlan,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db';

mock.module('../../../middleware/rate-limit.js', () => ({
  planRateLimit: () => new Elysia({ name: 'test-plan-rate-limit' }),
}));

process.env.PORT ??= '8893';
process.env.CORS_ORIGIN ??= 'http://localhost:8891';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';
process.env.OPENROUTER_API_KEY ??= 'test-openrouter-key';

const real = await importWithRealDb(async () => ({
  auth: await import('../../../lib/auth'),
  ...(await import('../../../services/dm/castable-spells')),
  ...(await import('../../../services/llm-provider-service')),
  ...(await import('../../../http-pipeline')),
  ...(await import('../llm')),
  ...(await import('../characters')),
  ...(await import('../combat/index')),
}));

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const slug = (name: string): string => name.toLowerCase().replace(/ /g, '-');

describeWithDb('#2327 a caster has his spells', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const owner = testId('caster-2327');
  const stranger = testId('caster-2327-other');
  const made: string[] = [];
  const spies: Array<{ mockRestore: () => void }> = [];
  let campaignId = '';
  let app: { handle: (request: Request) => Promise<Response> };

  const call = async (method: string, path: string, body?: unknown, userId = owner) => {
    const response = await app.handle(
      new Request(`http://localhost/v1${path}`, {
        method,
        headers: { authorization: `Bearer ${userId}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    return { status: response.status, json: (await response.json()) as Json };
  };

  beforeAll(async () => {
    app = real
      .createRequestPipelineApp()
      .use(real.charactersRoutes)
      .use(real.combatRoutes)
      .use(real.llmRoutes);
    spies.push(
      spyOn(real.auth, 'authenticateRequest').mockImplementation((async (request: Request) => ({
        user: {
          userId: request.headers.get('authorization')?.replace('Bearer ', ''),
          email: 'user@example.test',
          plan: 'tester',
        },
        error: null,
      })) as never),
      spyOn(real.LLMProviderService, 'generate').mockResolvedValue({
        text: JSON.stringify({
          text: 'The air hums.',
          options: [],
          narration_segments: [],
          roll_requests: [],
          combat_transition: 'none',
          combatants: [],
          combat_actions: [],
          map_actions: [],
          handout_actions: [],
          scene_spec: null,
        }),
        provider: 'openrouter',
        model: 't/m',
        usage: { inputTokens: 1, outputTokens: 1 },
      } as never),
    );
    await grantLegendPlan(owner);
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId: owner, name: testId('2327') })
      .returning({ id: campaigns.id });
  });

  afterAll(async () => {
    spies.forEach((spy) => spy.mockRestore());
    if (made.length) {
      const sessions = db
        .select({ id: gameSessions.id })
        .from(gameSessions)
        .where(inArray(gameSessions.characterId, made));
      await db.delete(dialogueHistory).where(inArray(dialogueHistory.sessionId, sessions));
      await db.delete(gameSessions).where(inArray(gameSessions.characterId, made));
      await db.delete(characters).where(inArray(characters.id, made));
    }
    if (campaignId) await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await db.execute(sql`DELETE FROM ai_usage WHERE user_id = ${owner}`);
    await closeRealDb();
  });

  /** A hero as the wizard saves him: the create body, then the spell save when he has spells. */
  const newHero = async (
    hero: { class: string; level?: number; race?: string; subrace?: string } & Json,
    picks: { spells: string[]; prepared?: string[] } = { spells: [] },
  ): Promise<string> => {
    const created = await call('POST', '/characters', {
      name: `${hero.class} hero`,
      level: 1,
      campaign_id: campaignId,
      stats: {
        strength: 10,
        dexterity: 10,
        constitution: 10,
        intelligence: 16,
        wisdom: 16,
        charisma: 16,
      },
      ...hero,
    });
    expect(created.status).toBe(201);
    made.push(created.json.id);
    if (picks.spells.length) {
      const saved = await call('POST', `/characters/${created.json.id}/spells`, {
        spells: picks.spells.map(slug),
        className: hero.class,
        prepared: (picks.prepared ?? []).map(slug),
      });
      expect(saved.json).toEqual({
        success: true,
        message: 'Character spells saved successfully',
      });
    }
    return created.json.id;
  };
  const prepare = (id: string, spell: string, on = true, userId = owner) => {
    const { method, path, body } = prepareSpellRequest(id, slug(spell), on);
    return call(method, path.replace('/v1', ''), body, userId);
  };
  const sheet = async (id: string) => {
    const { json } = await call('GET', `/characters/${id}`);
    const list = (text: string | null) => (text ?? '').split(',').filter(Boolean).sort();
    return { known: list(json.known_spells), prepared: list(json.prepared_spells) };
  };
  const rowsOf = async (id: string) =>
    db
      .select({ name: spells.name, prepared: characterSpells.isPrepared })
      .from(characterSpells)
      .innerJoin(spells, eq(characterSpells.spellId, spells.id))
      .where(eq(characterSpells.characterId, id))
      .orderBy(asc(spells.name));

  it.each([
    { class: 'Cleric', level: 5, had: 'Bane', adds: ['Guiding Bolt', 'Spirit Guardians'] },
    { class: 'Druid', level: 5, had: 'Animal Friendship', adds: ['Entangle', 'Moonbeam'] },
    { class: 'Paladin', level: 5, had: undefined, adds: ['Bless', 'Cure Wounds'] },
    { class: 'Paladin', level: 2, had: undefined, adds: ['Shield of Faith'] },
  ])('a $class of level $level prepares $adds from the class list', async (row) => {
    const had = row.had ? [row.had] : [];
    const id = await newHero(
      { class: row.class, level: row.level },
      { spells: had, prepared: had },
    );
    for (const name of row.adds) expect(await prepare(id, name)).toMatchObject({ status: 200 });
    const all = [...had, ...row.adds].sort();
    expect(await sheet(id)).toEqual({ known: all, prepared: all });
    expect((await rowsOf(id)).filter((r) => r.prepared).map((r) => r.name)).toEqual(all);
  });

  it('refuses what the rules refuse, with the reason, and changes nothing', async () => {
    const cleric = await newHero(
      { class: 'Cleric', level: 1, class_features: { 'divine-domain': { choice: 'Life Domain' } } },
      { spells: ['Bane', 'Sacred Flame'], prepared: ['Bane'] },
    );
    const before = await sheet(cleric);
    const rows = await rowsOf(cleric);
    expect(rows.map((row) => row.name)).toEqual(['Bane', 'Bless', 'Cure Wounds', 'Sacred Flame']);
    const refusals = [
      ['Magic Missile', true, 'Magic Missile is not on the Cleric spell list.', 422],
      ['Hold Person', true, 'level 2 spell. Your hero has no level 2 spell slots yet.', 422],
      ['Sacred Flame', true, 'A cantrip is always ready.', 422],
      ['Bless', false, 'Bless is always prepared.', 422],
      ['No Such Spell', true, 'This spell is not in the game.', 404],
    ] as const;
    for (const [spell, on, reason, status] of refusals) {
      const answer = await prepare(cleric, spell, on);
      expect(answer.status).toBe(status);
      expect(answer.json.error).toContain(reason);
    }
    expect(await sheet(cleric)).toEqual(before);
    expect(await rowsOf(cleric)).toEqual(rows);
    expect((await prepare(cleric, 'Command', true, stranger)).status).toBe(404);

    const wizard = await newHero(
      { class: 'Wizard' },
      { spells: ['Sleep', 'Shield'], prepared: ['Sleep'] },
    );
    expect((await prepare(wizard, 'Shield')).status).toBe(200);
    expect((await prepare(wizard, 'Magic Missile')).json.error).toBe(
      'Magic Missile is not in your spellbook.',
    );
    // A wizard's book keeps a spell that is taken off the list.
    expect((await prepare(wizard, 'Sleep', false)).status).toBe(200);
    expect(await sheet(wizard)).toEqual({ known: ['Shield', 'Sleep'], prepared: ['Shield'] });

    for (const name of ['Bard', 'Sorcerer', 'Warlock', 'Ranger', 'Fighter']) {
      const hero = await newHero({ class: name, level: 3 });
      expect((await prepare(hero, 'Cure Wounds')).json.error).toBe(
        `${name} does not prepare spells.`,
      );
    }
  });

  it('the limit holds, also for presses at the same time, and domain spells do not count', async () => {
    // Wisdom 16 at level 1: four spells. The two of the Life Domain are extra.
    const id = await newHero({
      class: 'Cleric',
      class_features: { 'divine-domain': { choice: 'Life Domain' } },
    });
    const wanted = [
      'Bane',
      'Command',
      'Sanctuary',
      'Guiding Bolt',
      'Healing Word',
      'Shield of Faith',
    ];
    const answers = await Promise.all(wanted.map((name) => prepare(id, name)));
    expect(answers.filter((answer) => answer.status === 200)).toHaveLength(4);
    expect(answers.find((answer) => answer.status === 409)?.json.error).toBe(
      'Your hero can prepare 4 spells. Take one off the list first.',
    );
    expect((await sheet(id)).prepared).toHaveLength(4);
  });

  // Most saved heroes have their spells only as names in the text columns; some have rows, or both.
  type Store = 'names' | 'rows' | 'both' | 'part';
  const STORES: Store[] = ['names', 'rows', 'both', 'part'];
  /** The same hero, with his spells kept in one store, in both, or in part in each. */
  const heroIn = async (
    store: Store,
    hero: { class: string; level?: number } & Json,
    {
      cantrips = [],
      known,
      prepared = [],
    }: { cantrips?: string[]; known: string[]; prepared?: string[] },
  ): Promise<string> => {
    const id = await newHero(hero);
    const names = {
      cantrips: cantrips.map(slug).join(', '),
      knownSpells: known.map(slug).join(', '),
      preparedSpells: prepared.map(slug).join(', '),
    };
    const inRows = store === 'names' ? [] : [...cantrips, ...known].slice(store === 'part' ? 1 : 0);
    if (inRows.length) {
      await call('POST', `/characters/${id}/spells`, {
        spells: inRows.map(slug),
        className: hero.class,
        prepared: prepared.map(slug),
      });
    }
    const empty = { cantrips: '', knownSpells: '', preparedSpells: '' };
    await db
      .update(characters)
      .set(store === 'rows' ? empty : names)
      .where(eq(characters.id, id));
    expect(await rowsOf(id)).toHaveLength(inRows.length);
    return id;
  };

  it.each(STORES)(
    'spells in %s: the class list, the limit and a spell taken off',
    async (store) => {
      // Wisdom 16 at level 1: four spells. Bane is known, but not prepared.
      const prepared = ['Bless', 'Command', 'Sanctuary'];
      const id = await heroIn(
        store,
        { class: 'Cleric' },
        { known: [...prepared, 'Bane'], prepared },
      );
      expect(await prepare(id, 'Guiding Bolt')).toMatchObject({ status: 200 });
      const four = [...prepared, 'Guiding Bolt'].sort();
      const named = async () => {
        const { known, prepared: ready } = await sheet(id);
        return { known, ready: ready.map((name) => slug(name.trim())).sort() };
      };
      expect(await named()).toEqual({ known: four, ready: four.map(slug) });
      expect(await rowsOf(id)).toEqual(four.map((name) => ({ name, prepared: true })));
      expect((await prepare(id, 'Healing Word')).json.error).toContain('can prepare 4 spells');
      for (const name of four) expect((await prepare(id, name, false)).status).toBe(200);
      // Nothing is left that a reader could take as prepared.
      expect([await named(), await rowsOf(id)]).toEqual([{ known: [], ready: [] }, []]);
    },
  );

  it.each(STORES)('spells in %s: an older Life Cleric keeps his domain spells', async (store) => {
    const domain = ['Bless', 'Cure Wounds'];
    for (const listed of [[], domain]) {
      const id = await heroIn(
        store,
        { class: 'Cleric' },
        { known: [...domain, 'Bane', 'Command'], prepared: ['Bane', 'Command', ...listed] },
      );
      // He got his domain before the game marked its spells.
      await db
        .update(characters)
        .set({ classFeatures: { 'divine-domain': { choice: 'Life Domain' } } })
        .where(eq(characters.id, id));
      const chosen = ['Sanctuary', 'Guiding Bolt', 'Healing Word', 'Shield of Faith'];
      const answers = [];
      for (const name of chosen) answers.push((await prepare(id, name)).status);
      // Four places, and the domain takes none of them.
      expect(answers).toEqual([200, 200, 409, 409]);
      expect((await sheet(id)).known).toEqual(expect.arrayContaining(domain));
      const always = await db
        .select({ name: spells.name })
        .from(characterSpells)
        .innerJoin(spells, eq(characterSpells.spellId, spells.id))
        .where(and(eq(characterSpells.characterId, id), eq(characterSpells.isAlwaysPrepared, true)))
        .orderBy(asc(spells.name));
      expect(always.map((row) => row.name)).toEqual(domain);
      expect((await prepare(id, 'Bless', false)).json.error).toContain('always prepared');
      const { encounterId } = await fight(id);
      const legal = await call('GET', `/combat/${encounterId}/legal-actions`);
      expect(JSON.stringify(legal.json)).toContain('Cast Cure Wounds');
    }
  });

  /** What the story lets the hero cast (leveled spells), and what the sheet shows as prepared. */
  const today = async (id: string) => {
    const [hero] = await db.select().from(characters).where(eq(characters.id, id));
    const cast = (await real.castableSpells(hero)).map(slug);
    const { json } = await call('GET', `/characters/${id}`);
    return {
      cast: [...new Set(cast)].sort(),
      sheet: String(json.prepared_spells).split(',').filter(Boolean).map(slug).sort(),
    };
  };
  const FOUR = ['Bane', 'Bless', 'Command', 'Sanctuary'];
  const SIX = [...FOUR, 'Guiding Bolt', 'Healing Word'];

  it.each([
    // Level 3 with Wisdom 16: six places. `column` is what the text column says is prepared.
    { store: 'names', known: FOUR, column: [], left: 2 },
    { store: 'rows', known: FOUR, column: [], left: 2 },
    { store: 'both', known: FOUR, column: [], left: 2 },
    { store: 'part', known: FOUR, column: [], left: 3 },
    { store: 'both', known: FOUR, column: ['Bane'], left: 2 },
    { store: 'names', known: SIX, column: [], left: 0 },
    { store: 'names', known: [...SIX, 'Cure Wounds', 'Detect Magic'], column: [], left: -2 },
    { store: 'rows', known: [...SIX, 'Cure Wounds', 'Detect Magic'], column: [], left: -2 },
    { store: 'both', known: [...SIX, 'Cure Wounds', 'Detect Magic'], column: ['Bane'], left: -2 },
  ] as const)(
    'spells in $store, $column listed, $left places left: what he can cast today stays prepared',
    async ({ store, known, column, left }) => {
      const id = await heroIn(
        store,
        { class: 'Cleric', level: 3 },
        { known: [...known], prepared: [...column] },
      );
      // The default of a row: prepared.
      await db
        .update(characterSpells)
        .set({ isPrepared: true })
        .where(eq(characterSpells.characterId, id));
      // In part: Bane is a name only, and his rows say what is prepared. The story refuses Bane.
      const ready = known
        .slice(store === 'part' ? 1 : 0)
        .map(slug)
        .sort();
      expect(await today(id)).toEqual({ cast: ready, sheet: ready });
      // Opening the sheet changed nothing.
      expect(await today(id)).toEqual({ cast: ready, sheet: ready });

      const answer = await prepare(id, 'Inflict Wounds');
      if (left > 0) {
        expect(answer.status).toBe(200);
        const more = [...ready, 'inflict-wounds'].sort();
        expect(await today(id)).toEqual({ cast: more, sheet: more });
        expect(
          (await rowsOf(id)).filter((row) => row.prepared).map((row) => slug(row.name)),
        ).toEqual(more);
      } else {
        expect(answer.status).toBe(409);
        expect(answer.json.error).toBe(
          `Your hero can prepare 6 spells. Take ${left ? 3 : 'one'} off the list first.`,
        );
        expect(await today(id)).toEqual({ cast: ready, sheet: ready });
        // Only the player takes a spell off, one at a time.
        for (const name of known.slice(0, 1 - left)) {
          expect((await prepare(id, name, false)).status).toBe(200);
        }
        const less = known.slice(1 - left).map(slug);
        expect(await today(id)).toEqual({ cast: less.sort(), sheet: less.sort() });
        expect((await prepare(id, 'Inflict Wounds')).status).toBe(200);
      }
      // The fight has them too. (The bar offers only the spells that the engine can resolve.)
      const { encounterId } = await fight(id);
      const { json } = await call('GET', `/combat/${encounterId}/legal-actions`);
      const bar: string[] = JSON.stringify(json).match(/(?<=Cast )[A-Z][A-Za-z ]+/g) ?? [];
      const { cast: now } = await today(id);
      const onBar = ['Cure Wounds', 'Detect Magic', 'Guiding Bolt', 'Healing Word'];
      expect(bar.sort()).toEqual([
        // #2271: Bane is cast in a fight now, and Command has a row for each of its three words.
        ...(now.includes('bane') ? ['Bane'] : []),
        ...(now.includes('command') ? ['Command ', 'Command ', 'Command '] : []),
        ...onBar.filter((name) => known.some((had) => had === name)),
        'Inflict Wounds',
      ]);
    },
  );

  it.each(STORES)(
    'spells in %s, nothing listed: a spell the hero has can come off',
    async (store) => {
      const id = await heroIn(store, { class: 'Cleric' }, { known: FOUR });
      const answer = await prepare(id, 'Bane', false);
      expect(answer).toMatchObject({ status: 200, json: { prepared: false } });
      const three = ['bless', 'command', 'sanctuary'];
      expect(await today(id)).toEqual({ cast: three, sheet: three });
    },
  );

  it('a new cantrip, an oath or a domain does not end what an older hero can cast', async () => {
    const id = await newHero({ class: 'Cleric', known_spells: 'bane, command, moon song' });
    // The first cantrip with a row of its own.
    const [light] = await db.select().from(spells).where(eq(spells.name, 'Light'));
    const [cleric] = await db.select().from(classes).where(eq(classes.name, 'Cleric'));
    await db
      .insert(characterSpells)
      .values({ characterId: id, spellId: light.id, sourceClassId: cleric.id, isPrepared: true });
    const spellsNow = async () => (await today(id)).cast.filter((name) => name !== 'light');
    expect(await spellsNow()).toEqual(['bane', 'command', 'moon-song']);
    expect((await prepare(id, 'Bless')).status).toBe(200);
    // A homebrew name cannot be prepared, so it stays as it was.
    expect(await spellsNow()).toEqual(['bane', 'bless', 'command', 'moon-song']);
    expect((await today(id)).sheet).toEqual(['bane', 'bless', 'command']);
  });

  it.each(STORES)('spells in %s: a wizard keeps each spell that counted', async (store) => {
    const wizard = await heroIn(store, { class: 'Wizard' }, { known: ['Sleep', 'Shield'] });
    await db
      .update(characterSpells)
      .set({ isPrepared: true })
      .where(eq(characterSpells.characterId, wizard));
    expect(await prepare(wizard, 'Sleep')).toMatchObject({ status: 200 });
    expect((await sheet(wizard)).prepared.map(slug)).toContain('sleep');
    expect((await today(wizard)).cast).toEqual(['shield', 'sleep']);
  });

  it('a hero of two classes keeps the spells of the other class', async () => {
    const id = await newHero({
      class: 'Cleric',
      level: 5,
      class_levels: [
        { className: 'Cleric', level: 3 },
        { className: 'Wizard', level: 2 },
      ],
      known_spells: 'bane, sleep, shield',
      prepared_spells: 'bane',
    });
    expect((await prepare(id, 'Command')).status).toBe(200);
    expect((await prepare(id, 'Bane', false)).status).toBe(200);
    expect(await sheet(id)).toEqual({
      known: ['Command', 'Shield', 'Sleep'],
      prepared: ['Command'],
    });
  });

  it('an older High Elf without the pick of his race is not offered a class cantrip', async () => {
    for (const [className, cantrips] of [
      ['Wizard', 'fire-bolt, light, mending'],
      ['Cleric', 'guidance, light, mending'],
    ]) {
      const id = await newHero({ class: className, race: 'Elf', subrace: 'High Elf', cantrips });
      const { json } = await call('GET', `/characters/${id}/level-choices`);
      expect((json.owed as Json[]).map((entry) => entry.kind)).not.toContain('cantrips');
    }
  });

  it('in a fight the prepared spells do not change', async () => {
    const cleric = await newHero({ class: 'Cleric' }, { spells: ['Bane'], prepared: ['Bane'] });
    const wizard = await newHero({ class: 'Wizard' }, { spells: ['Sleep'], prepared: [] });
    for (const [id, spell, on] of [
      [cleric, 'Command', true],
      [cleric, 'Bane', false],
      [wizard, 'Sleep', true],
    ] as const) {
      const { encounterId } = await fight(id);
      const before = [await sheet(id), await rowsOf(id)];
      const answer = await prepare(id, spell, on);
      expect(answer.status).toBe(422);
      expect(answer.json.error).toBe('Change your prepared spells after the fight ends.');
      expect([await sheet(id), await rowsOf(id)]).toEqual(before);
      await db
        .update(combatEncounters)
        .set({ status: 'completed' })
        .where(eq(combatEncounters.id, encounterId));
      expect((await prepare(id, spell, on)).status).toBe(200);
    }
  });

  it.each(STORES)('spells in %s: a hero who has them is not offered them again', async (store) => {
    const owedKinds = async (id: string): Promise<string[]> =>
      ((await call('GET', `/characters/${id}/level-choices`)).json.owed as Json[]).map(
        (entry) => entry.kind,
      );
    const known = ['Sleep', 'Shield', 'Identify', 'Grease', 'Mage Armor', 'Burning Hands'];
    const wizard = await heroIn(
      store,
      { class: 'Wizard' },
      { cantrips: ['Fire Bolt', 'Light', 'Mending'], known, prepared: ['Sleep'] },
    );
    const sorcerer = await heroIn(
      store,
      { class: 'Sorcerer' },
      { cantrips: ['Fire Bolt', 'Light', 'Mending', 'Message'], known: ['Sleep', 'Shield'] },
    );
    for (const id of [wizard, sorcerer]) {
      expect(await owedKinds(id)).not.toContain('cantrips');
      expect(await owedKinds(id)).not.toContain('spells');
    }
  });

  it('names only among the prepared spells count as held', async () => {
    const id = await newHero({ class: 'Wizard', prepared_spells: 'sleep, shield' });
    const { json } = await call('GET', `/characters/${id}/level-choices`);
    expect(json.owed).toContainEqual({ kind: 'spells', level: 1, count: 4 });
    expect((json.spells as Json[]).map((spell) => spell.name)).not.toContain('Sleep');
  });

  /** A fight with one goblin, on the hero's turn. The hero is hurt. */
  const fight = async (characterId: string) => {
    await db
      .update(characterStats)
      .set({ maxHitPoints: 30, currentHitPoints: 10 })
      .where(eq(characterStats.characterId, characterId));
    const [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    const [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const seat = { encounterId, armorClass: 12, maxHp: 30, speed: 30 };
    const seats = await db
      .insert(combatParticipants)
      .values([
        {
          ...seat,
          characterId,
          name: 'Hero',
          participantType: 'player',
          turnOrder: 0,
          initiative: 20,
        },
        {
          ...seat,
          name: 'Goblin',
          participantType: 'monster',
          turnOrder: 1,
          initiative: 1,
        },
      ])
      .returning({ id: combatParticipants.id, type: combatParticipants.participantType });
    await db.insert(combatParticipantStatus).values(
      seats.map((row) => ({
        participantId: row.id,
        currentHp: row.type === 'player' ? 10 : 30,
        maxHp: 30,
        isConscious: true,
      })),
    );
    return { encounterId, heroSeat: seats.find((row) => row.type === 'player')!.id };
  };
  const slotsUsed = async (id: string): Promise<number> =>
    (
      await db
        .select({ used: characterSpellSlots.usedSlots })
        .from(characterSpellSlots)
        .where(eq(characterSpellSlots.characterId, id))
    ).reduce((total, row) => total + (row.used ?? 0), 0);

  it('a spell prepared from the list is on the action bar and takes a slot; one taken off is not', async () => {
    const id = await newHero({ class: 'Druid' }, { spells: ['Entangle'], prepared: ['Entangle'] });
    await prepare(id, 'Cure Wounds');
    await prepare(id, 'Healing Word');
    await prepare(id, 'Healing Word', false);
    const { encounterId, heroSeat } = await fight(id);

    const legal = await call('GET', `/combat/${encounterId}/legal-actions`);
    const labels = (legal.json.actions as Json[]).map((action) => action.label);
    expect(labels).toContain('Cast Cure Wounds');
    expect(labels).not.toContain('Cast Healing Word');

    const cast = (intent: ReturnType<typeof healingChipIntent>) =>
      call('POST', `/combat/${encounterId}/intent`, {
        source: 'dm',
        intent,
        dmStartedAt: 1730000000000,
        origin: 'action_bar',
      });
    const off = { id: 'healing-word', name: 'Healing Word' };
    const refused = await cast(healingChipIntent(heroSeat, [heroSeat], off));
    expect(JSON.stringify(refused.json)).toContain('Healing Word is not on');
    expect(await slotsUsed(id)).toBe(0);
    const healed = await cast(healingChipIntent(heroSeat, [heroSeat]));
    expect(healed.status, JSON.stringify(healed.json)).toBe(200);
    expect(await slotsUsed(id)).toBe(1);
  });

  it('a typed cast in the story takes a slot, and a spell that is not prepared is refused', async () => {
    const id = await newHero({ class: 'Cleric' });
    await prepare(id, 'Sanctuary');
    const [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId: id, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    const turn = async (words: string): Promise<string> => {
      await db.insert(dialogueHistory).values({ sessionId, speakerType: 'player', message: words });
      const { json } = await call('POST', '/llm/generate', {
        prompt: `<player_input>\n${words}\n</player_input>`,
        player_input: words,
        sessionId,
        dmReply: { messageId: crypto.randomUUID(), inCombat: false },
        combatEntry: { sessionId, player: { name: 'Cleric hero', initiativeModifier: 0 } },
        provider: 'openrouter',
        requestType: 'user',
      });
      return json.text;
    };
    expect(await turn('I cast Sanctuary on the miller.')).toContain('The air hums.');
    expect(await slotsUsed(id)).toBe(1);
    expect(await turn('I cast Guiding Bolt at the door.')).not.toContain('The air hums.');
    expect(await slotsUsed(id)).toBe(1);
  });

  it.each([
    ['High Elf', 'Elf', 'Acid Splash'],
    ['Forest Gnome', 'Gnome', 'Minor Illusion'],
    ['Drow (Dark Elf)', 'Elf', 'Dancing Lights'],
    [undefined, 'Tiefling', 'Thaumaturgy'],
  ])('the cantrip of a %s %s is stored one time, for every class', async (subrace, race, own) => {
    const picks: Record<string, string[]> = {
      Bard: ['Vicious Mockery', 'Mending'],
      Cleric: ['Sacred Flame', 'Guidance', 'Mending'],
      Druid: ['Guidance', 'Mending'],
      Fighter: [],
      Rogue: [],
      Sorcerer: ['Fire Bolt', 'Mending', 'Shocking Grasp', 'Ray of Frost'],
      Warlock: ['Chill Touch', 'Eldritch Blast'],
      Wizard: ['Fire Bolt', 'Mending', 'Shocking Grasp'],
    };
    for (const [className, cantrips] of Object.entries(picks)) {
      const all = [...cantrips, own];
      const id = await newHero(
        { class: className, race, subrace, cantrips: all.map(slug).join(',') },
        { spells: [...all, own] },
      );
      expect((await rowsOf(id)).map((row) => row.name)).toEqual([...all].sort());
      const { json } = await call('GET', `/characters/${id}/level-choices`);
      expect((json.owed as Json[]).filter((entry) => entry.kind === 'cantrips')).toEqual([]);
    }
  });

  it('a race gives its own cantrip only: a second wizard cantrip is still refused', async () => {
    const id = await newHero({ class: 'Cleric', race: 'Elf', subrace: 'High Elf' });
    const answer = await call('POST', `/characters/${id}/spells`, {
      spells: ['acid-splash', 'fire-bolt', 'guidance'],
      className: 'Cleric',
    });
    expect(answer.status).toBe(400);
    expect(answer.json.error).toMatch(/^Invalid spells for Cleric: (Acid Splash|Fire Bolt)$/);
  });

  it.each([
    { class: 'Bard', cantrips: 2, spells: 4 },
    { class: 'Sorcerer', cantrips: 4, spells: 2 },
    { class: 'Warlock', cantrips: 2, spells: 2 },
    { class: 'Wizard', cantrips: 3, spells: 6 },
    { class: 'Cleric', cantrips: 3, spells: 0 },
    { class: 'Druid', cantrips: 2, spells: 0 },
    { class: 'Paladin', cantrips: 0, spells: 0 },
    { class: 'Ranger', cantrips: 0, spells: 0 },
    { class: 'Fighter', cantrips: 0, spells: 0 },
  ])('a $class saved with no spells is offered the first ones', async (row) => {
    const id = await newHero({ class: row.class });
    const owedSpells = async (): Promise<Json[]> =>
      (
        (await call('GET', `/characters/${id}/level-choices`)).json.owed as Array<{ kind: string }>
      ).filter((entry) => entry.kind === 'cantrips' || entry.kind === 'spells');
    const expected = (['cantrips', 'spells'] as const)
      .filter((kind) => row[kind] > 0)
      .map((kind) => ({ kind, level: 1, count: row[kind] }));
    expect(await owedSpells()).toEqual(expected);
    for (const { kind, count } of expected) {
      const { json } = await call('GET', `/characters/${id}/level-choices`);
      const spellIds = (json[kind] as Json[]).slice(0, count).map((spell) => spell.id);
      const took = await call('POST', `/characters/${id}/level-choices`, {
        kind,
        level: 1,
        spellIds,
      });
      expect(took.status).toBe(200);
    }
    expect(await owedSpells()).toEqual([]);
    expect(await rowsOf(id)).toHaveLength(row.cantrips + row.spells);
  });
});
