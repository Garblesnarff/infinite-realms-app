/**
 * #2327: in a fight a cleric, druid, paladin or wizard casts only what is prepared (2014 SRD 5.1).
 * One hero for each way that heroes are stored, through the real routes and a real database. The
 * danger is the other direction: a hero with nothing marked as prepared must keep all his spells.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL — see services/__tests__/fixtures/real-db.ts.
 */
import { afterAll, expect, mock, test } from 'bun:test';
import { and, eq, inArray } from 'drizzle-orm';

import {
  campaigns,
  characters,
  characterSpells,
  characterSpellSlots,
  characterStats,
  characterSubclasses,
  classes,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  gameSessions,
  spells,
  tacticalMaps,
} from '../../../../../db/schema/index';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

import type { TacticalMap } from '../../../tactical/types.js';

process.env.PORT ??= '8894';
process.env.CORS_ORIGIN ??= 'http://localhost:8891';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';
process.env.NODE_ENV ??= 'test';

const USER_PREFIX = 'prepared-fight-user-';
const userId = `${USER_PREFIX}${process.pid}`;

// Only authentication is replaced: a bearer of `Bearer <userId>` is that user.
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => {
    const token = request.headers.get('authorization')?.replace(/^Bearer /, '');
    return token?.startsWith(USER_PREFIX)
      ? { user: { userId: token, email: 'player@example.test', plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' };
  },
}));

const { createRequestPipelineApp } = await importWithRealDb(
  () => import('../../../http-pipeline.js'),
);
const { tacticalMapRoutes } = await importWithRealDb(() => import('../tactical-maps.js'));
const { combatRoutes } = await importWithRealDb(() => import('../combat/index.js'));
const { heldFightSpells } = await importWithRealDb(
  () => import('../../../services/dm/held-fight-spells.js'),
);
const { refuseFeaturesCharacterLacks } = await importWithRealDb(
  () => import('../../../services/dm/dm-feature-gate.js'),
);

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

interface Hero {
  class: string;
  level: number;
  cantrips?: string;
  knownSpells?: string;
  preparedSpells?: string;
  classLevels?: Array<{ className: string; level: number }>;
  subclass?: string;
  /** Names of spells with a row in `character_spells`, and what the row says. */
  rows?: Record<string, 'prepared' | 'not prepared' | 'always'>;
}

const WHY = 'After the fight, prepare it on your sheet, under Spells.';

describeWithDb('prepared spells in a fight (#2327)', () => {
  const app = hasRealDb
    ? createRequestPipelineApp().use(tacticalMapRoutes).use(combatRoutes)
    : (null as never);
  const seeded: Array<{ campaignId: string; characterId: string; sessionId: string }> = [];

  const call = async (path: string, body?: unknown) => {
    const response = await app.handle(
      new Request(`http://localhost${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { authorization: `Bearer ${userId}`, 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
    return { status: response.status, json: (await response.json()) as Json };
  };

  const seedFight = async ({ rows: spellRows = {}, subclass, ...hero }: Hero) => {
    const db = realDb();
    const wolves: Array<{ ac?: number; hp?: number; type?: string; x?: number }> = [{}];
    const [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('2327-prepared') })
      .returning({ id: campaigns.id });
    const [{ id: characterId }] = await db
      .insert(characters)
      .values({ userId, campaignId, name: 'Adda', ...hero })
      .returning({ id: characters.id });
    const names = Object.keys(spellRows);
    if (names.length) {
      const found = await db
        .select({ id: spells.id, name: spells.name })
        .from(spells)
        .where(inArray(spells.name, names));
      expect(found.length).toBe(names.length);
      const [{ id: sourceClassId }] = await db
        .select({ id: classes.id })
        .from(classes)
        .where(eq(classes.name, hero.class));
      await db.insert(characterSpells).values(
        found.map(({ id, name }) => ({
          characterId,
          spellId: id,
          sourceClassId,
          isPrepared: spellRows[name] !== 'not prepared',
          isAlwaysPrepared: spellRows[name] === 'always',
        })),
      );
    }
    if (subclass) {
      await db
        .insert(characterSubclasses)
        .values({ characterId, className: hero.class, subclassName: subclass, chosenAtLevel: 1 });
    }
    await db.insert(characterStats).values({
      characterId,
      intelligence: 16,
      wisdom: 16,
      charisma: 16,
      currentHitPoints: 30,
      maxHitPoints: 30,
      armorClass: 12,
      speed: 30,
    });
    await db.insert(characterSpellSlots).values(
      [1, 2, 3, 4, 5].map((spellLevel) => ({
        characterId,
        spellLevel,
        totalSlots: 3,
        usedSlots: 0,
      })),
    );
    const [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    seeded.push({ campaignId, characterId, sessionId });
    const [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const rows = await db
      .insert(combatParticipants)
      .values([
        {
          encounterId,
          characterId,
          name: 'Adda',
          participantType: 'player' as const,
          turnOrder: 0,
          initiative: 20,
          armorClass: 12,
          maxHp: 30,
          speed: 30,
        },
        ...wolves.map(({ ac = 2, hp = 200, type }, index) => ({
          encounterId,
          name: `Wolf ${index + 1}`,
          participantType: 'monster' as const,
          turnOrder: index + 1,
          initiative: 10 - index,
          armorClass: ac,
          creatureType: type ?? 'beast',
          maxHp: hp,
          speed: 30,
        })),
      ])
      .returning({
        id: combatParticipants.id,
        turnOrder: combatParticipants.turnOrder,
        maxHp: combatParticipants.maxHp,
      });
    rows.sort((left, right) => left.turnOrder - right.turnOrder);
    await db.insert(combatParticipantStatus).values(
      rows.map((row) => ({
        participantId: row.id,
        currentHp: row.maxHp,
        maxHp: row.maxHp,
        isConscious: true,
      })),
    );
    const [heroId, ...wolfIds] = rows.map((row) => row.id);
    const mapId = crypto.randomUUID();
    const state: TacticalMap = {
      id: mapId,
      sessionId,
      width: 40,
      height: 10,
      round: 1,
      sceneDescription: 'A field',
      cells: Array.from({ length: 10 }, () =>
        Array.from({ length: 40 }, () => ({
          terrain: 'floor' as const,
          blocksMovement: false,
          blocksSight: false,
          cover: 0 as const,
          elevation: 0,
        })),
      ),
      entities: rows.map((row, index) => ({
        id: row.id,
        slug: index === 0 ? 'adda' : `wolf-${index}`,
        x: index === 0 ? 3 : (wolves[index - 1].x ?? 5),
        y: index === 0 ? 3 : 2 + ((index - 1) % 3),
        size: 'medium' as const,
        type: index === 0 ? ('pc' as const) : ('monster' as const),
        speedFeet: 30,
        movementRemaining: 30,
      })),
      pendingDmCorrection: '',
      pendingDmFacts: [],
      pendingDmFactActions: [],
      dmSilentTurns: 0,
    };
    await db.insert(tacticalMaps).values({ id: mapId, sessionId, state, active: true });
    return { characterId, sessionId, encounterId, heroId, wolfIds };
  };

  type Fight = Awaited<ReturnType<typeof seedFight>>;

  /** The Cast menu, as the action bar gets it: what is live, and what is greyed with which words. */
  const castMenu = async (fight: Fight) => {
    const answer = await call(`/v1/combat/${fight.encounterId}/legal-actions`);
    expect(answer.status, JSON.stringify(answer.json)).toBe(200);
    const casts = (answer.json.actions as Json[]).filter((action) => action.type === 'spell');
    return {
      live: casts.filter((action) => !action.narrated).map((action) => action.spellId as string),
      greyed: Object.fromEntries(
        casts.filter((action) => action.narrated).map((action) => [action.label, action.refusal]),
      ) as Record<string, string | undefined>,
    };
  };

  const cast = async (fight: Fight, spellId: string, spellName: string, phase?: 'propose') =>
    call(`/v1/combat/${fight.encounterId}/intent`, {
      source: 'dm',
      ...(phase ? { phase } : {}),
      intent: {
        type: 'spell',
        actorId: fight.heroId,
        targetIds: fight.wolfIds,
        spellId,
        spellName,
        slotLevel: 1,
      },
      origin: 'action_bar',
    });

  const castArea = async (fight: Fight, spellId: string) =>
    call(`/v1/sessions/${fight.sessionId}/tactical-map/aoe-cast`, {
      phase: 'propose',
      actorId: fight.heroId,
      spellId,
      origin: { x: 5, y: 2 },
      direction: null,
      slotLevel: 1,
    });

  const isUntouched = async (fight: Fight): Promise<boolean> => {
    const [slot] = await realDb()
      .select({ used: characterSpellSlots.usedSlots })
      .from(characterSpellSlots)
      .where(
        and(
          eq(characterSpellSlots.characterId, fight.characterId),
          eq(characterSpellSlots.spellLevel, 1),
        ),
      );
    const [hero] = await realDb()
      .select({ actionUsed: combatParticipants.actionUsed })
      .from(combatParticipants)
      .where(eq(combatParticipants.id, fight.heroId));
    return slot.used === 0 && !hero.actionUsed;
  };

  const uuidOf = async (name: string): Promise<string> => {
    const [row] = await realDb()
      .select({ id: spells.id })
      .from(spells)
      .where(eq(spells.name, name));
    return row.id;
  };

  afterAll(async () => {
    if (!hasRealDb) return;
    const db = realDb();
    for (const row of seeded) {
      await db.delete(tacticalMaps).where(eq(tacticalMaps.sessionId, row.sessionId));
      await db.delete(gameSessions).where(eq(gameSessions.id, row.sessionId));
      await db.delete(characters).where(eq(characters.id, row.characterId));
      await db.delete(campaigns).where(eq(campaigns.id, row.campaignId));
    }
    await closeRealDb();
  });

  const WIZARD: Hero = {
    class: 'Wizard',
    level: 1,
    cantrips: 'fire-bolt',
    knownSpells: 'magic-missile, burning-hands, Detect Magic, sleep',
    preparedSpells: 'magic-missile',
  };

  test('the Cast menu offers what is prepared, and says why the rest is grey', async () => {
    const fight = await seedFight(WIZARD);
    // Detect Magic is a ritual: outside a fight the book is enough, in a fight it is not.
    expect(await castMenu(fight)).toEqual({
      live: ['fire-bolt', 'magic-missile'],
      greyed: { 'Burning Hands': WHY, 'Detect Magic': WHY, Sleep: WHY },
    });
  });

  test('the engine refuses a spell that is not prepared, with the reason, and nothing is spent', async () => {
    const fight = await seedFight({
      ...WIZARD,
      knownSpells: 'magic-missile, burning-hands, detect-magic',
      preparedSpells: 'burning-hands',
    });
    const why = 'Magic Missile is not prepared today. Prepare it after a long rest';
    for (const phase of ['propose', undefined] as const) {
      const answer = await cast(fight, 'magic-missile', 'Magic Missile', phase);
      expect(answer.status).toBe(422);
      expect(answer.json.error).toBe(`Spell refused: ${why}`);
      expect(answer.json.details.reason).toBe('spell_not_prepared');
    }
    expect(await isUntouched(fight)).toBe(true);
    expect((await castArea(fight, 'burning-hands')).status).toBe(200);

    // A typed cast of it still reaches the engine, which gives the reason.
    expect(await heldFightSpells(fight.sessionId, userId)).toContain('magic-missile');

    const other = await seedFight(WIZARD);
    const area = await castArea(other, 'burning-hands');
    expect(area.status).toBe(422);
    expect(JSON.stringify(area.json)).toContain('Burning Hands is not prepared today');
    expect(await isUntouched(other)).toBe(true);
    expect((await cast(other, 'magic-missile', 'Magic Missile')).status).toBe(200);
  });

  test('a spell that the hero does not have is still "not on the sheet"', async () => {
    const answer = await cast(await seedFight(WIZARD), 'guiding-bolt', 'Guiding Bolt');
    expect(answer.status).toBe(422);
    expect(answer.json.error).toContain("is not on Adda's sheet");
  });

  const OLD_CLERIC: Hero = {
    class: 'Cleric',
    level: 1,
    cantrips: 'sacred-flame',
    knownSpells: 'Bless, Cure Wounds, Guiding Bolt',
    preparedSpells: 'Guiding Bolt',
    subclass: 'Life Domain',
  };

  const everything = ['burning-hands', 'detect-magic', 'fire-bolt', 'magic-missile'];
  const book = 'magic-missile, burning-hands, Detect Magic';
  const heroes: Array<[string, Hero, string[]]> = [
    [
      'a wizard with nothing marked',
      { ...WIZARD, knownSpells: book, preparedSpells: '' },
      everything,
    ],
    [
      'a wizard whose rows all say "not prepared" (the step was skipped)',
      {
        ...WIZARD,
        knownSpells: book,
        preparedSpells: '',
        rows: {
          'Magic Missile': 'not prepared',
          'Burning Hands': 'not prepared',
          'Detect Magic': 'not prepared',
        },
      },
      everything,
    ],
    [
      'a list that holds only a cantrip and a name that no catalog has',
      { ...WIZARD, knownSpells: book, preparedSpells: 'fire-bolt, Moon Whisper' },
      everything,
    ],
    [
      'rows only, from before the feature (every row is prepared by default)',
      {
        ...WIZARD,
        knownSpells: undefined,
        preparedSpells: undefined,
        rows: { 'Magic Missile': 'prepared', 'Burning Hands': 'prepared' },
      },
      ['burning-hands', 'fire-bolt', 'magic-missile'],
    ],
    [
      'an old cleric whose domain spells are only names',
      OLD_CLERIC,
      ['cure-wounds', 'guiding-bolt', 'sacred-flame'],
    ],
    [
      'a paladin with a row for his oath spell and nothing prepared',
      {
        class: 'Paladin',
        level: 3,
        knownSpells: 'Cure Wounds, Protection from Evil and Good',
        rows: { 'Protection from Evil and Good': 'always' },
      },
      ['cure-wounds'],
    ],
    [
      'a sorcerer casts what he knows',
      {
        class: 'Sorcerer',
        level: 1,
        cantrips: 'fire-bolt',
        knownSpells: 'magic-missile, burning-hands',
        preparedSpells: 'magic-missile',
      },
      ['burning-hands', 'fire-bolt', 'magic-missile'],
    ],
    [
      'a wizard who is a sorcerer too',
      {
        ...WIZARD,
        level: 2,
        knownSpells: book,
        classLevels: [
          { className: 'Wizard', level: 1 },
          { className: 'Sorcerer', level: 1 },
        ],
      },
      everything,
    ],
  ];

  test.each(heroes)('keeps his spells: %s', async (_name, hero, live) => {
    const fight = await seedFight(hero);
    // A healing spell is offered only while somebody is hurt.
    await realDb()
      .update(combatParticipantStatus)
      .set({ currentHp: 10 })
      .where(eq(combatParticipantStatus.participantId, fight.heroId));
    const menu = await castMenu(fight);
    expect(menu.live.filter((id) => id !== 'bless').sort()).toEqual(live);
    expect(Object.values(menu.greyed)).not.toContain(WHY);
  });

  /** The DM's reply to typed words, after the gate read them. */
  const typed = async (fight: Fight, playerInput: string, inCombat = true): Promise<string> => {
    const reply = await refuseFeaturesCharacterLacks({
      result: { text: JSON.stringify({ text: 'The air hums.' }) } as never,
      userId,
      sessionId: fight.sessionId,
      playerInput,
      inCombat,
    });
    return (JSON.parse(reply.text) as { text: string }).text;
  };

  test('typed words get the same list and the same reason', async () => {
    const wizard = await seedFight(WIZARD);
    const why = 'now: it is not prepared today. Prepare it after a long rest.';
    expect(await typed(wizard, 'I cast Magic Missile at the wolf.')).toBe('The air hums.');
    expect(await typed(wizard, 'I cast Sleep at the wolf.')).toBe(`Adda cannot cast Sleep ${why}`);
    // The book is enough for a ritual, but a ritual takes 10 minutes: not in a fight.
    expect(await typed(wizard, 'I cast Detect Magic.')).toBe(
      `Adda cannot cast Detect Magic ${why}`,
    );
    expect(await typed(wizard, 'I cast Detect Magic.', false)).toBe('The air hums.');
    expect(await typed(wizard, 'I cast Fireball at the wolf.')).toContain("isn't on their");

    const cleric = await seedFight(OLD_CLERIC);
    expect(await typed(cleric, 'I cast Cure Wounds on myself.')).toBe('The air hums.');
  });

  test('a name, a slug and a uuid are one spell', async () => {
    const [missile, hands] = [await uuidOf('Magic Missile'), await uuidOf('Burning Hands')];
    const fight = await seedFight({
      ...WIZARD,
      knownSpells: `magic-missile, ${hands}`,
      preparedSpells: missile,
    });
    expect(await castMenu(fight)).toEqual({
      live: ['fire-bolt', 'magic-missile'],
      greyed: { 'Burning Hands': WHY },
    });
  });
});
