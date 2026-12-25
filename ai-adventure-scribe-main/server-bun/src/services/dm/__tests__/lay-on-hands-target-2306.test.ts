import { describe, expect, test } from 'bun:test';

import { detectDeclaredLayOnHands } from '../../combat/combat-intent-gate.js';
import { layOnHandsTarget } from '../lay-on-hands-target.js';

/**
 * #2306: whom typed Lay on Hands is for, beside the answer of `main`. Vera is the hero. Null: the
 * words name somebody who is not there, or more than one, and nothing is spent.
 */
const PEOPLE = [
  'Vera',
  'Mira',
  'Orc',
  'Captain Dutch',
  'Dire Wolf',
  'Wolf',
  'Goblin 1',
  'Goblin 10',
].map((name) => ({ name }));

/** The choice as it stands on `main` (c94797e79), around the reader that this PR does not change. */
function onMain(words: string): string | null {
  const { target, targetIsSelf } = detectDeclaredLayOnHands(words)!;
  if (targetIsSelf) return 'Vera';
  const want = target.toLowerCase();
  const matches = PEOPLE.map(({ name }) => name).filter(
    (name) => name.toLowerCase().includes(want) || want.includes(name.toLowerCase()),
  );
  return matches.length === 1 ? matches[0]! : null;
}
const here = (words: string): string | null =>
  layOnHandsTarget(words, PEOPLE, PEOPLE[0]!)?.name ?? null;

describe('whom typed Lay on Hands is for', () => {
  test.each([
    ['I use Lay on Hands on Mira', 'Mira'],
    ['I use Lay on Hands on Mira for 5', 'Mira'],
    ['I use Lay on Hands for 5 on Mira', 'Mira'],
    ['I use Lay on Hands (5 points) on Mira', 'Mira'],
    ['I use my Lay on Hands ability on Mira', 'Mira'],
    ['I use Lay on Hands again on Mira', 'Mira'],
    ['I use Lay on Hands to cure the poison on Mira', 'Mira'],
    ['I use Lay on Hands, 5 points, on Mira', 'Mira'],
    ['I use Lay on Hands, on Mira', 'Mira'],
    ['I use Lay on Hands to give 5 hit points to Mira', null],
    ['I use Lay on Hands with a prayer and a smile on Mira', 'Mira'],
    ['I use Lay on Hands and lay my hand on Mira', 'Mira'],
    ['I call on my Lay on Hands, laying my hand on Mira', 'Mira'],
    ['I use Lay on Hands on Mira and run to Orc', 'Mira'],
    ['I use Lay on Hands on Mira, then I attack', 'Mira'],
    ['I kneel, then I use Lay on Hands on Mira', 'Mira'],
    ['I lay my hand on Mira and use Lay on Hands', 'Mira'],
    ['I step to Mira and use Lay on Hands', 'Mira'],
    ['Lay on Hands on Mira!', 'Mira'],
    ['I use Lay on Hands', 'Vera'],
    ['I use Lay on Hands on myself', 'Vera'],
    ['I use Lay on Hands to heal myself for 5', 'Vera'],
    ['I use Lay on Hands to cure the poison', 'Vera'],
    [
      'I call on my Lay on Hands as a bonus action, laying my hand on myself... Then I attack Orc',
      'Vera',
    ],
    ['I use Lay on Hands on myself and look to Orc', 'Vera'],
    ['I use Lay on Hands. I run to Orc', 'Vera'],
    ['I use Lay on Hands on nobody', null],
    ['I use Lay on Hands and run to the orc', 'Vera'],
    ['I step to Orc and use Lay on Hands on myself', 'Vera'],
    ['I use Lay on Hands to heal the wounds on Mira', 'Mira'],
    ['I use Lay on Hands to the best of my skill on Mira', 'Mira'],
    ['I use Lay on Hands on Goblin', null],
  ] as Array<[string, string | null]>)('as on main: "%s" is for %s', (words, target) => {
    expect([onMain(words), here(words)]).toEqual([target, target]);
  });

  // The next action is not read, and "the", "heal", a number and a name inside a name are.
  test.each([
    ['I use Lay on Hands and run to Orc', 'Orc', 'Vera'],
    ['I use Lay on Hands, then I walk to Orc', 'Orc', 'Vera'],
    ['I use Lay on Hands, run to Orc', 'Orc', 'Vera'],
    ['I use Lay on Hands, I step up to Orc', 'Orc', 'Vera'],
    ['I use Lay on Hands for 5 and shout to Orc', 'Orc', 'Vera'],
    ['I step to Orc and use Lay on Hands on Mira', 'Orc', 'Mira'],
    ['I use Lay on Hands on the orc', 'Vera', 'Orc'],
    ['I use Lay on Hands for 5 on the dead orc', 'Vera', 'Orc'],
    ['I use Lay on Hands to heal Mira', 'Vera', 'Mira'],
    ['I use Lay on Hands to heal the orc and run to Mira', 'Mira', 'Orc'],
    ['I heal Mira with Lay on Hands', 'Vera', 'Mira'],
    ['I heal the orc with Lay on Hands and run to Mira', 'Mira', 'Orc'],
    ['I use Lay on Hands on the captain', 'Vera', 'Captain Dutch'],
    ['I use Lay on Hands for 5 on Goblin 1', null, 'Goblin 1'],
    ['I use Lay on Hands on Goblin 10', null, 'Goblin 10'],
    ['I use Lay on Hands on the Dire Wolf', 'Vera', 'Dire Wolf'],
    ['I use Lay on Hands on Wolf', null, 'Wolf'],
    ['I use Lay on Hands on Mira Orc', null, 'Mira'],
  ] as Array<[string, string | null, string]>)(
    'main is wrong: "%s" is on main for %s, here for %s',
    (words, main, target) => {
      expect([onMain(words), here(words)]).toEqual([main, target]);
    },
  );

  test.each(['the dead ', 'heal ', 'Lay on Hands, ', 'on Orc, I '])(
    'the route cap of 20,000 characters is read at once: "%s"',
    (piece) => {
      const started = performance.now();
      here(`Lay on Hands ${piece.repeat(20_000).slice(0, 20_000)}`);
      expect(performance.now() - started).toBeLessThan(500);
    },
  );
});
