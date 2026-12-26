/**
 * #2271 (groups D and E): spells that hold, blind, weaken, command or shield a named creature, through
 * the real intent route against a real database. SRD 5.1, 2014.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL — see services/__tests__/fixtures/real-db.ts.
 */
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';
import { eq } from 'drizzle-orm';

import { d20, dice, effectFights, type Json } from './fixtures/effect-fight.js';
import { characters } from '../../../../../db/schema/index';
import { commandSpellIntentBody } from '../../../../../shared/test-fixtures/effect-spell-intent';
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

const USER_PREFIX = 'effect-spells-user-';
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

describeWithDb('effect spells on named creatures (#2271)', () => {
  const app = hasRealDb
    ? createRequestPipelineApp().use(tacticalMapRoutes).use(combatRoutes)
    : (null as never);
  const fights = effectFights(app, userId);
  type Fight = Awaited<ReturnType<typeof fights.seedFight>>;

  const resultsOf = (answer: { status: number; json: Json }): Json[] => {
    expect(answer.status, JSON.stringify(answer.json)).toBe(200);
    return answer.json.result.results;
  };
  /** Refused with these words, and the turn is as it was: no slot, no action, no effect. */
  const expectFree = async (fight: Fight, answer: { status: number; json: Json }, why: string) => {
    expect(answer.status, JSON.stringify(answer.json)).toBe(422);
    expect(JSON.stringify(answer.json)).toContain(why);
    expect((await fights.usedSlots(fight)).every((used) => used === 0)).toBe(true);
    expect(await fights.seat(fight, '@')).toMatchObject({
      actionUsed: false,
      bonusActionUsed: false,
    });
    expect(await fights.concentration(fight)).toBeNull();
  };

  afterEach(() => mock.restore());
  afterAll(async () => {
    if (!hasRealDb) return;
    await fights.cleanUp();
    await closeRealDb();
  });

  describe('Hold Person', () => {
    test('a failed WIS save paralyzes: numbers, slot, concentration, mark, line, fact', async () => {
      const fight = await fights.seedFight(['@..A..']);
      dice(d20(9));
      const [held] = resultsOf(await fights.cast(fight, 'hold-person', 'A', { slotLevel: 2 }));
      // Level 5, WIS 16: DC 8 + 3 + 3. A bandit has WIS 10.
      expect(held).toMatchObject({
        saveAbility: 'wisdom',
        saveRoll: 9,
        saveDC: 14,
        saved: false,
        finalDamage: 0,
        spellNote: 'A is held. It cannot move or act.',
      });
      expect(await fights.conditions(fight, 'A')).toEqual(['Paralyzed']);
      expect(await fights.marks(fight, 'A')).toEqual(['Held']);
      expect(await fights.usedSlots(fight)).toEqual([0, 1, 0]);
      expect(await fights.concentration(fight)).toBe('hold-person');
      expect((await fights.token(fight, 'A')).movementRemaining).toBe(0);
      expect(await fights.transcript(fight)).toContain(
        '⚙️ Engine: Adda cast hold-person at A — WIS save 9 vs DC 14 — FAIL. A is held. It cannot move or act.'.replace(
          'hold-person',
          'Hold Person',
        ),
      );
      expect(await fights.facts(fight)).toContain('A is held. It cannot move or act.');
    });

    test('a save leaves nothing, not even the concentration', async () => {
      const fight = await fights.seedFight(['@..A..']);
      dice(d20(14));
      const [saved] = resultsOf(await fights.cast(fight, 'hold-person', 'A', { slotLevel: 2 }));
      expect(saved).toMatchObject({ saveRoll: 14, saved: true });
      expect(saved!.spellNote).toBeUndefined();
      expect(await fights.conditions(fight, 'A')).toEqual([]);
      expect(await fights.concentration(fight)).toBeNull();
      expect(await fights.usedSlots(fight)).toEqual([0, 1, 0]);
    });

    test('the held creature loses its turn and saves again at the end of it', async () => {
      const fight = await fights.seedFight(['@A....']);
      dice(d20(2), d20(13), d20(14));
      await fights.cast(fight, 'hold-person', 'A', { slotLevel: 2 });
      await fights.endTurn(fight);
      // It stands beside the hero and does not strike.
      expect((await fights.seat(fight, '@')).status.currentHp).toBe(40);
      let told = await fights.transcript(fight);
      expect(told).toContain('A is held and cannot act.');
      expect(told).toContain(
        'A makes a new WIS save against Hold Person: 13 vs DC 14 — FAIL. A is still held.',
      );
      expect(await fights.conditions(fight, 'A')).toEqual(['Paralyzed']);

      await fights.endTurn(fight);
      told = await fights.transcript(fight);
      expect(told).toContain('14 vs DC 14 — PASS. A is no longer held.');
      expect(await fights.conditions(fight, 'A')).toEqual([]);
      expect(await fights.marks(fight, 'A')).toEqual([]);
      // Nobody is left to hold.
      expect(await fights.concentration(fight)).toBeNull();

      // Free again: it strikes on its next turn.
      dice(d20(19));
      await fights.endTurn(fight);
      expect((await fights.seat(fight, '@')).status.currentHp).toBeLessThan(40);
    });

    test('attacks on it have advantage, and a hit from beside it is critical', async () => {
      const fight = await fights.seedFight(['@A....'], {
        prepared: ['hold-person', 'guiding-bolt'],
      });
      dice(d20(2));
      await fights.cast(fight, 'hold-person', 'A', { slotLevel: 2 });
      await fights.patchSeat(fight, '@', { actionUsed: false });
      const asked = await fights.intent(
        fight,
        { type: 'attack', targetId: fight.ids.A },
        'propose',
      );
      expect(asked.json.proposal).toMatchObject({
        advantage: true,
        advantageSources: ['target is paralyzed'],
      });
      dice(d20(4), d20(15));
      const hit = await fights.intent(fight, { type: 'attack', targetId: fight.ids.A });
      expect(hit.json.result).toMatchObject({
        hit: true,
        isCritical: true,
        autoCritReason: 'paralyzed',
      });
    });

    test('it fails a DEX save without a look at the die', async () => {
      const fight = await fights.seedFight(['@A....']);
      dice(d20(2));
      await fights.cast(fight, 'hold-person', 'A', { slotLevel: 2 });
      await fights.patchSeat(fight, '@', { actionUsed: false });
      dice(d20(20));
      const [burnt] = resultsOf(await fights.cast(fight, 'sacred-flame', 'A', { slotLevel: null }));
      expect(burnt).toMatchObject({
        saveRoll: 20,
        saved: false,
        saveConditions: 'fails: paralyzed',
      });
    });

    test('only humanoids, only in reach and in sight: refused at no cost', async () => {
      const fight = await fights.seedFight(['@.W.Z.#B', `${'.'.repeat(8)}`], {
        foes: { W: { ref: 'srd:wolf' }, Z: { ref: 'srd:zombie' }, B: {} },
      });
      const cast = (glyphs: string, extra: Json = {}) =>
        fights.cast(fight, 'hold-person', glyphs, { slotLevel: 2, ...extra });
      await expectFree(fight, await cast('W'), 'it does nothing to W: it works only on a humanoid');
      await expectFree(fight, await cast('Z'), 'it works only on a humanoid');
      await expectFree(fight, await cast('B'), 'you cannot see B');
      await expectFree(fight, await cast('@'), 'you cannot cast it on yourself');
      const far = await fights.seedFight([`@${'.'.repeat(13)}A`]);
      await expectFree(
        far,
        await fights.cast(far, 'hold-person', 'A', { slotLevel: 2 }),
        'out of its 60-foot reach',
      );
    });

    test('a higher slot takes one more, within 30 feet of each other', async () => {
      const fight = await fights.seedFight(['@..A..B......C']);
      await expectFree(
        fight,
        await fights.cast(fight, 'hold-person', 'AB', { slotLevel: 2 }),
        'at most one creature',
      );
      await expectFree(
        fight,
        await fights.cast(fight, 'hold-person', 'AC', { slotLevel: 3 }),
        'out of its 60-foot reach',
      );
      dice(d20(3), d20(18));
      const both = resultsOf(await fights.cast(fight, 'hold-person', 'AB', { slotLevel: 3 }));
      expect(both.map(({ saved }) => saved)).toEqual([false, true]);
      expect(await fights.usedSlots(fight)).toEqual([0, 0, 1]);
      expect(await fights.conditions(fight, 'A')).toEqual(['Paralyzed']);
      expect(await fights.conditions(fight, 'B')).toEqual([]);
      const apart = await fights.seedFight(['A...@....B']);
      await expectFree(
        apart,
        await fights.cast(apart, 'hold-person', 'AB', { slotLevel: 3 }),
        'within 30 feet of each other',
      );
    });

    test('damage that breaks the concentration frees the creature', async () => {
      const fight = await fights.seedFight(['@BA...']);
      dice(d20(2));
      await fights.cast(fight, 'hold-person', 'A', { slotLevel: 2 });
      // B hits (15 + 3), 1d4 = 2 and 1; the CON save of 10 fails with a 5.
      dice(d20(15), [2, 4], d20(5));
      await fights.endTurn(fight);
      expect((await fights.seat(fight, '@')).status.currentHp).toBe(37);
      expect(await fights.concentration(fight)).toBeNull();
      expect(await fights.conditions(fight, 'A')).toEqual([]);
      expect(await fights.transcript(fight)).toContain(
        'Adda no longer concentrates on Hold Person. A is no longer held.',
      );
    });

    test('a hero at 0 hit points holds nobody', async () => {
      const fight = await fights.seedFight(['@BA...'], { heroHp: 2 });
      dice(d20(2));
      await fights.cast(fight, 'hold-person', 'A', { slotLevel: 2 });
      dice(d20(15), [4, 4]);
      await fights.endTurn(fight);
      expect((await fights.seat(fight, '@')).status.currentHp).toBe(0);
      expect(await fights.conditions(fight, 'A')).toEqual([]);
    });

    test('a second spell with concentration ends the first', async () => {
      const fight = await fights.seedFight(['@..A.B']);
      dice(d20(2));
      await fights.cast(fight, 'hold-person', 'A', { slotLevel: 2 });
      dice(d20(2));
      await fights.endTurn(fight);
      expect(await fights.conditions(fight, 'A')).toEqual(['Paralyzed']);
      await fights.cast(fight, 'shield-of-faith', '@', { slotLevel: 1 });
      expect(await fights.conditions(fight, 'A')).toEqual([]);
      expect(await fights.concentration(fight)).toBe('shield-of-faith');
      expect(await fights.marks(fight, '@')).toEqual(['Shield of Faith']);
    });

    test('it ends after a minute, at the start of the caster turn', async () => {
      const fight = await fights.seedFight(['@..A..']);
      dice(d20(2), ...Array.from({ length: 10 }, () => d20(3)));
      await fights.cast(fight, 'hold-person', 'A', { slotLevel: 2 });
      for (let round = 1; round < 10; round += 1) await fights.endTurn(fight);
      expect(await fights.conditions(fight, 'A')).toEqual(['Paralyzed']);
      await fights.endTurn(fight);
      expect(await fights.conditions(fight, 'A')).toEqual([]);
      expect(await fights.concentration(fight)).toBeNull();
    }, 30_000);
  });

  describe('Blindness/Deafness', () => {
    test('blinds without concentration; the blind creature strikes with disadvantage', async () => {
      const fight = await fights.seedFight(['@A....']);
      dice(d20(5));
      const [blind] = resultsOf(
        await fights.cast(fight, 'blindness-deafness', 'A', { slotLevel: 2 }),
      );
      // A bandit has CON 12.
      expect(blind).toMatchObject({ saveAbility: 'constitution', saveRoll: 6, saveDC: 14 });
      expect(await fights.conditions(fight, 'A')).toEqual(['Blinded']);
      expect(await fights.concentration(fight)).toBeNull();
      // Two dice, the lower one counts: 3 + 3 misses AC 15. Then the save: 13 + 1.
      dice(d20(18), d20(3), d20(13));
      await fights.endTurn(fight);
      expect((await fights.seat(fight, '@')).status.currentHp).toBe(40);
      const told = await fights.transcript(fight);
      expect(told).toContain('disadvantage, kept 3');
      expect(told).toContain('14 vs DC 14 — PASS. A can see again.');
      expect(await fights.conditions(fight, 'A')).toEqual([]);
    });

    test('a creature with no eyes is immune: refused at no cost', async () => {
      const fight = await fights.seedFight(['@..J..'], { foes: { J: { ref: 'srd:gray-ooze' } } });
      await expectFree(
        fight,
        await fights.cast(fight, 'blindness-deafness', 'J', { slotLevel: 2 }),
        'the creature is immune to being blinded',
      );
    });
  });

  describe('Bane', () => {
    test('takes a d4 off the attack rolls and the saves of up to three', async () => {
      const fight = await fights.seedFight(['@A.B.C', '....D.']);
      await expectFree(
        fight,
        await fights.cast(fight, 'bane', 'ABCD', { slotLevel: 1 }),
        'at most 3 creatures',
      );
      dice(d20(3), d20(3), d20(20));
      const cast = resultsOf(await fights.cast(fight, 'bane', 'ABC', { slotLevel: 1 }));
      expect(cast.map(({ saved }) => saved)).toEqual([false, false, true]);
      expect(await fights.marks(fight, 'A')).toEqual(['Bane']);
      expect(await fights.marks(fight, 'C')).toEqual([]);
      // A Bane die on a later save: 15 - 2 is under the DC of 14.
      await fights.patchSeat(fight, '@', { actionUsed: false });
      dice([2, 4], d20(14));
      const [burnt] = resultsOf(await fights.cast(fight, 'sacred-flame', 'A', { slotLevel: null }));
      expect(burnt).toMatchObject({ saved: false, saveConditions: '-2 Bane' });
      // A strikes: 13 + 3 is a hit on AC 15, and 4 less is not.
      dice(d20(13), [4, 4]);
      await fights.endTurn(fight);
      expect(await fights.transcript(fight)).toContain('rolled 13 + 3 - 4 Bane = 12 vs AC 15');
    });
  });

  describe('Shield of Faith', () => {
    test('a bonus action, +2 AC for a friend, for as long as the concentration holds', async () => {
      const fight = await fights.seedFight(['@A.b..']);
      await expectFree(
        fight,
        await fights.cast(fight, 'shield-of-faith', 'A', { slotLevel: 1 }),
        'it helps, and A is a foe',
      );
      const [cast] = resultsOf(await fights.cast(fight, 'shield-of-faith', '@', { slotLevel: 1 }));
      expect(cast!.spellNote).toBe('Adda has +2 AC from Shield of Faith.');
      expect(await fights.seat(fight, '@')).toMatchObject({
        actionUsed: false,
        bonusActionUsed: true,
        armorClass: 17,
      });
      expect(await fights.transcript(fight)).toContain(
        '⚙️ Engine: Adda casts Shield of Faith. Adda has +2 AC from Shield of Faith.',
      );
      // 13 + 3 hits AC 15. It misses 17.
      dice(d20(13));
      await fights.endTurn(fight);
      expect(await fights.transcript(fight)).toContain('= 16 vs AC 17');
      expect((await fights.seat(fight, '@')).status.currentHp).toBe(40);
    });
  });

  describe('Command', () => {
    const command = (fight: Fight, glyphs: string, spellOption?: string) =>
      fights.cast(fight, 'command', glyphs, {
        slotLevel: 1,
        ...(spellOption ? { spellOption } : {}),
      });

    test('halt: the creature does nothing on its next turn, and acts again after it', async () => {
      const fight = await fights.seedFight(['@A....']);
      dice(d20(3));
      const [cast] = resultsOf(await command(fight, 'A', 'halt'));
      expect(cast!.spellNote).toBe('A hears "Halt" and must obey on its next turn.');
      expect(await fights.marks(fight, 'A')).toEqual(['Must halt']);
      await fights.endTurn(fight);
      expect(await fights.transcript(fight)).toContain(
        'A obeys and halts. It does not move or act.',
      );
      expect((await fights.seat(fight, '@')).status.currentHp).toBe(40);
      expect(await fights.marks(fight, 'A')).toEqual([]);
      dice(d20(19));
      await fights.endTurn(fight);
      expect((await fights.seat(fight, '@')).status.currentHp).toBeLessThan(40);
    });

    test('grovel: prone, easy to hit from beside and hard from afar, up again with half its speed', async () => {
      const fight = await fights.seedFight(['@A......']);
      dice(d20(3));
      await command(fight, 'A', 'grovel');
      await fights.endTurn(fight);
      expect(await fights.conditions(fight, 'A')).toEqual(['Prone']);
      const asked = await fights.intent(
        fight,
        { type: 'attack', targetId: fight.ids.A },
        'propose',
      );
      expect(asked.json.proposal.advantageSources).toContain('target is prone');
      dice(d20(2));
      await fights.endTurn(fight);
      expect(await fights.conditions(fight, 'A')).toEqual([]);
      expect(await fights.transcript(fight)).toContain('A spends half its movement to stand up.');
      expect((await fights.token(fight, 'A')).movementRemaining).toBe(15);
    });

    test('flee: it runs as far as a Dash takes it', async () => {
      const fight = await fights.seedFight([`@A${'.'.repeat(16)}`]);
      dice(d20(3));
      await command(fight, 'A', 'flee');
      await fights.endTurn(fight);
      const { x } = await fights.token(fight, 'A');
      expect(x).toBe(13);
      expect(await fights.transcript(fight)).toContain(
        'A obeys and runs away. It is now 65 feet from Adda.',
      );
      expect((await fights.seat(fight, '@')).status.currentHp).toBe(40);
    });

    test('not the undead, not a wolf, not without a word', async () => {
      const fight = await fights.seedFight(['@.W.Z.A'], {
        foes: { W: { ref: 'srd:wolf' }, Z: { ref: 'srd:zombie' }, A: { ref: 'srd:goblin' } },
      });
      await expectFree(fight, await command(fight, 'Z', 'halt'), 'it does nothing to undead');
      await expectFree(
        fight,
        await command(fight, 'W', 'halt'),
        'does not understand your language',
      );
      await expectFree(fight, await command(fight, 'A'), 'say the word: Halt, Grovel or Flee');
      await expectFree(fight, await command(fight, 'A', 'die'), 'say the word');
      dice(d20(3));
      expect((await command(fight, 'A', 'halt')).status).toBe(200);
    });
  });

  test('Magic Resistance gives advantage on the save', async () => {
    const fight = await fights.seedFight(['@..D..'], {
      foes: { D: { ref: 'srd:drow', type: 'humanoid' } },
    });
    const mage = await fights.seedFight(['@..M..'], { foes: { M: { ref: 'srd:archmage' } } });
    dice(d20(2), d20(17));
    const [plain] = resultsOf(await fights.cast(fight, 'hold-person', 'D', { slotLevel: 2 }));
    expect(plain!.saveFeatures).toBeUndefined();
    dice(d20(2), d20(17));
    const [resisted] = resultsOf(await fights.cast(mage, 'hold-person', 'M', { slotLevel: 2 }));
    // WIS save +6 is printed on the archmage.
    expect(resisted).toMatchObject({
      saveRoll: 23,
      saveFeatures: 'advantage: Magic Resistance, rolled 17 and 2',
    });
  });

  test('not prepared, not known, no slot left: refused at no cost', async () => {
    const fight = await fights.seedFight(['@..A..'], { slots: [0, 0, 0] });
    const none = await fights.cast(fight, 'hold-person', 'A', { slotLevel: 2 });
    await expectFree(fight, none, 'No available level 2 spell slots');
    const other = await fights.seedFight(['@..A..'], { prepared: ['bless'] });
    await expectFree(
      other,
      await fights.cast(other, 'hold-person', 'A', { slotLevel: 2 }),
      'is not on Adda',
    );
    const wizard = await fights.seedFight(['@..A..'], {
      className: 'Wizard',
      prepared: ['shield'],
      known: ['shield', 'hold-person'],
    });
    await expectFree(
      wizard,
      await fights.cast(wizard, 'hold-person', 'A', { slotLevel: 2 }),
      'prepared',
    );
  });

  test('a foe cannot cast one, and a sent id twice casts once', async () => {
    const fight = await fights.seedFight(['@..A..']);
    const actionId = crypto.randomUUID();
    dice(d20(2), d20(2));
    await fights.cast(fight, 'hold-person', 'A', { slotLevel: 2, actionId });
    await fights.cast(fight, 'hold-person', 'A', { slotLevel: 2, actionId });
    expect(await fights.usedSlots(fight)).toEqual([0, 1, 0]);
    expect(await fights.conditions(fight, 'A')).toEqual(['Paralyzed']);
  });

  test('the end of the fight ends the spells, and the next fight starts clean', async () => {
    const fight = await fights.seedFight(['@A....'], { foes: { A: { ref: 'srd:bandit', hp: 1 } } });
    dice(d20(2));
    await fights.cast(fight, 'hold-person', 'A', { slotLevel: 2 });
    await fights.patchSeat(fight, '@', { actionUsed: false });
    dice(d20(15), d20(15));
    const kill = await fights.intent(fight, { type: 'attack', targetId: fight.ids.A });
    expect(kill.json.result).toMatchObject({ combatEnded: true });
    expect(await fights.concentration(fight)).toBeNull();
    const next = await fights.seatFight(['@A....'], {}, { ...fight, heroHp: 40 });
    expect(await fights.marks(next, 'A')).toEqual([]);
    expect(await fights.conditions(next, 'A')).toEqual([]);
    dice(d20(2));
    expect((await fights.cast(next, 'hold-person', 'A', { slotLevel: 2 })).status).toBe(200);
    expect(await fights.marks(next, 'A')).toEqual(['Held']);
  });

  test('the Cast menu: friends, groups, and a row for each word', async () => {
    const fight = await fights.seedFight(['@A.bBW..', '........'], {
      foes: { A: {}, B: {}, W: { ref: 'srd:wolf' } },
    });
    const rows = (await fights.legal(fight)).filter(({ type }) => type === 'spell');
    const row = (label: string) => rows.find((each) => each.label === label);
    // A wolf is no humanoid and knows no Common.
    expect(row('Cast Hold Person')?.targetIds).toEqual([fight.ids.A, fight.ids.B]);
    expect(row('Cast Bane: A, B, W')?.groupTargetIds).toEqual([
      fight.ids.A,
      fight.ids.B,
      fight.ids.W,
    ]);
    expect(row('Cast Shield of Faith')?.targetIds).toEqual([fight.ids['@'], fight.ids.b]);
    for (const [label, option] of [
      ['Cast Command (Halt)', 'halt'],
      ['Cast Command (Grovel)', 'grovel'],
      ['Cast Command (Flee)', 'flee'],
    ]) {
      expect(row(label!)).toMatchObject({
        spellOption: option,
        targetIds: [fight.ids.A, fight.ids.B],
      });
    }
    // Bless is typed: it has no row of its own yet.
    expect(rows.filter(({ narrated }) => narrated).map(({ label }) => label)).toEqual(['Bless']);
  });

  test('the exact body of the Command row is taken by the route', async () => {
    const fight = await fights.seedFight(['@..A..']);
    dice(d20(2));
    const body = commandSpellIntentBody({
      actorId: fight.ids['@']!,
      targetId: fight.ids.A!,
      actionId: crypto.randomUUID(),
      dmStartedAt: Date.now(),
    });
    const answer = await fights.send('POST', `/v1/combat/${fight.encounterId}/intent`, body);
    expect(answer.status, JSON.stringify(answer.json)).toBe(200);
    expect(await fights.marks(fight, 'A')).toEqual(['Must halt']);
  });

  test('a companion who is held cannot act either', async () => {
    const fight = await fights.seedFight(['@..A..']);
    dice(d20(2));
    await fights.cast(fight, 'hold-person', 'A', { slotLevel: 2 });
    const answer = await fights.send('POST', `/v1/combat/${fight.encounterId}/intent`, {
      source: 'dm',
      intent: { type: 'attack', actorId: fight.ids.A, targetId: fight.ids['@'] },
    });
    expect(answer.status).toBe(422);
  });

  test('five hostile inputs', async () => {
    const fight = await fights.seedFight(['@..A.B']);
    const cast = (body: Json) => fights.cast(fight, 'hold-person', 'A', { slotLevel: 2, ...body });
    expect((await cast({ targetIds: [] })).status).toBe(422);
    await expectFree(
      fight,
      await cast({ targetIds: [fight.ids.A, fight.ids.A], slotLevel: 3 }),
      'once',
    );
    expect((await cast({ targetIds: ["A'; drop table characters; --"] })).status).toBe(404);
    expect((await cast({ slotLevel: 99 })).status).toBe(422);
    expect((await cast({ spellOption: 'x'.repeat(5000) })).status).toBe(422);
    // A list of languages that holds a pattern is read as plain words.
    await realDb()
      .update(characters)
      .set({ languages: ['(a+)+$', '', 'Common'] })
      .where(eq(characters.id, fight.characterId));
    dice(d20(2));
    expect(
      (await fights.cast(fight, 'command', 'A', { slotLevel: 1, spellOption: 'halt' })).status,
    ).toBe(200);
  });
});
