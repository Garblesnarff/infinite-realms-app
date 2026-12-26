/**
 * #2271 (group C) and #2262: area spells on a drawn board, through the real area route against a real
 * database, with real dice. Who is hit comes from the board, never from a list of names.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL — see services/__tests__/fixtures/real-db.ts.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test';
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
  npcs,
  tacticalMaps,
} from '../../../../../db/schema/index';
import { formatCombatEngineParts } from '../../../../../shared/combat-outcome-transcript';
import { metamagicEnvelopeJson } from '../../../../../shared/test-fixtures/metamagic-envelope';
import { fireballChipAoECast } from '../../../../../shared/test-fixtures/spell-chip-casts';
import { getSpellById } from '../../../data/spellData.js';
import { setRngSeed } from '../../../lib/rng.js';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';
import { buildTacticalPrompt } from '../../../tactical/prompt.js';

import type { TacticalMap } from '../../../tactical/types.js';

process.env.PORT ??= '8894';
process.env.CORS_ORIGIN ??= 'http://localhost:8891';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';
process.env.NODE_ENV ??= 'test';
process.env.OPENROUTER_API_KEY ??= 'test-openrouter-key';

const USER_PREFIX = 'area-spells-user-';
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
const { llmRoutes } = await importWithRealDb(() => import('../llm.js'));
const { LLMProviderService } = await importWithRealDb(
  () => import('../../../services/llm-provider-service.js'),
);

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const SPELLS = ['thunderwave', 'shatter', 'fireball', 'lightning-bolt', 'cone-of-cold'];

describeWithDb('area spells through the real route (#2271)', () => {
  const app = hasRealDb
    ? createRequestPipelineApp().use(tacticalMapRoutes).use(combatRoutes).use(llmRoutes)
    : (null as never);
  const seeded: Array<{ campaignId: string; characterId: string; sessionId: string }> = [];

  const call = async (path: string, body: unknown) => {
    const response = await app.handle(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${userId}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    return { status: response.status, json: (await response.json()) as Json };
  };

  /**
   * `@` is the hero (a level 9 Wizard, on turn), `b` is Bram, a friend. A capital letter is a foe with
   * that name. `#` is a wall and `t` a low table (half cover).
   */
  const seedFight = async (rows: string[], hp: Record<string, number> = {}) => {
    const db = realDb();
    const [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('2271-area-spells') })
      .returning({ id: campaigns.id });
    const [{ id: characterId }] = await db
      .insert(characters)
      .values({
        userId,
        campaignId,
        name: 'Adda',
        class: 'Wizard',
        level: 9,
        preparedSpells: [...SPELLS, 'burning-hands', 'web'].join(', '),
      })
      .returning({ id: characters.id });
    await db.insert(characterStats).values({
      characterId,
      intelligence: 16,
      currentHitPoints: 90,
      maxHitPoints: 90,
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
    const tokens = rows
      .flatMap((row, y) => [...row].map((glyph, x) => ({ glyph, x, y })))
      .filter(({ glyph }) => /[@bA-Z]/.test(glyph))
      .sort((left, right) => Number(right.glyph === '@') - Number(left.glyph === '@'));
    const nameOf = (glyph: string) => (glyph === '@' ? 'Adda' : glyph === 'b' ? 'Bram' : glyph);
    const rowsOut = await db
      .insert(combatParticipants)
      .values(
        tokens.map(({ glyph }, index) => ({
          encounterId,
          ...(glyph === '@' ? { characterId } : {}),
          name: nameOf(glyph),
          participantType: /[@b]/.test(glyph) ? ('player' as const) : ('monster' as const),
          turnOrder: index,
          initiative: 20 - index,
          armorClass: 12,
          maxHp: 90,
          speed: 30,
        })),
      )
      .returning({ id: combatParticipants.id, turnOrder: combatParticipants.turnOrder });
    rowsOut.sort((left, right) => left.turnOrder - right.turnOrder);
    const ids = Object.fromEntries(tokens.map(({ glyph }, index) => [glyph, rowsOut[index]!.id]));
    await db.insert(combatParticipantStatus).values(
      tokens.map(({ glyph }) => ({
        participantId: ids[glyph]!,
        currentHp: hp[glyph] ?? 90,
        maxHp: 90,
        isConscious: (hp[glyph] ?? 90) > 0,
      })),
    );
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
          blocksMovement: glyph === '#' || glyph === 't',
          blocksSight: glyph === '#',
          cover: glyph === '#' ? (3 as const) : glyph === 't' ? (1 as const) : (0 as const),
          elevation: 0,
        })),
      ),
      entities: tokens.map(({ glyph, x, y }) => ({
        id: ids[glyph]!,
        slug: nameOf(glyph).toLowerCase(),
        name: nameOf(glyph),
        x,
        y,
        size: 'medium' as const,
        type: /[@b]/.test(glyph) ? ('pc' as const) : ('monster' as const),
        speedFeet: 30,
        movementRemaining: 30,
      })),
      pendingDmCorrection: '',
      pendingDmFacts: [],
      pendingDmFactActions: [],
      dmSilentTurns: 0,
    };
    await db.insert(tacticalMaps).values({ id: mapId, sessionId, state, active: true });
    const cellOf = (glyph: string) => {
      const token = tokens.find((each) => each.glyph === glyph)!;
      return { x: token.x, y: token.y };
    };
    const names = Object.fromEntries(tokens.map(({ glyph }) => [ids[glyph]!, nameOf(glyph)]));
    return { characterId, sessionId, encounterId, ids, cellOf, names, state };
  };
  type Fight = Awaited<ReturnType<typeof seedFight>>;

  const cast = (
    fight: Fight,
    spellId: string,
    at: string | { x: number; y: number },
    phase: 'propose' | 'resolve' = 'resolve',
    extra: Json = {},
  ) =>
    call(`/v1/sessions/${fight.sessionId}/tactical-map/aoe-cast`, {
      phase,
      actorId: fight.ids['@'],
      spellId,
      origin: typeof at === 'string' ? fight.cellOf(at) : at,
      direction: null,
      slotLevel: getSpellById(spellId)!.level,
      actionOrigin: 'action_bar',
      ...extra,
    });

  /** The results by name, after the answer is a cast. */
  const hitBy = (fight: Fight, answer: { status: number; json: Json }): Record<string, Json> => {
    expect(answer.status, JSON.stringify(answer.json)).toBe(200);
    const targets = answer.json.delta.targets as Json[];
    const results = answer.json.result.results as Json[];
    expect(results).toHaveLength(targets.length);
    return Object.fromEntries(
      targets.map(({ entityId }, index) => [fight.names[entityId], results[index]!]),
    );
  };

  const boardOf = async (fight: Fight) => {
    const [{ state }] = await realDb()
      .select({ state: tacticalMaps.state })
      .from(tacticalMaps)
      .where(eq(tacticalMaps.sessionId, fight.sessionId));
    return state as TacticalMap;
  };
  const squareOf = async (fight: Fight, glyph: string) => {
    const { x, y } = (await boardOf(fight)).entities.find(({ id }) => id === fight.ids[glyph])!;
    return { x, y };
  };
  const usedSlots = async (fight: Fight, spellLevel: number) => {
    const [row] = await realDb()
      .select({ used: characterSpellSlots.usedSlots })
      .from(characterSpellSlots)
      .where(
        and(
          eq(characterSpellSlots.characterId, fight.characterId),
          eq(characterSpellSlots.spellLevel, spellLevel),
        ),
      );
    return row.used;
  };
  const expectFree = async (fight: Fight, answer: { status: number; json: Json }, why: string) => {
    expect(answer.status, JSON.stringify(answer.json)).toBe(422);
    expect(JSON.stringify(answer.json)).toContain(why);
    for (const level of [1, 2, 3, 4, 5]) expect(await usedSlots(fight, level)).toBe(0);
    const [row] = await realDb()
      .select({ actionUsed: combatParticipants.actionUsed })
      .from(combatParticipants)
      .where(eq(combatParticipants.id, fight.ids['@']!));
    expect(row.actionUsed).toBe(false);
  };

  afterEach(() => setRngSeed(undefined));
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

  // SRD 5.1. A capital letter in `hit` is a foe the area takes in; the others stand just outside.
  const TABLE = [
    {
      id: 'thunderwave',
      dice: '2d8',
      type: 'thunder',
      save: 'constitution',
      upcast: ['3d8', 2],
      rows: ['...A...', '.@.B...', '..C.D..', '.....E.', '.......'],
      at: 'B',
      hit: ['A', 'B', 'C', 'D'],
    },
    {
      id: 'shatter',
      dice: '3d8',
      type: 'thunder',
      save: 'constitution',
      upcast: ['4d8', 3],
      rows: ['........C...', '..........B.', '@.......A..D', '............', '............'],
      at: 'A',
      hit: ['A', 'B', 'C'],
    },
    {
      id: 'fireball',
      dice: '8d6',
      type: 'fire',
      save: 'dexterity',
      upcast: ['9d6', 4],
      rows: ['@.....C...A...BD', '................', '................'],
      at: 'A',
      hit: ['A', 'B', 'C'],
    },
    {
      id: 'lightning-bolt',
      dice: '8d6',
      type: 'lightning',
      save: 'dexterity',
      upcast: ['10d6', 5],
      rows: [
        '@.....................',
        '.A....................',
        '..B.D.................',
        '......................',
        '....C.................',
      ],
      at: 'A',
      hit: ['A', 'B', 'C'],
    },
    {
      id: 'cone-of-cold',
      dice: '8d8',
      type: 'cold',
      save: 'constitution',
      upcast: null,
      rows: ['.D......B......', '...............', '@...A.......C.E', '...............'],
      at: 'A',
      hit: ['A', 'B', 'C'],
    },
  ] as const;

  test.each(TABLE.map((row) => [row.id, row] as const))(
    '%s: the board picks the creatures, one damage roll, half on a save',
    async (id, row) => {
      setRngSeed(7);
      const fight = await seedFight([...row.rows]);
      const spell = getSpellById(id)!;
      const answer = await cast(fight, id, row.at);
      const hit = hitBy(fight, answer);
      expect(Object.keys(hit).sort()).toEqual([...row.hit]);
      const faces = Object.values(hit).map((result) => result.damageRolls[0].faces);
      expect(new Set(faces.map(String)).size).toBe(1);
      const rolled = faces[0].reduce((total: number, face: number) => total + face, 0);
      for (const result of Object.values(hit)) {
        expect(result).toMatchObject({ saveAbility: row.save, saveDC: 15, damageType: row.type });
        expect(result.damageRolls[0].dice).toBe(row.dice);
        expect(result.finalDamage).toBe(result.saved ? Math.floor(rolled / 2) : rolled);
        expect(result.targetNewHp).toBe(90 - result.finalDamage);
      }
      expect(await usedSlots(fight, spell.level)).toBe(1);
    },
  );

  test.each(TABLE.filter((row) => row.upcast).map((row) => [row.id, row] as const))(
    '%s with a higher slot',
    async (id, row) => {
      const [dice, slotLevel] = row.upcast!;
      const fight = await seedFight([...row.rows]);
      const hit = hitBy(fight, await cast(fight, id, row.at, 'resolve', { slotLevel }));
      expect(Object.values(hit)[0]!.damageRolls[0].dice).toBe(dice);
      expect(await usedSlots(fight, slotLevel)).toBe(1);
    },
  );

  test('Fireball hits friend and foe, and its own caster; the preview says who before the cast', async () => {
    const fight = await seedFight(['.b.....', '@..A..Z', '.......']);
    // The two bodies that the action bar sends.
    const post = (phase: 'propose' | 'resolve') =>
      call(
        `/v1/sessions/${fight.sessionId}/tactical-map/aoe-cast`,
        fireballChipAoECast(fight.ids['@']!, fight.cellOf('A'), phase),
      );
    const asked = await post('propose');
    expect(asked.status, JSON.stringify(asked.json)).toBe(200);
    expect(asked.json.autoConfirm).toBe(false);
    expect(asked.json.preview.targets).toEqual(
      expect.arrayContaining([
        { id: fight.ids['@'], name: 'Adda', isFoe: false },
        { id: fight.ids.b, name: 'Bram', isFoe: false },
        { id: fight.ids.A, name: 'A', isFoe: true },
        { id: fight.ids.Z, name: 'Z', isFoe: true },
      ]),
    );
    expect(await usedSlots(fight, 3)).toBe(0);
    const hit = hitBy(fight, await post('resolve'));
    expect(Object.keys(hit).sort()).toEqual(['A', 'Adda', 'Bram', 'Z']);
  });

  test('a spell from the caster is cast at once, but asks first when a friend is in it', async () => {
    const alone = await seedFight(['.....', '@.A..', '.....']);
    expect(Object.keys(hitBy(alone, await cast(alone, 'burning-hands', 'A', 'propose')))).toEqual([
      'A',
    ]);
    const fight = await seedFight(['.......', '@.b.A..', '.......']);
    const asked = await cast(fight, 'lightning-bolt', 'A', 'propose');
    expect(asked.json).toMatchObject({
      autoConfirm: false,
      preview: {
        targets: [
          { name: 'Bram', isFoe: false },
          { name: 'A', isFoe: true },
        ],
      },
    });
    expect(await usedSlots(fight, 3)).toBe(0);
  });

  test('cover from the point of the burst helps a Dexterity save, and only that', async () => {
    // The table stands between the burst and A, not between the hero and A.
    const rows = ['...........', '@....A.t.Z.', '...........'];
    const point = { x: 9, y: 1 };
    setRngSeed(3);
    const fight = await seedFight(rows);
    const fire = hitBy(fight, await cast(fight, 'fireball', point));
    expect(fire.A!.saveFeatures).toBe('half cover +2');
    expect(fire.Z!.saveFeatures).toBeUndefined();
    const [line] = formatCombatEngineParts(
      { action_type: 'cast_spell', actor_id: fight.ids['@']!, target_ids: [fight.ids.A!] },
      { results: [fire.A!] },
      [
        { id: fight.ids['@']!, name: 'Adda', participantType: 'player' },
        { id: fight.ids.A!, name: 'A' },
      ],
    ).map((part) => part.line);
    expect(line).toContain('(half cover +2)');

    // The same dice with no table: two less.
    setRngSeed(3);
    const open = await seedFight(rows.map((row) => row.replace('t', '.')));
    const bare = hitBy(open, await cast(open, 'fireball', point));
    expect(fire.A!.saveRoll).toBe(bare.A!.saveRoll + 2);

    const other = await seedFight(['@..tA.', '......']);
    expect(hitBy(other, await cast(other, 'cone-of-cold', 'A')).A!.saveFeatures).toBeUndefined();
  });

  test('a wall protects who stands behind it, from the point of the burst', async () => {
    const fight = await seedFight(['@....#.B.', '...A.#...', '.....#...', '.....#...']);
    expect(Object.keys(hitBy(fight, await cast(fight, 'fireball', 'A')))).not.toContain('B');
  });

  test('the point must be in range, on the board, and in the open: refused at no cost', async () => {
    const fight = await seedFight([`@${'.'.repeat(12)}A...`, `${'.'.repeat(8)}###......`]);
    await expectFree(fight, await cast(fight, 'shatter', 'A'), 'out of its 60-foot reach');
    await expectFree(fight, await cast(fight, 'shatter', { x: 9, y: 1 }), 'a wall stands between');
    await expectFree(fight, await cast(fight, 'shatter', { x: -3, y: 1 }), 'off the board');
    await expectFree(fight, await cast(fight, 'shatter', { x: 5, y: 0 }), 'catches no creature');
    await expectFree(fight, await cast(fight, 'thunderwave', '@'), 'given no direction');
    // Web has no rule in a fight, so the board does not ask to confirm it (#2262).
    const web = await cast(fight, 'web', { x: 5, y: 0 }, 'propose');
    await expectFree(fight, web, 'Web has no rule in a fight yet');
  });

  test('a list of names does not skip the board', async () => {
    const fight = await seedFight(['@..A...........................B']);
    const answer = await call(`/v1/combat/${fight.encounterId}/intent`, {
      source: 'dm',
      intent: {
        type: 'spell',
        actorId: fight.ids['@'],
        targetIds: [fight.ids.A, fight.ids.B],
        spellId: 'fireball',
        spellName: 'Fireball',
        slotLevel: 3,
      },
      origin: 'typed',
    });
    await expectFree(fight, answer, 'takes an area, so aim it on the board');
  });

  test('Thunderwave pushes who fails: the farthest first, a wall stops it, and the DM is told', async () => {
    let checked = 0;
    for (let seed = 1; seed <= 12 && checked < 3; seed += 1) {
      setRngSeed(seed);
      const fight = await seedFight(['.......#', '.@AB...#', '.......#']);
      const hit = hitBy(fight, await cast(fight, 'thunderwave', 'A'));
      const after = [await squareOf(fight, 'A'), await squareOf(fight, 'B')];
      const facts = ((await boardOf(fight)).pendingDmFacts ?? []).join('\n');
      if (!hit.A!.saved && !hit.B!.saved) {
        // B goes first and makes room for A.
        expect(after).toEqual([
          { x: 4, y: 1 },
          { x: 5, y: 1 },
        ]);
        expect(hit.A!.spellNote).toBe('A is pushed 10 feet away.');
        expect(facts).toContain('A is pushed 10 feet away.');
        expect(facts).toContain('B is pushed 10 feet away.');
        checked += 1;
      } else if (hit.B!.saved && !hit.A!.saved) {
        expect(after[0]).toEqual({ x: 2, y: 1 });
        expect(hit.A!.spellNote).toBe('A does not move: the space behind is blocked.');
        checked += 1;
      } else if (hit.A!.saved && hit.B!.saved) {
        expect(after).toEqual([fight.cellOf('A'), fight.cellOf('B')]);
        expect(hit.A!.spellNote).toBeUndefined();
      }
    }
    expect(checked).toBe(3);
  });

  test('the dead make no save, and an area with only the dead is refused', async () => {
    const fight = await seedFight(['@..AB...'], { B: 0 });
    expect(Object.keys(hitBy(fight, await cast(fight, 'lightning-bolt', 'A')))).toEqual(['A']);
    const over = await seedFight(['@..B....Z'], { B: 0 });
    await expectFree(over, await cast(over, 'burning-hands', 'B'), 'catches no creature');
  });

  test('a creature does not get an area spell because the DM says so', async () => {
    const fight = await seedFight(['@..A...']);
    await realDb()
      .update(combatEncounters)
      .set({ currentTurnOrder: 1 })
      .where(eq(combatEncounters.id, fight.encounterId));
    const answer = await cast(fight, 'fireball', '@', 'resolve', {
      actorId: fight.ids.A,
      actionOrigin: 'dm',
    });
    expect(answer.status).toBe(422);
    expect(answer.json.error).toContain('A does not have Fireball');
  });

  test('Fireball spreads around corners, the other areas do not, and the card shows the squares', async () => {
    const rows = ['..........', '..........', '@...A#B...', '..........', '..........'];
    const fight = await seedFight(rows);
    const asked = await cast(fight, 'fireball', 'A', 'propose');
    expect(asked.json.preview.targets.map(({ name }: Json) => name).sort()).toEqual([
      'A',
      'Adda',
      'B',
    ]);
    expect(asked.json.preview.geometry.cells).toContainEqual(fight.cellOf('B'));
    const fire = hitBy(fight, await cast(fight, 'fireball', 'A'));
    expect(Object.keys(fire).sort()).toEqual(['A', 'Adda', 'B']);
    expect(fire.B!.saveFeatures).toBeUndefined();

    const other = await seedFight(rows);
    expect(Object.keys(hitBy(other, await cast(other, 'shatter', 'A')))).toEqual(['A']);
  });

  test('the way around the wall counts: a long wall protects from Fireball', async () => {
    // Around the end of the wall B is 6 squares away; the fire goes 4.
    const rows = [
      '.......#.....',
      '.......#.....',
      '.......#.....',
      '@.....A#B....',
      '.......#.....',
    ];
    const fight = await seedFight([...rows, '.......#.....', '.............', '.............']);
    expect(Object.keys(hitBy(fight, await cast(fight, 'fireball', 'A')))).toEqual(['A']);
  });

  /** The hero is a level 9 Sorcerer with these Metamagic options. */
  const asSorcerer = async (fight: Fight, options: string[]) => {
    const db = realDb();
    await db
      .update(characters)
      .set({
        class: 'Sorcerer',
        knownSpells: SPELLS.join(', '),
        personalityNotes: metamagicEnvelopeJson(options),
      })
      .where(eq(characters.id, fight.characterId));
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
  };

  test.each([
    ['shatter', 18, 120],
    ['fireball', 40, 300],
  ] as const)('Distant Spell carries %s past its range', async (id, squares, reach) => {
    const fight = await seedFight([`@${'.'.repeat(squares - 1)}A..`]);
    await asSorcerer(fight, ['distant']);
    await expectFree(fight, await cast(fight, id, 'A'), 'foot reach');
    const hit = hitBy(fight, await cast(fight, id, 'A', 'resolve', { metamagic: 'distant' }));
    expect(hit.A!.metamagicLine).toContain(`the spell reaches ${reach} feet`);
  });

  test('Distant Spell is refused when the point is in range anyway', async () => {
    const fight = await seedFight(['@.....A..']);
    await asSorcerer(fight, ['distant']);
    const answer = await cast(fight, 'fireball', 'A', 'resolve', { metamagic: 'distant' });
    await expectFree(fight, answer, 'reaches its target without');
  });

  test('Heightened Spell takes a foe, never the caster or a friend', async () => {
    const fight = await seedFight(['.b.....', '@..A..Z', '.......'], { A: 20, Z: 30 });
    await asSorcerer(fight, ['heightened']);
    const hit = hitBy(
      fight,
      await cast(fight, 'fireball', 'A', 'resolve', { metamagic: 'heightened' }),
    );
    const line = Object.values(hit).find((result) => result.metamagicLine)!.metamagicLine;
    expect(line).toContain('Z rolled the save with disadvantage');

    const friends = await seedFight(['.b...', '@....']);
    await asSorcerer(friends, ['heightened']);
    const answer = await cast(friends, 'fireball', 'b', 'propose', { metamagic: 'heightened' });
    await expectFree(friends, answer, 'needs a foe in the area');
  });

  test('a construct has disadvantage on the save against Shatter, and takes the rolled damage', async () => {
    let lower = 0;
    for (let seed = 1; seed <= 8; seed += 1) {
      const results: Json[] = [];
      for (const creatureType of ['Construct', 'Humanoid']) {
        setRngSeed(seed);
        const fight = await seedFight(['@....A..']);
        await realDb()
          .update(combatParticipants)
          .set({ creatureType })
          .where(eq(combatParticipants.id, fight.ids.A!));
        results.push(hitBy(fight, await cast(fight, 'shatter', 'A')).A!);
      }
      const [golem, bandit] = results;
      expect(golem!.saveFeatures).toMatch(/^disadvantage: a construct, rolled \d+ and \d+$/);
      expect(bandit!.saveFeatures).toBeUndefined();
      expect(golem!.saveRoll).toBeLessThanOrEqual(bandit!.saveRoll);
      if (golem!.saveRoll < bandit!.saveRoll) lower += 1;
      const faces = golem!.damageRolls[0].faces as number[];
      expect(faces.every((face) => face === 8)).toBe(false);
    }
    expect(lower).toBeGreaterThan(0);
  });

  describe('the words that the player types', () => {
    let reply: Json = {};
    const spies: Array<{ mockRestore: () => void }> = [];
    beforeAll(() => {
      spies.push(
        spyOn(LLMProviderService, 'generate').mockImplementation((async () => ({
          text: JSON.stringify(reply),
          provider: 'openrouter',
          model: 't/m',
          usage: { inputTokens: 1, outputTokens: 1 },
        })) as never),
      );
    });
    afterAll(() => spies.forEach((spy) => spy.mockRestore()));

    /** The turn through the real generate route. The model answers with a weapon attack. */
    const say = async (fight: Fight, words: string): Promise<Json[]> => {
      const board = await boardOf(fight);
      reply = {
        text: 'You act.',
        combat_transition: 'none',
        narration_segments: [],
        roll_requests: [],
        combat_actions: [
          {
            actor_id: 'adda',
            action_type: 'attack',
            target_ids: ['g'],
            weapon_id: 'mace',
            spell_id: null,
            slot_level: null,
            movement_feet: 0,
          },
        ],
        map_actions: [],
        options: [],
      };
      const answer = await call('/v1/llm/generate', {
        prompt: `<tactical_context>\n${buildTacticalPrompt(board, fight.ids['@']!)}\n</tactical_context>\n<immutable_game_state>{"isInCombat":true}</immutable_game_state>\n<player_input>\n${words}\n</player_input>`,
        player_input: words,
        sessionId: fight.sessionId,
        dmReply: { messageId: crypto.randomUUID(), inCombat: true },
        combatEntry: {
          sessionId: fight.sessionId,
          player: { name: 'Adda', initiativeModifier: 0 },
        },
        provider: 'openrouter',
        requestType: 'user',
      });
      expect(answer.status, JSON.stringify(answer.json)).toBe(200);
      return JSON.parse(answer.json.text).combat_actions;
    };

    test.each([
      ['I attack G with Shatter', 'shatter'],
      ['I throw a fireball at G', 'fireball'],
      ['I hurl a Fireball at G', 'fireball'],
      ['I fling a fire bolt at G', 'fire-bolt'],
    ])('in a fight: "%s" is the spell', async (words, spellId) => {
      const fight = await seedFight(['@....G..']);
      await realDb()
        .update(characters)
        .set({ cantrips: 'Fire Bolt' })
        .where(eq(characters.id, fight.characterId));
      expect(await say(fight, words)).toMatchObject([
        {
          action_type: 'cast_spell',
          spell_id: spellId,
          ...(spellId === 'fire-bolt' ? {} : { origin: fight.cellOf('G') }),
        },
      ]);
    });

    test('in a fight: "I shatter its shield with my mace" stays a swing', async () => {
      const fight = await seedFight(['@....G..']);
      expect(await say(fight, 'I attack G and shatter its shield with my mace')).toMatchObject([
        { action_type: 'attack' },
      ]);
    });

    /** From the words that open a fight to the confirmed cast: the same calls that the client makes. */
    const openFight = async (words: string) => {
      const fight = await seedFight(['@....G..']);
      const db = realDb();
      await db.delete(tacticalMaps).where(eq(tacticalMaps.sessionId, fight.sessionId));
      await db.delete(combatEncounters).where(eq(combatEncounters.sessionId, fight.sessionId));
      const { campaignId } = seeded.at(-1)!;
      await db.insert(npcs).values({ campaignId, name: 'Pale Ghoul' });
      await db
        .update(characters)
        .set({ cantrips: 'Fire Bolt' })
        .where(eq(characters.id, fight.characterId));
      const player = { characterId: fight.characterId, name: 'Adda', initiativeModifier: 5 };
      const declared = await call(`/v1/combat/sessions/${fight.sessionId}/declared-attack`, {
        playerInput: words,
        player,
      });
      return { fight, player, pending: declared.json.pending as Json | null };
    };

    test.each([
      'I throw a fireball at the ghoul',
      'I hurl Fireball at the ghoul',
      'I fling a fireball at the ghoul!',
      'I cast a fireball at the ghoul',
    ])('"%s" opens the fight: one card, one slot, the ghoul is hit', async (words) => {
      const { fight, player, pending } = await openFight(words);
      expect(pending?.declaredAttack).toMatchObject({ attackSource: 'spell', spellId: 'fireball' });
      const entered = await call(`/v1/combat/sessions/${fight.sessionId}/enter`, {
        combatants: pending!.combatants,
        sceneSpec: pending!.sceneSpec,
        declaredAttack: pending!.declaredAttack,
        player,
        playerInitiativeRoll: 20,
      });
      expect(entered.status, JSON.stringify(entered.json)).toBe(201);
      const action = entered.json.first_action.combat_action;
      expect(action).toMatchObject({ action_type: 'cast_spell', spell_id: 'fireball' });
      const map = await boardOf(fight);
      const ghoul = map.entities.find(({ id }) => id === action.target_ids[0])!;
      const body = (phase: 'propose' | 'resolve') => ({
        phase,
        actorId: action.actor_id,
        spellId: action.spell_id,
        origin: { x: ghoul.x, y: ghoul.y },
        direction: null,
        slotLevel: action.slot_level,
        actionOrigin: 'typed',
      });
      const path = `/v1/sessions/${fight.sessionId}/tactical-map/aoe-cast`;
      const asked = await call(path, body('propose'));
      expect(asked.json.autoConfirm, JSON.stringify(asked.json)).toBe(false);
      expect(await usedSlots(fight, 3)).toBe(0);
      const answer = await call(path, body('resolve'));
      expect(answer.status, JSON.stringify(answer.json)).toBe(200);
      expect(answer.json.delta.targets.map(({ entityId }: Json) => entityId)).toContain(ghoul.id);
      expect(await usedSlots(fight, 3)).toBe(1);
      // The same card again casts nothing: the action is gone.
      expect((await call(path, body('resolve'))).status).toBe(422);
      expect(await usedSlots(fight, 3)).toBe(1);
    });

    test('"I throw a fire bolt" is the cantrip, and a rock or a shield is a thrown thing', async () => {
      const spellOf = async (words: string) =>
        (await openFight(words)).pending?.declaredAttack?.spellId ?? null;
      expect(await spellOf('I throw a fire bolt at the ghoul')).toBe('fire-bolt');
      expect(await spellOf('I throw a rock at the ghoul')).toBeNull();
      expect(await spellOf('I throw my shield at the ghoul')).toBeNull();
    });
  });

  test('no card opens when no slot or no action is left, and a cancel costs nothing', async () => {
    const fight = await seedFight(['@....A..']);
    const slots = and(
      eq(characterSpellSlots.characterId, fight.characterId),
      eq(characterSpellSlots.spellLevel, 3),
    );
    await realDb().update(characterSpellSlots).set({ usedSlots: 3 }).where(slots);
    const empty = await cast(fight, 'fireball', 'A', 'propose');
    expect(empty.status).toBe(422);
    expect(empty.json.error).toContain('No available level 3 spell slots');
    await realDb().update(characterSpellSlots).set({ usedSlots: 0 }).where(slots);

    const cancelled = await call(
      `/v1/sessions/${fight.sessionId}/tactical-map/aoe-cast`,
      fireballChipAoECast(fight.ids['@']!, fight.cellOf('A'), 'cancel'),
    );
    expect(cancelled).toMatchObject({ status: 200, json: { cancelled: true } });
    expect(await usedSlots(fight, 3)).toBe(0);

    await realDb()
      .update(combatParticipants)
      .set({ actionUsed: true })
      .where(eq(combatParticipants.id, fight.ids['@']!));
    const spent = await cast(fight, 'fireball', 'A', 'propose');
    expect(spent.status).toBe(422);
    expect(spent.json.error).toContain('Action already used this turn');
  });
});
