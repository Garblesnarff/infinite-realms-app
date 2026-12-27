import { describe, expect, it } from 'vitest';

import { repeatedDeathSaveRows } from '../repeated-death-save-rows';

import type { ChatMessage } from '@/types/game';

const save = (id: string) =>
  ({
    id,
    sender: 'player',
    text: 'Death saving throw.',
    context: { intent: 'death_save_turn' },
  }) as unknown as ChatMessage;
const engine = { id: 'e', sender: 'system', text: 'Death saving throw: 7 — failure (1/3)' };
const typed = { id: 't', sender: 'player', text: 'Death saving throw.' };
const shown = (rows: unknown[]) => {
  const list = rows as ChatMessage[];
  const repeated = repeatedDeathSaveRows(list);
  return list.filter((row) => !repeated.has(row)).map((row) => row.id);
};

describe('repeatedDeathSaveRows (#2402)', () => {
  it('two reloads before the die is thrown leave one line', () => {
    expect(shown([save('a'), save('b'), save('c')])).toEqual(['c']);
  });

  it('takes the error line of the broken-off turn with it, and no other error line', () => {
    const error = { id: 'x', sender: 'system', text: 'Oh', context: { intent: 'error_recovery' } };
    expect(shown([save('a'), error, save('b')])).toEqual(['b']);
    expect(shown([error, save('a'), error, engine])).toEqual(['x', 'a', 'x', 'e']);
  });

  it('two saves that were made are two lines', () => {
    expect(shown([save('a'), engine, save('b'), engine])).toEqual(['a', 'e', 'b', 'e']);
  });

  it("the player's own words are never taken away", () => {
    expect(shown([typed, save('b'), typed])).toEqual(['t', 'b', 't']);
  });

  it('nothing to do in an empty story', () => {
    expect(shown([])).toEqual([]);
  });
});
