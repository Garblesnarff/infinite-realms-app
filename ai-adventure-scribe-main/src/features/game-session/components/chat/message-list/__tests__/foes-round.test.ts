import { describe, expect, it } from 'vitest';

import { foesRoundLine } from '../foes-round';

import type { ChatMessage } from '@/types/game';

const card = (kind: string, word?: string, lost?: number, side = 'enemy') => ({
  kind,
  side,
  line: 'x',
  title: 'x',
  ...(word ? { badge: { word, tone: 'grey', icon: 'dash' } } : {}),
  ...(lost ? { hp: { name: 'Marta', newHp: 9, lost } } : {}),
});
/** A row of the engine as the server saves it (`combat_npc_result`). */
const row = (actor: string, cards: unknown[], source = 'npc'): ChatMessage =>
  ({
    sender: 'system',
    text: `⚙️ Engine: ${actor} acted.`,
    context: {
      combatEngineBlocks: [{ actor, cards, lines: ['x'], round: 1, source, sequence: 0 }],
    },
  }) as unknown as ChatMessage;
const ended = (actor: string, source = 'npc') => row(actor, [], source);
const say = (sender: 'dm' | 'player', text = 'Words.') => ({ sender, text }) as ChatMessage;

describe('foesRoundLine (#2402)', () => {
  it('names every foe that acted since the player, in their order', () => {
    expect(
      foesRoundLine([
        row('Old Rat', [card('attack', 'MISS')]),
        ended('Marta', 'player'),
        row('Iron Dog', [card('move')]),
        ended('Iron Dog'),
        row('Glass Crow', [card('attack', 'MISS')]),
        row('Brass Guard', [card('attack', 'HIT', 4)]),
      ]),
    ).toBe('Foes: Iron Dog moves. Glass Crow misses. Brass Guard hits for 4.');
  });

  it('adds up the blows of one foe', () => {
    expect(
      foesRoundLine([
        row('Bear', [card('move')]),
        row('Bear', [card('attack', 'HIT', 5), card('attack', 'MISS')]),
        row('Bear', [card('attack', 'CRITICAL HIT', 9)]),
        row('Witch', [card('spell', 'CAST')]),
      ]),
    ).toBe('Foes: Bear hits 2 of 3 times for 14. Witch casts a spell.');
  });

  it('says nothing for one foe, for a foe that did nothing, and for an empty story', () => {
    expect(foesRoundLine([row('Bear', [card('attack', 'MISS')])])).toBeNull();
    expect(foesRoundLine([row('Bear', [card('attack', 'MISS')]), ended('Rat')])).toBeNull();
    expect(foesRoundLine([])).toBeNull();
  });

  it('leaves out a friend, and says nothing when words stand after the round', () => {
    const round = [
      row('Bear', [card('attack', 'MISS')]),
      row('Guard Ilse', [card('attack', 'HIT', undefined, 'party')]),
    ];
    expect(foesRoundLine(round)).toBeNull();
    const foes = [row('Bear', [card('move')]), row('Rat', [card('move')])];
    expect(foesRoundLine([...foes, say('dm')])).toBeNull();
    expect(foesRoundLine([...foes, say('player')])).toBeNull();
  });
});
