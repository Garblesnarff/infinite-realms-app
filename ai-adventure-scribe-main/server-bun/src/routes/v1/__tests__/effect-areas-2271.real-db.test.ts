/**
 * #2271 (groups D and E): Faerie Fire, Sleep and Entangle on a drawn board, through the real area route
 * against a real database. SRD 5.1, 2014.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL — see services/__tests__/fixtures/real-db.ts.
 */
import { afterAll, afterEach, expect, mock, setDefaultTimeout, test } from 'bun:test';

import { d20, dice, effectFights, type Json } from './fixtures/effect-fight.js';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
} from '../../../services/__tests__/fixtures/real-db.js';

process.env.PORT ??= '8894';
process.env.CORS_ORIGIN ??= 'http://localhost:8891';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';
process.env.NODE_ENV ??= 'test';
process.env.OPENROUTER_API_KEY ??= 'test-openrouter-key';

// A test here plays up to ten rounds.
setDefaultTimeout(30_000);
const USER_PREFIX = 'effect-areas-user-';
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

/** Five equal dice that add up to `total`. */
const pool = (each: number, count = 5): Array<[number, number]> =>
  Array.from({ length: count }, () => [each, 8]);

describeWithDb('effect spells in an area (#2271)', () => {
  const app = hasRealDb
    ? createRequestPipelineApp().use(tacticalMapRoutes).use(combatRoutes)
    : (null as never);
  const fights = effectFights(app, userId);
  type Fight = Awaited<ReturnType<typeof fights.seedFight>>;
  const druid = { className: 'Druid', prepared: ['faerie-fire', 'entangle', 'thunderwave'] };
  const wizard = {
    className: 'Wizard',
    prepared: ['sleep', 'burning-hands', 'magic-missile'],
    known: ['sleep', 'burning-hands', 'magic-missile'],
  };

  const byName = (fight: Fight, answer: { status: number; json: Json }): Record<string, Json> => {
    expect(answer.status, JSON.stringify(answer.json)).toBe(200);
    const glyphs = Object.entries(fight.ids);
    return Object.fromEntries(
      (answer.json.delta.targets as Json[]).map(({ entityId }, index) => [
        glyphs.find(([, id]) => id === entityId)![0],
        answer.json.result.results[index],
      ]),
    );
  };

  afterEach(() => mock.restore());
  afterAll(async () => {
    if (!hasRealDb) return;
    await fights.cleanUp();
    await closeRealDb();
  });

  test('Faerie Fire: who fails a DEX save glows, and attacks against it have advantage', async () => {
    const fight = await fights.seedFight(['@A.....', '..B....', '.......'], druid);
    const asked = await fights.castArea(fight, 'faerie-fire', 'B', 'propose');
    expect(asked.json).toMatchObject({ autoConfirm: false });
    expect(await fights.usedSlots(fight)).toEqual([0, 0, 0]);
    // The cube takes both bandits, and not the hero. A bandit has DEX 12.
    dice(d20(3), d20(19));
    const lit = byName(fight, await fights.castArea(fight, 'faerie-fire', 'B'));
    expect(lit.A).toMatchObject({
      saveAbility: 'dexterity',
      saveRoll: 4,
      saveDC: 14,
      saved: false,
    });
    expect(Object.keys(lit).sort()).toEqual(['A', 'B']);
    expect(lit.A!.spellNote).toBe('A glows. Attacks against it have advantage.');
    expect(await fights.marks(fight, 'A')).toEqual(['Outlined']);
    expect(await fights.marks(fight, 'B')).toEqual([]);
    expect(await fights.concentration(fight)).toBe('faerie-fire');
    await fights.patchSeat(fight, '@', { actionUsed: false });
    const at = async (glyph: string) =>
      (await fights.intent(fight, { type: 'attack', targetId: fight.ids[glyph] }, 'propose')).json
        .proposal;
    expect(await at('A')).toMatchObject({ advantage: true, advantageSources: ['Faerie Fire'] });
  });

  test('Sleep: the weakest first while the hit points last, no save, not the undead', async () => {
    const foes = {
      A: { hp: 5 },
      B: { hp: 12 },
      C: { hp: 9 },
      Z: { ref: 'srd:zombie', hp: 1 },
      E: { hp: 3 },
    };
    const fight = await fights.seedFight(['@........A.BCZ', '..............', '.........E....'], {
      ...wizard,
      foes,
    });
    // 5d8 = 20: 3 + 5 + 9 = 17, and 12 does not fit in 3.
    dice(...pool(4));
    const cast = byName(fight, await fights.castArea(fight, 'sleep', 'B'));
    expect(cast.E!.spellNote).toContain('E falls asleep.');
    expect(cast.A!.spellNote).toContain('It can reach 20 hit points of creatures. A falls asleep.');
    expect(cast.C!.spellNote).toContain('C falls asleep.');
    expect(cast.B!.spellNote).toBe('B stays awake.');
    expect(cast.Z!.spellNote).toBe('Z is not affected: it does nothing to undead.');
    expect(cast.A!.saveRoll).toBeUndefined();
    expect(await fights.conditions(fight, 'A')).toEqual(['Prone', 'Unconscious']);
    expect(await fights.marks(fight, 'A')).toEqual(['Asleep']);
    expect(await fights.concentration(fight)).toBeNull();
    expect(await fights.usedSlots(fight)).toEqual([1, 0, 0]);
  });

  test('a sleeper loses its turn, damage wakes it, and it stands up on its turn', async () => {
    const fight = await fights.seedFight(['@A......', '........'], {
      ...wizard,
      foes: { A: { hp: 20 } },
    });
    dice(...pool(4));
    // The point stands 25 feet away, so the hero is outside.
    byName(fight, await fights.castArea(fight, 'sleep', { x: 5, y: 0 }));
    await fights.endTurn(fight);
    expect(await fights.transcript(fight)).toContain('A is asleep and cannot act.');
    expect((await fights.seat(fight, '@')).status.currentHp).toBe(40);
    // Critical from beside it: unconscious.
    dice(d20(12), d20(13), [1, 4], [1, 4]);
    const hit = await fights.intent(fight, { type: 'attack', targetId: fight.ids.A });
    expect(hit.json.result).toMatchObject({ hit: true, isCritical: true });
    expect(await fights.conditions(fight, 'A')).toEqual(['Prone']);
    expect(await fights.marks(fight, 'A')).toEqual([]);
    expect(hit.json.result.featureLine).toContain('A wakes up.');
    dice(d20(2));
    await fights.endTurn(fight);
    expect(await fights.conditions(fight, 'A')).toEqual([]);
    expect(await fights.transcript(fight)).toContain('A spends half its movement to stand up.');
  });

  test('a higher slot rolls 2d8 more; an elf does not sleep; a sleeping hero can only end the turn', async () => {
    const elf = await fights.seedFight(['@A......'], {
      ...wizard,
      race: 'High Elf',
      foes: { A: { hp: 28 } },
    });
    dice(...pool(4, 7));
    const cast = byName(elf, await fights.castArea(elf, 'sleep', 'A', 'resolve', { slotLevel: 2 }));
    expect(cast['@']!.spellNote).toContain('magic does not put an elf to sleep');
    expect(cast.A!.spellNote).toContain('A falls asleep.');
    expect(await fights.usedSlots(elf)).toEqual([0, 1, 0]);

    const human = await fights.seedFight(['@A......'], {
      ...wizard,
      heroHp: 10,
      foes: { A: { hp: 60 } },
    });
    dice(...pool(4));
    byName(human, await fights.castArea(human, 'sleep', 'A'));
    expect(await fights.marks(human, '@')).toEqual(['Asleep']);
    expect((await fights.legal(human)).map(({ type }) => type)).toEqual(['end_turn']);
    const act = await fights.intent(human, { type: 'dash' });
    expect(act.status).toBe(422);
    expect(JSON.stringify(act.json)).toContain('Adda is asleep and cannot act');
    expect((await fights.intent(human, { type: 'move', x: 0, y: 0 })).status).toBe(422);
  });

  test('Sleep ends after ten rounds', async () => {
    const fight = await fights.seedFight(['@.......A'], { ...wizard, foes: { A: { hp: 5 } } });
    dice(...pool(4));
    byName(fight, await fights.castArea(fight, 'sleep', 'A'));
    for (let round = 1; round < 10; round += 1) await fights.endTurn(fight);
    expect(await fights.marks(fight, 'A')).toEqual(['Asleep']);
    await fights.endTurn(fight);
    expect(await fights.marks(fight, 'A')).toEqual([]);
    expect(await fights.transcript(fight)).toContain('A wakes up.');
  });

  test('Entangle: a STR save or restrained, slow ground, and a check to break free', async () => {
    const fight = await fights.seedFight(['@.....A...', '........B.', '..........'], druid);
    dice(d20(2), d20(19));
    const caught = byName(fight, await fights.castArea(fight, 'entangle', 'A'));
    // A bandit has STR 11.
    expect(caught.A).toMatchObject({ saveAbility: 'strength', saveRoll: 2, saveDC: 14 });
    expect(caught.B).toMatchObject({ saved: true });
    expect(await fights.conditions(fight, 'A')).toEqual(['Restrained']);
    expect(await fights.concentration(fight)).toBe('entangle');
    const { spellGround } = await fights.board(fight);
    expect(spellGround).toHaveLength(1);
    expect(spellGround![0]!.cells.length).toBe(12);

    // A cannot reach the hero, so its action goes on the vines: 13 is not enough. B walks at half pace.
    dice(d20(13), d20(1));
    await fights.endTurn(fight);
    let told = await fights.transcript(fight);
    expect(told).toContain(
      'Break free: STR 13 (nat 13+0) vs DC 14 — failure, A stays caught in Entangle.',
    );
    expect((await fights.token(fight, 'A')).x).toBe(6);
    expect((await fights.token(fight, 'A')).movementRemaining).toBe(0);
    // B leaves by (7,1), (6,1), (5,1), each for 10 feet.
    expect((await fights.token(fight, 'B')).x).toBe(5);

    dice(d20(14), d20(1));
    await fights.endTurn(fight);
    told = await fights.transcript(fight);
    expect(told).toContain('success, A breaks free of Entangle.');
    expect(await fights.conditions(fight, 'A')).toEqual([]);
    // The vines stay while the hero concentrates.
    expect((await fights.board(fight)).spellGround).toHaveLength(1);
    expect(await fights.concentration(fight)).toBe('entangle');

    dice(d20(3), d20(3));
    await fights.castArea(fight, 'faerie-fire', { x: 6, y: 1 });
    expect((await fights.board(fight)).spellGround).toEqual([]);
  });

  test('a restrained foe beside the hero strikes, with disadvantage', async () => {
    const fight = await fights.seedFight(['@A....', '......'], druid);
    dice(d20(20), d20(2));
    byName(fight, await fights.castArea(fight, 'entangle', 'A'));
    dice(d20(18), d20(2));
    await fights.endTurn(fight);
    expect(await fights.transcript(fight)).toContain('disadvantage, kept 2');
  });

  test('a hero in her own vines has a button to break free, and gets her movement back', async () => {
    const fight = await fights.seedFight(['@A....', '......'], druid);
    dice(d20(2), d20(2));
    byName(fight, await fights.castArea(fight, 'entangle', 'A'));
    expect((await fights.token(fight, '@')).movementRemaining).toBe(0);
    await fights.patchSeat(fight, '@', { actionUsed: false });
    const row = (await fights.legal(fight)).find(({ checkKind }) => checkKind === 'escape');
    expect(row).toMatchObject({ type: 'check', label: 'Break free of Entangle' });
    const free = await fights.intent(fight, { type: 'check', checkKind: 'escape', d20: 14 });
    expect(free.json.result).toMatchObject({ success: true });
    expect(await fights.conditions(fight, '@')).toEqual([]);
    expect((await fights.token(fight, '@')).movementRemaining).toBe(30);
  });

  test('five hostile inputs', async () => {
    const fight = await fights.seedFight(['@..A..'], druid);
    const cast = (at: { x: number; y: number }, extra: Json = {}) =>
      fights.castArea(fight, 'entangle', at, 'resolve', extra);
    expect((await cast({ x: 99, y: 99 })).status).toBe(422);
    expect((await cast({ x: -1, y: 0 })).status).toBe(422);
    expect((await cast({ x: 3, y: 0 }, { slotLevel: 9 })).status).toBe(422);
    expect((await fights.castArea(fight, 'sleep', 'A')).status).toBe(422);
    // A list of names does not skip the board.
    const named = await fights.cast(fight, 'entangle', 'A', { slotLevel: 1 });
    expect(JSON.stringify(named.json)).toContain('takes an area');
    expect(await fights.usedSlots(fight)).toEqual([0, 0, 0]);
    expect(await fights.concentration(fight)).toBeNull();
  });
});
