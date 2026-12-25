/**
 * #1233: a Metamagic cast through the real intent route. The body is the spell chip's wire body
 * with the armed option (shared/test-fixtures/metamagic-spell-intent.ts), posted against a real
 * database. The engine checks the stored list, spends the sorcery points for the option, and
 * claims the bonus action for Quickened. A refusal spends nothing.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import { and, eq, inArray } from 'drizzle-orm';

import {
  campaigns,
  characterFeatures,
  characterSpellSlots,
  characterStats,
  characters,
  classFeaturesLibrary,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  gameSessions,
  tacticalMaps,
} from '../../../../../db/schema/index';
import { formatCombatEngineParts } from '../../../../../shared/combat-outcome-transcript';
import { metamagicEnvelopeJson } from '../../../../../shared/test-fixtures/metamagic-envelope';
import {
  metamagicMagicMissileBody,
  typedQuickenedFireBoltBody,
} from '../../../../../shared/test-fixtures/metamagic-spell-intent';
import { burningHandsChipAoECast } from '../../../../../shared/test-fixtures/spell-chip-casts';
import { mulberry32, setRngSeed } from '../../../lib/rng.js';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';
import { describeResolvedSpell } from '../../../services/combat/attack-narration.js';

import type { TacticalMap } from '../../../tactical/types.js';

process.env.PORT ??= '8894';
process.env.CORS_ORIGIN ??= 'http://localhost:8891';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';
process.env.NODE_ENV ??= 'test';

const USER_PREFIX = 'spell-metamagic-user-';
const userId = `${USER_PREFIX}${process.pid}`;

mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => {
    const token = request.headers.get('authorization')?.replace(/^Bearer /, '');
    return token?.startsWith(USER_PREFIX)
      ? { user: { userId: token, email: 'sorcerer@example.test', plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' };
  },
}));

const { createRequestPipelineApp } = await importWithRealDb(
  () => import('../../../http-pipeline.js'),
);
const { tacticalMapRoutes } = await importWithRealDb(() => import('../tactical-maps.js'));
const { combatRoutes } = await importWithRealDb(() => import('../combat/index.js'));

if (!hasRealDb) {
  console.warn('[spell-metamagic] SKIPPED: set TEST_DATABASE_URL to run these.');
}

describeWithDb('Metamagic casts through the real intent route (#1233)', () => {
  const app = hasRealDb
    ? createRequestPipelineApp().use(tacticalMapRoutes).use(combatRoutes)
    : (null as never);
  const seeded: Array<{ campaignId: string; characterId: string; sessionId: string }> = [];
  let fontId = '';
  let heroId = '';
  let foeId = '';
  let encounterId = '';
  let characterId = '';
  let sessionId = '';

  const post = async (body: unknown) => {
    const response = await app.handle(
      new Request(`http://localhost/v1/combat/${encounterId}/intent`, {
        method: 'POST',
        headers: { authorization: `Bearer ${userId}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    return { status: response.status, text: await response.text() };
  };

  const points = async () => {
    const [row] = await realDb()
      .select({ usesRemaining: characterFeatures.usesRemaining })
      .from(characterFeatures)
      .where(
        and(
          eq(characterFeatures.characterId, characterId),
          eq(characterFeatures.featureId, fontId),
        ),
      );
    return row.usesRemaining;
  };

  const usedSlots = async (level: number) => {
    const [row] = await realDb()
      .select({ usedSlots: characterSpellSlots.usedSlots })
      .from(characterSpellSlots)
      .where(
        and(
          eq(characterSpellSlots.characterId, characterId),
          eq(characterSpellSlots.spellLevel, level),
        ),
      );
    return row.usedSlots;
  };

  const turn = async (pointsNow: number) => {
    const db = realDb();
    await db
      .update(characterFeatures)
      .set({ usesRemaining: pointsNow })
      .where(
        and(
          eq(characterFeatures.characterId, characterId),
          eq(characterFeatures.featureId, fontId),
        ),
      );
    await db
      .update(characterSpellSlots)
      .set({ usedSlots: 0 })
      .where(eq(characterSpellSlots.characterId, characterId));
    await db
      .update(combatParticipants)
      .set({ actionUsed: false, bonusActionUsed: false })
      .where(eq(combatParticipants.id, heroId));
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: 60, isConscious: true })
      .where(eq(combatParticipantStatus.participantId, foeId));
    await db
      .update(combatEncounters)
      .set({ currentTurnOrder: 0, currentRound: 1, version: 1 })
      .where(eq(combatEncounters.id, encounterId));
    // Every turn here is round 1: the last cast's entry for the bonus-action spell rule goes (#2271).
    await db.update(gameSessions).set({ sessionState: {} }).where(eq(gameSessions.id, sessionId));
  };

  const participantFlags = async () => {
    const [row] = await realDb()
      .select({
        actionUsed: combatParticipants.actionUsed,
        bonusActionUsed: combatParticipants.bonusActionUsed,
      })
      .from(combatParticipants)
      .where(eq(combatParticipants.id, heroId));
    return row;
  };

  beforeAll(async () => {
    if (!hasRealDb) return;
    const db = realDb();
    const library = await db
      .select({ id: classFeaturesLibrary.id })
      .from(classFeaturesLibrary)
      .where(
        and(
          eq(classFeaturesLibrary.className, 'Sorcerer'),
          inArray(classFeaturesLibrary.featureName, ['Font of Magic']),
        ),
      );
    fontId = library[0]?.id ?? '';
    expect(fontId).toBeTruthy();

    const [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('1233-metamagic-camp') })
      .returning({ id: campaigns.id });
    [{ id: characterId }] = await db
      .insert(characters)
      .values({
        userId,
        campaignId,
        name: 'Sable',
        class: 'Sorcerer',
        level: 3,
        classLevels: [{ className: 'Sorcerer', level: 3 }],
        cantrips: 'fire-bolt,ray-of-frost,acid-splash',
        preparedSpells: 'Magic Missile, Burning Hands, Cure Wounds',
        personalityNotes: metamagicEnvelopeJson(['quickened', 'careful']),
      })
      .returning({ id: characters.id });
    await db.insert(characterStats).values({
      characterId,
      charisma: 16,
      currentHitPoints: 16,
      maxHitPoints: 16,
      armorClass: 12,
      speed: 30,
    });
    await db.insert(characterFeatures).values({
      characterId,
      featureId: fontId,
      usesRemaining: 3,
      isActive: true,
      acquiredAtLevel: 2,
    });
    await db.insert(characterSpellSlots).values([
      { characterId, spellLevel: 1, totalSlots: 4, usedSlots: 0 },
      { characterId, spellLevel: 2, totalSlots: 2, usedSlots: 0 },
    ]);
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    seeded.push({ campaignId, characterId, sessionId });
    [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const inserted = await db
      .insert(combatParticipants)
      .values([
        {
          encounterId,
          characterId,
          name: 'Sable',
          participantType: 'player',
          turnOrder: 0,
          initiative: 20,
          armorClass: 12,
          maxHp: 16,
          speed: 30,
        },
        {
          encounterId,
          name: 'Rubble Sentinel',
          participantType: 'monster',
          turnOrder: 1,
          initiative: 10,
          armorClass: 11,
          maxHp: 60,
          speed: 30,
        },
      ])
      .returning({ id: combatParticipants.id, turnOrder: combatParticipants.turnOrder });
    heroId = inserted.find((row) => row.turnOrder === 0)!.id;
    foeId = inserted.find((row) => row.turnOrder === 1)!.id;
    await db.insert(combatParticipantStatus).values([
      { participantId: heroId, currentHp: 16, maxHp: 16, isConscious: true },
      { participantId: foeId, currentHp: 60, maxHp: 60, isConscious: true },
    ]);
    await db.insert(tacticalMaps).values({
      sessionId,
      state: {
        id: crypto.randomUUID(),
        sessionId,
        width: 40,
        height: 10,
        round: 1,
        sceneDescription: '1233 metamagic fixture',
        cells: Array.from({ length: 10 }, () =>
          Array.from({ length: 40 }, () => ({
            terrain: 'floor' as const,
            blocksMovement: false,
            blocksSight: false,
            cover: 0 as const,
            elevation: 0,
          })),
        ),
        entities: [
          {
            id: heroId,
            slug: 'sable',
            x: 3,
            y: 3,
            size: 'medium',
            type: 'pc',
            speedFeet: 30,
            movementRemaining: 30,
          },
          {
            id: foeId,
            slug: 'rubble-sentinel',
            x: 5,
            y: 3,
            size: 'medium',
            type: 'monster',
            speedFeet: 30,
            movementRemaining: 30,
          },
        ],
      } as TacticalMap,
      active: true,
    });
  });

  beforeEach(() => {
    setRngSeed(1233);
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    const db = realDb();
    for (const row of seeded) {
      await db.delete(tacticalMaps).where(eq(tacticalMaps.sessionId, row.sessionId));
      await db
        .delete(characterSpellSlots)
        .where(eq(characterSpellSlots.characterId, row.characterId));
      await db.delete(characterFeatures).where(eq(characterFeatures.characterId, row.characterId));
      await db.delete(gameSessions).where(eq(gameSessions.id, row.sessionId));
      await db.delete(characters).where(eq(characters.id, row.characterId));
      await db.delete(campaigns).where(eq(campaigns.id, row.campaignId));
    }
    setRngSeed(undefined);
    await closeRealDb();
  });

  test('a quickened Magic Missile spends 2 points and the bonus action, not the action', async () => {
    await turn(3);
    const response = await post(metamagicMagicMissileBody(heroId, foeId, 'quickened'));
    expect(response.status, response.text).toBe(200);
    expect(await points()).toBe(1);
    expect(await usedSlots(1)).toBe(1);
    const flags = await participantFlags();
    expect(flags.bonusActionUsed).toBe(true);
    expect(flags.actionUsed).toBe(false);
  });

  test('#2261: a typed quickened Fire Bolt spends 2 points and the bonus action', async () => {
    await turn(3);
    const response = await post(typedQuickenedFireBoltBody(heroId, foeId));
    expect(response.status, response.text).toBe(200);
    expect(await points()).toBe(1);
    expect(await participantFlags()).toMatchObject({ bonusActionUsed: true, actionUsed: false });
  });

  test('a quickened cast with one point left is refused, spends nothing, and keeps the bonus action', async () => {
    await turn(1);
    const response = await post(metamagicMagicMissileBody(heroId, foeId, 'quickened'));
    expect(response.status).toBe(422);
    expect(await points()).toBe(1);
    expect(await usedSlots(1)).toBe(0);
    const flags = await participantFlags();
    expect(flags.bonusActionUsed).toBe(false);
    expect(flags.actionUsed).toBe(false);
  });

  test('an option the Sorcerer does not know is refused and spends nothing', async () => {
    await turn(3);
    const response = await post(metamagicMagicMissileBody(heroId, foeId, 'subtle'));
    expect(response.status).toBe(422);
    expect(await points()).toBe(3);
    expect(await usedSlots(1)).toBe(0);
  });

  test('the cast with the option resolves the engine darts in the response', async () => {
    await turn(3);
    const response = await post(metamagicMagicMissileBody(heroId, foeId, 'quickened'));
    expect(response.status).toBe(200);
    const body = JSON.parse(response.text) as { result: { results: unknown[] } };
    expect(body.result.results).toHaveLength(1);
  });

  // #2261: no screen picks a second target, so the engine does not have Twinned Spell. It took the
  // points of a single-target spell and struck nobody else. It is refused for every spell now.
  test('Twinned Magic Missile is refused with 422 at the cast, and spends nothing', async () => {
    const db = realDb();
    await db
      .update(characters)
      .set({ personalityNotes: metamagicEnvelopeJson(['twinned', 'careful']) })
      .where(eq(characters.id, characterId));
    try {
      await turn(3);
      const response = await post(metamagicMagicMissileBody(heroId, foeId, 'twinned'));
      expect(response.status).toBe(422);
      expect(response.text).toContain('Twinned Spell is not in the game yet');
      expect(await points()).toBe(3);
      expect(await usedSlots(1)).toBe(0);
    } finally {
      await db
        .update(characters)
        .set({ personalityNotes: metamagicEnvelopeJson(['quickened', 'careful']) })
        .where(eq(characters.id, characterId));
    }
  });

  // #1508: Twinned fails closed. A spell that is not on the single-target allowlist is refused
  // with 422 at the cast, whatever the body names, and spends nothing.
  test('Twinned on a spell that is not on the single-target allowlist is refused with 422', async () => {
    const db = realDb();
    await db
      .update(characters)
      .set({ personalityNotes: metamagicEnvelopeJson(['twinned', 'careful']) })
      .where(eq(characters.id, characterId));
    try {
      await turn(3);
      const body = {
        ...metamagicMagicMissileBody(heroId, foeId, 'twinned'),
        intent: {
          ...metamagicMagicMissileBody(heroId, foeId, 'twinned').intent,
          spellId: 'not-a-catalog-spell',
          spellName: 'Not A Catalog Spell',
        },
      };
      const response = await post(body);
      expect(response.status).toBe(422);
      expect(await points()).toBe(3);
      expect(await usedSlots(1)).toBe(0);
    } finally {
      await db
        .update(characters)
        .set({ personalityNotes: metamagicEnvelopeJson(['quickened', 'careful']) })
        .where(eq(characters.id, characterId));
    }
  });

  // #2271: a healing spell with an option: both rules act on the one cast.
  describe('a healing spell with a Metamagic option (#2271)', () => {
    const heal = (targetId: string, metamagic?: string) => {
      const body = metamagicMagicMissileBody(heroId, targetId, 'quickened');
      return post({
        ...body,
        intent: {
          ...body.intent,
          spellId: 'cure-wounds',
          spellName: 'Cure Wounds',
          slotLevel: 1,
          metamagic,
        },
      });
    };
    const setHp = (participantId: string, currentHp: number) =>
      realDb()
        .update(combatParticipantStatus)
        .set({ currentHp })
        .where(eq(combatParticipantStatus.participantId, participantId));

    test('Quickened Cure Wounds heals as a bonus action, and then only a cantrip is left', async () => {
      await turn(3);
      await setHp(heroId, 2);
      const healed = await heal(heroId, 'quickened');
      expect(healed.status, healed.text).toBe(200);
      const [outcome] = JSON.parse(healed.text).result.results;
      expect(outcome.targetNewHp).toBe(2 + outcome.healing.restored);
      expect(outcome.healing.restored).toBeGreaterThan(0);
      expect(outcome.metamagicLine).toContain('Quickened Spell (2 sorcery points)');
      expect(await points()).toBe(1);
      expect(await usedSlots(1)).toBe(1);
      expect(await participantFlags()).toEqual({ actionUsed: false, bonusActionUsed: true });
      const second = await heal(heroId);
      expect(second.status).toBe(422);
      expect(second.text).toContain('your action can cast only a cantrip');
      expect(await usedSlots(1)).toBe(1);
      await setHp(heroId, 16);
    });

    test('Distant Cure Wounds reaches 10 feet; without the option it is refused', async () => {
      await realDb()
        .update(characters)
        .set({ personalityNotes: metamagicEnvelopeJson(['distant']) })
        .where(eq(characters.id, characterId));
      await turn(3);
      await setHp(foeId, 20);
      const near = await heal(foeId);
      expect(near.status).toBe(422);
      expect(near.text).toContain('out of its 5-foot reach');
      const far = await heal(foeId, 'distant');
      expect(far.status, far.text).toBe(200);
      const [outcome] = JSON.parse(far.text).result.results;
      expect(outcome.targetNewHp).toBe(20 + outcome.healing.restored);
      expect(outcome.metamagicLine).toContain('the spell reaches 30 feet');
      expect(await points()).toBe(2);
      expect(await usedSlots(1)).toBe(1);
      await realDb()
        .update(characters)
        .set({ personalityNotes: metamagicEnvelopeJson(['quickened', 'careful']) })
        .where(eq(characters.id, characterId));
    });
  });

  const knows = (...options: string[]) =>
    realDb()
      .update(characters)
      .set({ personalityNotes: metamagicEnvelopeJson(options) })
      .where(eq(characters.id, characterId));

  const cast = async (metamagic: string, spellId: string, extra: Record<string, unknown> = {}) => {
    const body = metamagicMagicMissileBody(heroId, foeId, metamagic);
    const response = await post({
      ...body,
      intent: { ...body.intent, spellId, spellName: spellId, slotLevel: null, ...extra },
    });
    const json = JSON.parse(response.text) as {
      error?: string;
      result?: { results: Array<Record<string, any>> };
    };
    return { status: response.status, error: json.error, result: json.result?.results[0] };
  };

  /** The foe's cell, so many feet east of the hero. */
  const foeAt = async (feet: number) => {
    const [row] = await realDb()
      .select()
      .from(tacticalMaps)
      .where(eq(tacticalMaps.sessionId, sessionId));
    const state = row.state as TacticalMap;
    const hero = state.entities.find((entity) => entity.id === heroId)!;
    state.entities.find((entity) => entity.id === foeId)!.x = hero.x + feet / 5;
    await realDb().update(tacticalMaps).set({ state }).where(eq(tacticalMaps.id, row.id));
  };

  /** The first seed whose dice, in the order the engine rolls them, pass the test. */
  const seedWhere = (sides: number, count: number, accept: (faces: number[]) => boolean) => {
    for (let seed = 1; ; seed += 1) {
      const rng = mulberry32(seed);
      if (accept(Array.from({ length: count }, () => Math.floor(rng() * sides) + 1))) return seed;
    }
  };

  test.each(['careful', 'extended', 'subtle', 'twinned'])(
    '%s is known, is not in the game, and costs nothing (#2261)',
    async (option) => {
      await knows(option, 'quickened');
      await turn(3);
      const refused = await cast(option, 'fire-bolt', { d20: 15 });
      expect(refused.status).toBe(422);
      expect(refused.error).toContain('is not in the game yet');
      expect(await points()).toBe(3);
      expect(await participantFlags()).toMatchObject({ actionUsed: false });
    },
  );

  test('Heightened Spell: the target keeps the lower of two save dice, for 3 points', async () => {
    await knows('heightened', 'quickened');
    await turn(3);
    const seed = seedWhere(20, 2, ([first, second]) => first === 19 && second === 2);
    setRngSeed(seed);
    const { result } = await cast('heightened', 'acid-splash');
    expect(result).toMatchObject({ saveRoll: 2, saved: false });
    expect(result!.metamagicLine).toBe(
      'Heightened Spell (3 sorcery points): Rubble Sentinel rolled the save with disadvantage.',
    );
    // The engine line, the card and the DM's fact all say it.
    const [{ line, card }] = formatCombatEngineParts(
      { action_type: 'cast_spell', actor_id: heroId, target_ids: [foeId] },
      { results: [result!] },
    );
    expect(line).toContain(result!.metamagicLine);
    expect(card.detail).toBe(result!.metamagicLine);
    expect(
      describeResolvedSpell('Sable', 'Rubble Sentinel', 'Acid Splash', result!, true),
    ).toContain(result!.metamagicLine);
    expect(await points()).toBe(0);
  });

  test('Heightened Spell on a spell with no save is refused, and costs nothing', async () => {
    await knows('heightened', 'quickened');
    await turn(3);
    const refused = await cast('heightened', 'fire-bolt', { d20: 15 });
    expect(refused.error).toBe(
      'Spell refused: Heightened Spell needs a spell that makes its target roll a save, and Fire Bolt does not',
    );
    expect(await points()).toBe(3);
  });

  /** Magic Missile with Empowered Spell, on the seed whose dice fall as named. */
  const empoweredMissile = async (falls: string, slotLevel: number) => {
    await knows('empowered', 'quickened');
    await turn(3);
    const count = falls.split(',').length;
    setRngSeed(seedWhere(4, count, (faces) => faces.join() === falls));
    return (await cast('empowered', 'magic-missile', { slotLevel })).result!;
  };

  test('Empowered Spell rolls low damage dice again, for 1 point', async () => {
    // Darts 1, 4, 3, and then the 1 becomes a 4.
    const result = await empoweredMissile('1,4,3,4', 1);
    expect(result).toMatchObject({ damage: 4 + 4 + 3 + 3 });
    expect(result.metamagicLine).toBe(
      'Empowered Spell (1 sorcery point): 1 low damage die rolled again.',
    );
    expect(await points()).toBe(2);
  });

  test('Empowered Spell takes the lowest dice first, up to the Charisma modifier', async () => {
    // Charisma 16: three dice. Of 2, 1, 2, 1 the two 1s go first, then the first 2.
    const result = await empoweredMissile('2,1,2,1,4,4,3', 2);
    expect(result.damageRolls[0].faces).toEqual([3, 4, 2, 4]);
    expect(result.metamagicLine).toContain('3 low damage dice rolled again');
  });

  test.each([
    ['a save that leaves no damage', 'acid-splash', [] as string[]],
    ['a target that is immune', 'fire-bolt', ['fire']],
  ])('Empowered Spell costs nothing on %s', async (_name, spellId, immunities) => {
    await knows('empowered', 'quickened');
    await turn(3);
    const foe = eq(combatParticipants.id, foeId);
    await realDb().update(combatParticipants).set({ damageImmunities: immunities }).where(foe);
    try {
      // The save die is a 20, and every damage die after it is low.
      setRngSeed(seedWhere(20, 4, ([save, ...rest]) => save === 20 && rest.every((f) => f < 4)));
      const { result } = await cast(
        'empowered',
        spellId,
        spellId === 'fire-bolt' ? { d20: 19 } : {},
      );
      expect(result).toMatchObject({ finalDamage: 0 });
      expect(result!.metamagicLine).toContain('no sorcery point was spent');
      expect(await points()).toBe(3);
    } finally {
      await realDb().update(combatParticipants).set({ damageImmunities: [] }).where(foe);
    }
  });

  test.each([
    [
      'no low die',
      'magic-missile',
      { slotLevel: 1 },
      4,
      (faces: number[]) => faces.every((face) => face > 2),
    ],
    ['a miss', 'fire-bolt', { d20: 1 }, 10, () => true],
  ])('Empowered Spell with %s costs nothing', async (_name, spellId, extra, sides, accept) => {
    await knows('empowered', 'quickened');
    await turn(3);
    setRngSeed(seedWhere(sides, 3, accept));
    const { result } = await cast('empowered', spellId, extra);
    expect(result!.metamagicLine).toBe(
      'Empowered Spell: no low damage die to roll again, so no sorcery point was spent.',
    );
    expect(await points()).toBe(3);
  });

  test('Distant Spell doubles the range, for 1 point, only when the target is too far', async () => {
    await knows('distant', 'quickened');
    try {
      await turn(3);
      const near = await cast('distant', 'ray-of-frost', { d20: 15 });
      expect(near.error).toBe(
        'Spell refused: Ray of Frost reaches its target without Distant Spell',
      );
      expect(await points()).toBe(3);

      await foeAt(120);
      const plain = await cast('quickened', 'ray-of-frost', { d20: 15 });
      expect(plain.error).toContain('out of its 60-foot reach');
      const far = await cast('distant', 'ray-of-frost', { d20: 15 });
      expect(far.result!.metamagicLine).toBe(
        'Distant Spell (1 sorcery point): the spell reaches 120 feet.',
      );
      expect(await points()).toBe(2);

      await turn(3);
      await foeAt(125);
      expect((await cast('distant', 'ray-of-frost', { d20: 15 })).error).toContain(
        'out of its 120-foot reach',
      );
      expect(await points()).toBe(3);
    } finally {
      await foeAt(10);
    }
  });

  test('the proposal refuses too, so the player hears it before the roll', async () => {
    await knows('heightened', 'quickened');
    await turn(3);
    const body = metamagicMagicMissileBody(heroId, foeId, 'heightened');
    const response = await post({
      ...body,
      phase: 'propose',
      intent: { ...body.intent, spellId: 'fire-bolt', spellName: 'Fire Bolt', slotLevel: null },
    });
    expect(response.status).toBe(422);
    expect(response.text).toContain('Heightened Spell needs a spell');
  });

  const areaCast = async (option?: string) => {
    const [row] = await realDb()
      .select()
      .from(tacticalMaps)
      .where(eq(tacticalMaps.sessionId, sessionId));
    const foe = (row.state as TacticalMap).entities.find((entity) => entity.id === foeId)!;
    const response = await app.handle(
      new Request(`http://localhost/v1/sessions/${sessionId}/tactical-map/aoe-cast`, {
        method: 'POST',
        headers: { authorization: `Bearer ${userId}`, 'content-type': 'application/json' },
        body: JSON.stringify(burningHandsChipAoECast(heroId, { x: foe.x, y: foe.y }, option)),
      }),
    );
    return { status: response.status, text: await response.text() };
  };

  const burningHands = async (option: string) => {
    const { status, text } = await areaCast(option);
    expect(status, text).toBe(200);
    return JSON.parse(text).result.results as Array<Record<string, any>>;
  };

  test.each([
    ['heightened', 0, 'rolled the save with disadvantage'],
    ['empowered', 2, 'rolled again'],
  ])('Burning Hands carries %s through the area route', async (option, left, words) => {
    await knows(option, 'quickened');
    await turn(3);
    setRngSeed(3);
    expect((await burningHands(option))[0].metamagicLine).toContain(words);
    expect(await points()).toBe(left);
  });

  test('Empowered Spell on three targets has one limit: the Charisma modifier', async () => {
    const db = realDb();
    const [row] = await db.select().from(tacticalMaps).where(eq(tacticalMaps.sessionId, sessionId));
    const state = row.state as TacticalMap;
    const foe = state.entities.find((entity) => entity.id === foeId)!;
    const more = await db
      .insert(combatParticipants)
      .values(
        [2, 3].map((turnOrder) => ({
          encounterId,
          name: `Rubble Sentinel ${turnOrder}`,
          participantType: 'monster' as const,
          turnOrder,
          initiative: 5,
          armorClass: 11,
          maxHp: 60,
          speed: 30,
        })),
      )
      .returning({ id: combatParticipants.id });
    const ids = more.map((participant) => participant.id);
    try {
      await db
        .insert(combatParticipantStatus)
        .values(
          ids.map((id) => ({ participantId: id, currentHp: 60, maxHp: 60, isConscious: true })),
        );
      const entities = [
        ...state.entities,
        ...ids.map((id, index) => ({
          ...foe,
          id,
          slug: `sentinel-${index}`,
          y: foe.y + 2 * index - 1,
        })),
      ];
      await db
        .update(tacticalMaps)
        .set({ state: { ...state, entities } })
        .where(eq(tacticalMaps.id, row.id));
      await knows('empowered', 'quickened');
      await turn(3);
      // Three saves, then one roll of 4d6 for all three targets (#2271): with this seed all are low.
      setRngSeed(seedWhere(6, 12, (faces) => faces.every((face) => face < 4)));
      const results = await burningHands('empowered');
      expect(results).toHaveLength(3);
      expect(results[0].metamagicLine).toContain('3 low damage dice rolled again');
      expect(await points()).toBe(2);
    } finally {
      await db.update(tacticalMaps).set({ state }).where(eq(tacticalMaps.id, row.id));
      await db.delete(combatParticipants).where(inArray(combatParticipants.id, ids));
    }
  });

  // #2271: the bonus-action spell rule through the area route.
  test('Quickened Burning Hands, then Burning Hands: the second is refused and spends nothing', async () => {
    await knows('quickened', 'careful');
    await turn(3);
    const first = await areaCast('quickened');
    expect(first.status, first.text).toBe(200);
    expect(await points()).toBe(1);
    expect(await usedSlots(2)).toBe(1);
    const second = await areaCast();
    expect(second.status).toBe(422);
    expect(second.text).toContain('your action can cast only a cantrip');
    expect(await points()).toBe(1);
    expect(await usedSlots(2)).toBe(1);
    expect(await participantFlags()).toMatchObject({ actionUsed: false, bonusActionUsed: true });
  });

  test('Burning Hands, then a quickened one: the second is refused and spends no point', async () => {
    await knows('quickened', 'careful');
    await turn(3);
    expect((await areaCast()).status).toBe(200);
    const second = await areaCast('quickened');
    expect(second.status).toBe(422);
    expect(second.text).toContain('a bonus-action spell must wait for your next turn');
    expect(await points()).toBe(3);
    expect(await usedSlots(2)).toBe(1);
    expect(await participantFlags()).toMatchObject({ actionUsed: true, bonusActionUsed: false });
  });
});
