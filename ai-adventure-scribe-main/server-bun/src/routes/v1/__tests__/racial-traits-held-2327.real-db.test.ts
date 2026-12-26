/**
 * #2327: the racial traits that work inside an attack, a check and a spell of #2271, on a drawn board
 * through the real routes against a real database. SRD 5.1, 2014.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL — see services/__tests__/fixtures/real-db.ts.
 */
import { afterAll, afterEach, expect, mock, setDefaultTimeout, spyOn, test } from 'bun:test';
import { eq } from 'drizzle-orm';

import { d20, dice, effectFights, type Json } from './fixtures/effect-fight.js';
import { characters, inventoryItems } from '../../../../../db/schema/index';
import { LUCKY_WORDS } from '../../../../../shared/lucky';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
} from '../../../services/__tests__/fixtures/real-db.js';

process.env.PORT ??= '8894';
process.env.CORS_ORIGIN ??= 'http://localhost:8891';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';
process.env.NODE_ENV ??= 'test';
process.env.OPENROUTER_API_KEY ??= 'test-openrouter-key';

setDefaultTimeout(30_000);
const USER_PREFIX = 'racial-held-user-';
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

type Race = [race: string, subrace: string | null];
const HUMAN: Race = ['Human', null];
const HALFLING: Race = ['Halfling', 'Lightfoot Halfling'];

describeWithDb('racial traits in an attack, a check and a spell (#2327)', () => {
  const app = hasRealDb
    ? createRequestPipelineApp().use(tacticalMapRoutes).use(combatRoutes)
    : (null as never);
  const fights = effectFights(app, userId);
  type Fight = Awaited<ReturnType<typeof fights.seedFight>>;

  afterEach(() => mock.restore());
  afterAll(async () => {
    if (!hasRealDb) return;
    await fights.cleanUp();
    await closeRealDb();
  });

  const isOf = (characterId: string, [race, subrace]: Race) =>
    realDb().update(characters).set({ race, subrace }).where(eq(characters.id, characterId));

  const fightOf = async (
    race: Race,
    rows: string[],
    options: Parameters<typeof fights.seedFight>[1] = {},
  ): Promise<Fight> => {
    const fight = await fights.seedFight(rows, options);
    await isOf(fight.characterId, race);
    return fight;
  };

  const give = async (fight: Fight, name: string): Promise<string> => {
    const [{ id }] = await realDb()
      .insert(inventoryItems)
      .values({
        characterId: fight.characterId,
        name,
        itemType: 'weapon',
        isEquipped: true,
        quantity: 1,
      })
      .returning({ id: inventoryItems.id });
    return id;
  };

  const ok = (answer: { status: number; json: Json }): Json => {
    expect(answer.status, JSON.stringify(answer.json)).toBe(200);
    return answer.json.result;
  };
  const strike = async (fight: Fight, weaponId: string, extra: Json = {}): Promise<Json> =>
    ok(
      await fights.intent(fight, {
        type: 'attack',
        actionId: crypto.randomUUID(),
        targetId: fight.ids.A,
        weaponId,
        ...extra,
      }),
    );

  // ---- Lucky ----

  test('Lucky on a weapon attack: a 1 is rolled again once, and the line says so', async () => {
    const swing = async (race: Race, faces: number[], extra: Json = {}): Promise<Json> => {
      const fight = await fightOf(race, ['@A....'], { className: 'Fighter' });
      const sword = await give(fight, 'Longsword');
      dice(...faces.map(d20));
      const result = await strike(fight, sword, extra);
      return { ...result, said: await fights.transcript(fight) };
    };
    const plain = await swing(HUMAN, [1, 17]);
    expect(plain).toMatchObject({ d20: 1, hit: false, isNaturalOne: true });
    expect(plain.featureLine).toBeUndefined();
    expect(await swing(HALFLING, [1, 17])).toMatchObject({
      d20: 17,
      hit: true,
      isNaturalOne: false,
      featureLine: `${LUCKY_WORDS}.`,
    });
    // The second 1 stands.
    expect(await swing(HALFLING, [1, 1, 17])).toMatchObject({
      d20: 1,
      hit: false,
      featureLine: `${LUCKY_WORDS}.`,
    });
    // A die that the player rolled himself stays: his own dice did Lucky already.
    const typed = await swing(HALFLING, [17], { d20: 1 });
    expect(typed).toMatchObject({ d20: 1, hit: false });
    expect(typed.featureLine).toBeUndefined();
    const none = await swing(HALFLING, [16, 17]);
    expect(none.d20).toBe(16);
    expect(none.featureLine).toBeUndefined();
  });

  test('Lucky on a spell attack', async () => {
    const bolt = async (race: Race, faces: number[], extra: Json = {}): Promise<Json> => {
      const fight = await fightOf(race, ['@..A..'], {
        className: 'Wizard',
        prepared: ['fire-bolt'],
        known: ['fire-bolt'],
      });
      dice(...faces.map(d20));
      return ok(await fights.cast(fight, 'fire-bolt', 'A', extra)).results[0];
    };
    expect(await bolt(HUMAN, [1, 17])).toMatchObject({ hit: false, isNaturalOne: true });
    expect(await bolt(HALFLING, [1, 17])).toMatchObject({
      d20: 17,
      hit: true,
      featureLine: `${LUCKY_WORDS}.`,
    });
    const typed = await bolt(HALFLING, [17], { d20: 1 });
    expect(typed).toMatchObject({ hit: false, isNaturalOne: true });
    expect(typed.featureLine).toBeUndefined();
  });

  test('Lucky on a check: a shove', async () => {
    const shove = async (race: Race, faces: number[], extra: Json = {}): Promise<Json> => {
      const fight = await fightOf(race, ['@A....'], { className: 'Fighter' });
      // A check rolls with Math.random itself, not with lib/rng.
      const queue = faces.map((face) => (face - 0.5) / 20);
      spyOn(Math, 'random').mockImplementation(() =>
        /combat-check-service\.ts/.test(new Error().stack ?? '') ? (queue.shift() ?? 0.5) : 0.5,
      );
      return ok(
        await fights.intent(fight, {
          type: 'check',
          checkKind: 'shove',
          shoveOutcome: 'prone',
          targetId: fight.ids.A,
          ...extra,
        }),
      );
    };
    const line = async (...cast: Parameters<typeof shove>): Promise<string> =>
      (await shove(...cast)).engineLine;
    expect(await line(HUMAN, [1, 10])).toStartWith('Shove: 1 (nat 1+0) vs ');
    expect(await line(HALFLING, [1, 18, 10])).toStartWith(
      `Shove: 18 (nat 18+0) (${LUCKY_WORDS}) vs `,
    );
    // The second 1 stands, and a die that the player rolled himself stays.
    expect(await line(HALFLING, [1, 1, 10])).toStartWith(`Shove: 1 (nat 1+0) (${LUCKY_WORDS}) vs `);
    expect(await line(HALFLING, [18, 10], { d20: 1 })).toStartWith('Shove: 1 (nat 1+0) vs ');
  });

  test('Lucky on the check to break free of Entangle', async () => {
    const free = async (race: Race, extra: Json = {}): Promise<Json> => {
      const fight = await fightOf(race, ['@....A', '......'], {
        className: 'Druid',
        prepared: ['entangle'],
      });
      dice(d20(2), d20(2));
      expect((await fights.castArea(fight, 'entangle', { x: 0, y: 0 })).status).toBe(200);
      expect(await fights.conditions(fight, '@')).toEqual(['Restrained']);
      await fights.patchSeat(fight, '@', { actionUsed: false });
      dice(d20(1), d20(18));
      return ok(await fights.intent(fight, { type: 'check', checkKind: 'escape', ...extra }));
    };
    expect(await free(HUMAN)).toMatchObject({ success: false });
    const lucky = await free(HALFLING);
    expect(lucky).toMatchObject({ success: true });
    expect(JSON.stringify(lucky)).toContain(LUCKY_WORDS);
    expect(await free(HALFLING, { d20: 1 })).toMatchObject({ success: false });
  });

  // ---- Savage Attacks ----

  const ORC: Race = ['Half-Orc', null];
  test.each<[string, Race, string, Json, string | null, boolean]>([
    ['a Half-Orc, one die', ORC, 'Longsword', {}, '3d8', true],
    ['a Half-Orc, two dice', ORC, 'Greatsword', {}, '5d6', true],
    ['a Human', HUMAN, 'Longsword', {}, '2d8', false],
    ['no critical hit', ORC, 'Longsword', { d20: 18 }, '1d8', false],
    ['a bow', ORC, 'Shortbow', {}, '2d6', false],
    ['no weapon', ORC, 'unarmed-strike', {}, null, false],
  ])('Savage Attacks: %s', async (_n, race, weapon, extra, rolledDice, says) => {
    const fight = await fightOf(race, ['@A....'], { className: 'Fighter' });
    const weaponId = weapon === 'unarmed-strike' ? weapon : await give(fight, weapon);
    if (weapon === 'Shortbow') {
      await realDb().insert(inventoryItems).values({
        characterId: fight.characterId,
        name: 'Arrows',
        itemType: 'ammunition',
        quantity: 20,
      });
    }
    dice();
    const result = await strike(fight, weaponId, { d20: 20, ...extra });
    expect(result.hit).toBe(true);
    if (rolledDice) {
      expect(result.damageRolls[0].dice).toBe(rolledDice);
      expect(result.damageRolls[0].faces).toHaveLength(Number(rolledDice.split('d')[0]));
    } else {
      expect(result.finalDamage).toBe(1);
    }
    expect(/Savage Attacks/.test(result.featureLine ?? '')).toBe(says);
  });

  test('Savage Attacks: a thrown handaxe is a ranged attack', async () => {
    const fight = await fightOf(ORC, ['@...A.'], { className: 'Fighter' });
    const axe = await give(fight, 'Handaxe');
    dice();
    const result = await strike(fight, axe, { d20: 20, d20Rolls: [20, 20] });
    expect(result.damageRolls[0].dice).toBe('2d6');
    expect(result.featureLine).toBeUndefined();
  });

  // ---- Spells of #2271 ----

  test.each<[string, Race, boolean]>([
    ['a High Elf', ['High Elf', null], false],
    ['a Drow', ['Elf', 'Drow (Dark Elf)'], false],
    ['capitals', ['ELF', 'wood-elf'], false],
    ['a Half-Elf', ['Half-Elf', null], false],
    ['a Halfling', HALFLING, true],
    ['a race that the game does not know', ['Selfish Moth', null], true],
  ])('Sleep and %s', async (_n, race, sleeps) => {
    const fight = await fightOf(race, ['@.....A'], {
      className: 'Wizard',
      prepared: ['sleep'],
      known: ['sleep'],
      heroHp: 5,
    });
    dice();
    expect((await fights.castArea(fight, 'sleep', { x: 0, y: 0 })).status).toBe(200);
    expect(await fights.marks(fight, '@')).toEqual(sleeps ? ['Asleep'] : []);
  });

  test.each<[string, Race, string | undefined]>([
    ['a Duergar', ['Dwarf', 'Duergar'], 'advantage: Duergar Resilience, rolled 17 and 2'],
    ['a Satyr', ['Satyr', null], 'advantage: Magic Resistance, rolled 17 and 2'],
    // Strength is not one of the three abilities of Gnome Cunning.
    ['a Gnome', ['Gnome', 'Rock Gnome'], undefined],
    ['a Human', HUMAN, undefined],
  ])('Entangle and %s', async (_n, race, words) => {
    const fight = await fightOf(race, ['@....A', '......'], {
      className: 'Druid',
      prepared: ['entangle'],
    });
    dice(d20(2), d20(17));
    const { status, json } = await fights.castArea(fight, 'entangle', { x: 0, y: 0 });
    expect(status, JSON.stringify(json)).toBe(200);
    expect(json.result.results[0].saveFeatures).toBe(words);
    expect(await fights.conditions(fight, '@')).toEqual(words ? [] : ['Restrained']);
  });

  test.each<[string, Race, string | undefined]>([
    ['a Gnome', ['Gnome', null], 'advantage: Gnome Cunning, rolled 17 and 2'],
    ['a Duergar', ['Dwarf', 'Duergar'], 'advantage: Duergar Resilience, rolled 17 and 2'],
    // Hold Person paralyzes. It does not charm, so Fey Ancestry says nothing.
    ['an Elf', ['Elf', 'High Elf'], undefined],
    ['a Halfling', HALFLING, undefined],
  ])('Hold Person on a friend who is %s', async (_n, race, words) => {
    const fight = await fights.seedFight(['@..b.A']);
    const [{ campaignId }] = await realDb()
      .select({ campaignId: characters.campaignId })
      .from(characters)
      .where(eq(characters.id, fight.characterId));
    const [{ id: characterId }] = await realDb()
      .insert(characters)
      .values({ userId, campaignId, name: 'Bram', class: 'Fighter', level: 1 })
      .returning({ id: characters.id });
    try {
      await isOf(characterId, race);
      await fights.patchSeat(fight, 'b', { characterId });
      dice(d20(2), d20(17));
      const [result] = ok(await fights.cast(fight, 'hold-person', 'b', { slotLevel: 2 })).results;
      expect(result.saveFeatures).toBe(words);
      expect(result.saved).toBe(!!words);
    } finally {
      await realDb().delete(characters).where(eq(characters.id, characterId));
    }
  });
});
