import { describe, expect, it } from 'vitest';

import {
  COMBAT_SEATING_CONTEXT,
  inDialogueOrder,
  type DialogueRow,
} from '../../../shared/dialogue-order';

import { refusedPaymentsByReply } from '@/features/game-session/components/chat/message-list/refused-payments';

/** What `storeEngineRow` puts on each row of a fight. */
const FIGHT = { combatEncounterId: 'fight', actionId: 'action' };
/** `p1` is a player's row and `e1` a row of the fight; every other row is what its context says. */
const row = (id: string, sequenceNumber?: number, context?: DialogueRow['context']) => ({
  id,
  sequenceNumber,
  sender: /^p\d?$/.test(id) ? 'player' : /^s(\d|tory)$/.test(id) ? 'dm' : 'system',
  context: /^e\d$/.test(id) ? { ...FIGHT, ...context } : context,
});
const order = (rows: DialogueRow[]) => inDialogueOrder(rows).map(({ id }) => id);

describe('the order of a session (#2234)', () => {
  it('is the save order when no story is late', () => {
    expect(order([row('c', 3), row('a', 1), row('b', 2)])).toEqual(['a', 'b', 'c']);
  });

  it('puts a story after the last row that it tells', () => {
    const story = row('story', 5, { tellsThroughSequence: 3 });
    expect(order([row('p', 1), row('e1', 2), row('n1', 3), row('e2', 4), story])).toEqual([
      'p',
      'e1',
      'n1',
      'story',
      'e2',
    ]);
  });

  it('gives the same order before and after the server numbered the rows of this tab', () => {
    const live = [
      row('p1', 1),
      row('e1', 2),
      row('e2', 3),
      row('s1', undefined, { tellsThroughRowId: 'e1' }),
      row('p2'),
      row('e3', 6),
      row('s2', undefined, { tellsThroughRowId: 'p2' }),
      row('p3'),
    ];
    const saved = [
      row('p1', 1),
      row('e1', 2),
      row('s1', 4, { tellsThroughRowId: 'e1', tellsThroughSequence: 2 }),
      row('e2', 3),
      row('p2', 5),
      row('s2', 7, { tellsThroughRowId: 'p2', tellsThroughSequence: 5 }),
      row('e3', 6),
      row('p3', 8),
    ];
    expect(order(live)).toEqual(['p1', 'e1', 's1', 'e2', 'p2', 's2', 'e3', 'p3']);
    expect(order(saved)).toEqual(order(live));
  });

  it('keeps the order in which this tab added rows without a number, whatever their clock says', () => {
    expect(order([row('greeting'), row('player'), row('reply')])).toEqual([
      'greeting',
      'player',
      'reply',
    ]);
    expect(order([])).toEqual([]);
  });

  it('a row added under a story that moved up stands under all numbered rows', () => {
    const story = row('story', 9, { tellsThroughSequence: 1 });
    expect(order([row('p', 1), story, row('e', 2), row('new')])).toEqual([
      'p',
      'story',
      'e',
      'new',
    ]);
    expect(order([row('p', 1), row('e', 2), story, row('new')])).toEqual([
      'p',
      'story',
      'e',
      'new',
    ]);
  });

  it('a story that names a row this tab does not have stays where it was added', () => {
    const story = row('story', undefined, { tellsThroughRowId: 'on an older page' });
    expect(order([row('p', 7), row('e', 8), story])).toEqual(['p', 'e', 'story']);
    expect(order([row('e', 8), row('story', 9, { tellsThroughRowId: 7 }), row('p', 7)])).toEqual([
      'p',
      'e',
      'story',
    ]);
  });

  it('a paid or a refused price moves with its reply, before and after a reload', () => {
    const price = { storyReplyId: 's1' };
    const live = [
      row('p1', 1),
      row('e1', 2),
      row('p2', 3),
      row('gold', 4, price),
      row('s2', 5),
      row('s1', undefined, { tellsThroughRowId: 'e1' }),
    ];
    const right = ['p1', 'e1', 'gold', 's1', 'p2', 's2'];
    expect(order(live)).toEqual(right);
    const place = { tellsThroughRowId: 'e1', tellsThroughSequence: 2 };
    const saved = [...live.slice(0, 3), row('gold', 4, { ...price, ...place }), row('s2', 5)];
    expect(order([...saved, row('s1', 6, place)])).toEqual(right);
    // A reply that is on time, or not here yet, does not move it.
    expect(order([...live.slice(0, 5), row('s1', 6)])).toEqual([
      'p1',
      'e1',
      'p2',
      'gold',
      's2',
      's1',
    ]);
    expect(order(live.slice(0, 5))).toEqual(['p1', 'e1', 'p2', 'gold', 's2']);
  });

  it('a refusal shows on its own reply, not on the reply of the next turn (#2136)', () => {
    const list = inDialogueOrder([
      { ...row('p1', 1), sender: 'player' as const, text: 'I buy the draught.' },
      { ...row('e1', 2), sender: 'system' as const, text: '⚙️ Engine: a check.' },
      { ...row('p2', 3), sender: 'player' as const, text: 'I leave.' },
      { ...row('s2', 4), sender: 'dm' as const, text: 'Rain meets you.' },
      {
        ...row('gold', 5, { storyReplyId: 's1' }),
        sender: 'system' as const,
        text: '⚙️ Engine: Gold — Not enough gold: 10 gp needed, you have 4 gp. No gold was paid and no item changed hands.',
      },
      {
        ...row('s1', undefined, { tellsThroughRowId: 'e1' }),
        sender: 'dm' as const,
        text: 'Marta shakes her head.',
      },
    ]);
    const shown = [...refusedPaymentsByReply(list as never)].map(([reply, rows]) => [
      reply.id,
      rows.map(({ id }) => id),
    ]);
    expect(shown).toEqual([['s1', ['gold']]]);
  });

  it('puts a whole older page above a newer page (#1678)', () => {
    const page = (from: number) =>
      Array.from({ length: 5 }, (_, index) => row(`m${from + index}`, from + index));
    expect(order([...page(15), ...page(10)])).toEqual(order([...page(10), ...page(15)]));
    expect(order([...page(15), ...page(10)])[0]).toBe('m10');
  });

  it('puts an older page above the rows on the screen', () => {
    expect(order([row('c', 3), row('mine'), row('a', 1), row('b', 2)])).toEqual([
      'a',
      'b',
      'c',
      'mine',
    ]);
  });

  // Every line that the server or this tab writes for the turn that runs, with its real context.
  const LINES: Array<[string, DialogueRow['context']]> = [
    ['an equip', { kind: 'weapon_equip' }],
    ['a price', { storyReplyId: 's1' }],
    ['story XP, damage, rest, slot, inspiration, Lay on Hands', {}],
    ['Divine Smite', { kind: 'divine_smite' }],
    ['the XP or the arrows of a won fight', { combatEncounterId: 'fight' }],
    ['a proposal that ran out', { kind: 'combat_entry_expired' }],
    ['a notice or a death save of this tab', { engineCards: [{ kind: 'death_save' }] }],
    ['a row without a context', null],
  ];
  it.each(LINES)('%s before the story stays there when no newer turn began', (_name, context) => {
    const rows = [row('p1', 1), row('line', 2, context)];
    const names = { tellsThroughRowId: 'p1' };
    expect(order([...rows, row('s1', undefined, names)])).toEqual(['p1', 'line', 's1']);
    // The newer turn stops the story, and what was written after it stays below.
    const late = [...rows, row('e2', 3), row('after', 4, {}), row('s1', undefined, names)];
    expect(order(late)).toEqual(['p1', 'line', 's1', 'e2', 'after']);
  });

  it.each([
    ['the player speaks', row('p2', 2)],
    ['a creature or the hero acts', row('e2', 2)],
    ['the fight is seated', row('seats', 2, { ...COMBAT_SEATING_CONTEXT })],
    ['this tab shows the seating card', row('seats', 2, { engineCards: [{ kind: 'initiative' }] })],
  ])('a newer turn begins when %s', (_name, begins) => {
    const story = row('s1', undefined, { tellsThroughRowId: 'p1' });
    expect(order([row('p1', 1), begins, story])).toEqual(['p1', 's1', begins.id]);
  });

  it('a line that is written after the story stands below it', () => {
    const story = row('s1', undefined, { tellsThroughRowId: 'p1' });
    expect(order([row('p1', 1), story, row('line', 3, {})])).toEqual(['p1', 's1', 'line']);
  });

  it('a price above the engine row of its turn stays above it', () => {
    const rows = [row('p1', 1), row('gold', 2, { storyReplyId: 's1' }), row('e1', 3)];
    const live = [...rows, row('s1', undefined, { tellsThroughRowId: 'e1' })];
    expect(order(live)).toEqual(['p1', 'gold', 'e1', 's1']);
  });
});
