/**
 * #2396: the Cast menu offered Burning Hands for a foe 30 feet away, and the press was refused. A spell
 * that reaches no foe from where the hero stands is greyed, with the reason. The real routes, a real
 * database and a drawn board.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL — see services/__tests__/fixtures/real-db.ts.
 */
import { afterAll, describe, expect, mock, test } from 'bun:test';
import { and, eq } from 'drizzle-orm';

import {
  campaigns,
  characterFeatures,
  characters,
  characterSpellSlots,
  characterStats,
  classFeaturesLibrary,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  gameSessions,
  tacticalMaps,
} from '../../../../../db/schema/index';
import { metamagicEnvelopeJson } from '../../../../../shared/test-fixtures/metamagic-envelope';
import { getSpellById } from '../../../data/spellData.js';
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

const userId = `cast-reach-user-${process.pid}`;

// Only authentication is replaced.
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId, email: 'player@example.test', plan: 'free' },
    error: null,
  }),
}));

const { createRequestPipelineApp } = await importWithRealDb(
  () => import('../../../http-pipeline.js'),
);
const { combatRoutes } = await importWithRealDb(() => import('../combat/index.js'));
const { tacticalMapRoutes } = await importWithRealDb(() => import('../tactical-maps.js'));

type Row = Record<string, unknown> & { targetIds?: string[] };

/** A touch, a short range, a long range, a cone and a cube from the hero, and bursts at a distance. */
const SPELLS = [
  'shocking-grasp',
  'poison-spray',
  'acid-splash',
  'chill-touch',
  'burning-hands',
  'thunderwave',
  'shatter',
  'fireball',
];
const CANTRIPS = new Set(['shocking-grasp', 'poison-spray', 'acid-splash', 'chill-touch']);

describeWithDb('a spell that reaches no foe is greyed in the Cast menu (#2396)', () => {
  const app = hasRealDb
    ? createRequestPipelineApp().use(combatRoutes).use(tacticalMapRoutes)
    : (null as never);
  const seeded: string[] = [];

  const call = async (path: string, body?: unknown) => {
    const response = await app.handle(
      new Request(`http://localhost${path}`, {
        ...(body
          ? {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body),
            }
          : {}),
      }),
    );
    return { status: response.status, json: (await response.json()) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };

  /** `@` is the hero, on turn. A capital letter is a foe with that name, `#` a wall. No rows: no board. */
  const seedFight = async (rows: string[], hero: Partial<typeof characters.$inferInsert> = {}) => {
    const db = realDb();
    const [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('2396-cast-reach') })
      .returning({ id: campaigns.id });
    seeded.push(campaignId);
    const [{ id: characterId }] = await db
      .insert(characters)
      .values({
        userId,
        campaignId,
        name: 'Adda',
        class: 'Wizard',
        level: 9,
        cantrips: [...CANTRIPS].join(', '),
        knownSpells: SPELLS.filter((id) => !CANTRIPS.has(id)).join(', '),
        preparedSpells: SPELLS.filter((id) => !CANTRIPS.has(id)).join(', '),
        ...hero,
      })
      .returning({ id: characters.id });
    await db
      .insert(characterStats)
      .values({ characterId, intelligence: 16, currentHitPoints: 90, maxHitPoints: 90 });
    await db
      .insert(characterSpellSlots)
      .values(
        [1, 2, 3].map((spellLevel) => ({ characterId, spellLevel, totalSlots: 3, usedSlots: 0 })),
      );
    const [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    const [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const tokens = (rows.length ? rows : ['@A'])
      .flatMap((row, y) => [...row].map((glyph, x) => ({ glyph, x, y })))
      .filter(({ glyph }) => /[@A-Z]/.test(glyph))
      .sort((left, right) => Number(right.glyph === '@') - Number(left.glyph === '@'));
    const ids: Record<string, string> = {};
    for (const [index, { glyph }] of tokens.entries()) {
      const [{ id }] = await db
        .insert(combatParticipants)
        .values({
          encounterId,
          ...(glyph === '@' ? { characterId } : {}),
          name: glyph === '@' ? 'Adda' : glyph,
          participantType: glyph === '@' ? ('player' as const) : ('monster' as const),
          turnOrder: index,
          initiative: 20 - index,
          armorClass: 12,
          maxHp: 90,
          speed: 30,
        })
        .returning({ id: combatParticipants.id });
      ids[glyph] = id;
      await db
        .insert(combatParticipantStatus)
        .values({ participantId: id, currentHp: 90, maxHp: 90, isConscious: true });
    }
    if (rows.length) {
      const mapId = crypto.randomUUID();
      const state: TacticalMap = {
        id: mapId,
        sessionId,
        width: rows[0]!.length,
        height: rows.length,
        round: 1,
        sceneDescription: 'A field',
        cells: rows.map((row) =>
          [...row].map((glyph) => ({
            terrain: glyph === '#' ? ('wall' as const) : ('floor' as const),
            blocksMovement: glyph === '#',
            blocksSight: glyph === '#',
            cover: glyph === '#' ? (3 as const) : (0 as const),
            elevation: 0,
          })),
        ),
        entities: tokens.map(({ glyph, x, y }) => ({
          id: ids[glyph]!,
          slug: glyph === '@' ? 'adda' : glyph.toLowerCase(),
          name: glyph === '@' ? 'Adda' : glyph,
          x,
          y,
          size: 'medium' as const,
          type: glyph === '@' ? ('pc' as const) : ('monster' as const),
          speedFeet: 30,
          movementRemaining: 30,
        })),
        pendingDmCorrection: '',
        pendingDmFacts: [],
        pendingDmFactActions: [],
        dmSilentTurns: 0,
      };
      await db.insert(tacticalMaps).values({ id: mapId, sessionId, state, active: true });
    }
    const cellOf = (glyph: string) => {
      const { x, y } = tokens.find((token) => token.glyph === glyph)!;
      return { x, y };
    };
    return { characterId, sessionId, encounterId, ids, cellOf };
  };
  type Fight = Awaited<ReturnType<typeof seedFight>>;

  const menuOf = async (fight: Fight): Promise<Record<string, Row>> => {
    const { status, json } = await call(`/v1/combat/${fight.encounterId}/legal-actions`);
    expect(status).toBe(200);
    return Object.fromEntries(
      (json.actions as Row[])
        .filter(({ type }) => type === 'spell')
        .map((action) => [action.spellId as string, action]),
    );
  };

  /** What the press in the menu asks the engine first, with the body that the client sends. */
  const press = (fight: Fight, spellId: string, foe: string) => {
    const spell = getSpellById(spellId)!;
    return spell.areaOfEffect
      ? call(`/v1/sessions/${fight.sessionId}/tactical-map/aoe-cast`, {
          phase: 'propose',
          actorId: fight.ids['@'],
          spellId,
          origin: fight.cellOf(foe),
          direction: null,
          slotLevel: spell.level,
          actionOrigin: 'action_bar',
        })
      : call(`/v1/combat/${fight.encounterId}/intent`, {
          intent: {
            type: 'spell',
            actorId: fight.ids['@'],
            targetIds: [fight.ids[foe]],
            spellId,
            spellName: spell.name,
          },
          source: 'dm',
          phase: 'propose',
        });
  };

  afterAll(async () => {
    if (!hasRealDb) return;
    const db = realDb();
    for (const campaignId of seeded) {
      await db.delete(gameSessions).where(eq(gameSessions.campaignId, campaignId));
      await db.delete(characters).where(eq(characters.campaignId, campaignId));
      await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    }
    await closeRealDb();
  });

  test('Burning Hands for a foe 30 feet away is greyed with the reason', async () => {
    const menu = await menuOf(await seedFight(['@.....A.']));
    expect(menu['burning-hands']).toEqual({
      type: 'spell',
      label: 'Burning Hands',
      spellId: 'burning-hands',
      narrated: true,
      refusal: 'No foe is within 15 feet. Move closer first.',
    });
    expect(menu['shocking-grasp']!.refusal).toBe('No foe is within 5 feet. Move closer first.');
    expect(menu['chill-touch']).toMatchObject({ label: 'Cast Chill Touch' });
  });

  test('a foe behind a wall is not in reach, and the row does not name a distance', async () => {
    const menu = await menuOf(await seedFight(['.#.', '@#A', '.#.']));
    for (const id of ['burning-hands', 'chill-touch', 'shocking-grasp']) {
      expect(menu[id]).toMatchObject({ narrated: true });
    }
    expect(menu['chill-touch']!.refusal).toBe(
      'You have no clear line to a foe from here. Move first.',
    );
    expect(menu['shocking-grasp']!.refusal).toBe('No foe is within 5 feet. Move closer first.');
  });

  test('of two foes only the one in reach is offered', async () => {
    const fight = await seedFight(['@..A....B']);
    const menu = await menuOf(fight);
    expect(menu['burning-hands']!.targetIds).toEqual([fight.ids.A!]);
    expect(menu['chill-touch']!.targetIds).toEqual([fight.ids.A!, fight.ids.B!]);
  });

  test('without a board no spell is greyed for its reach', async () => {
    const menu = await menuOf(await seedFight([]));
    expect(Object.keys(menu).sort()).toEqual([...SPELLS].sort());
    expect(Object.values(menu).some(({ narrated }) => narrated)).toBe(false);
  });

  test('a Sorcerer with Distant Spell keeps the spells that it can carry to the foe', async () => {
    const fight = await seedFight([`@${'.'.repeat(4)}A`], {
      class: 'Sorcerer',
      personalityNotes: metamagicEnvelopeJson(['distant']),
    });
    const db = realDb();
    const [{ id: featureId }] = await db
      .select({ id: classFeaturesLibrary.id })
      .from(classFeaturesLibrary)
      .where(
        and(
          eq(classFeaturesLibrary.className, 'Sorcerer'),
          eq(classFeaturesLibrary.featureName, 'Font of Magic'),
        ),
      );
    await db.insert(characterFeatures).values({
      characterId: fight.characterId,
      featureId,
      usesRemaining: 9,
      isActive: true,
      acquiredAtLevel: 2,
    });
    const menu = await menuOf(fight);
    // 25 feet: Distant Spell makes a touch 30 feet, and does nothing for a cone from the hero.
    expect(menu['shocking-grasp']).toMatchObject({ targetIds: [fight.ids.A!] });
    expect(menu['burning-hands']).toMatchObject({ narrated: true });
  });

  // The menu and the engine must give one answer: a grey spell is one the press would refuse.
  const line = (squares: number): string[] => [`@${'.'.repeat(squares - 1)}A`];
  const BOARDS: Array<[string, string[]]> = [
    ['5 feet', line(1)],
    ['10 feet', line(2)],
    ['15 feet', line(3)],
    ['20 feet', line(4)],
    ['60 feet', line(12)],
    ['65 feet', line(13)],
    ['125 feet', line(25)],
    ['a corner', ['@..', '...', '...', '..A']],
    ['behind a wall', ['..#..', '@.#.A', '..#..']],
    ['past the end of a wall', ['..#..', '@.#..', '....A']],
  ];
  describe.each(BOARDS)('%s', (_name, rows) => {
    test.each(SPELLS)('the menu offers %s when the engine takes it', async (spellId) => {
      const fight = await seedFight(rows);
      const isOffered = !(await menuOf(fight))[spellId]!.narrated;
      const { status, json } = await press(fight, spellId, 'A');
      expect([isOffered, status], JSON.stringify(json).slice(0, 300)).toEqual(
        isOffered ? [true, 200] : [false, 422],
      );
    });
  });
});
