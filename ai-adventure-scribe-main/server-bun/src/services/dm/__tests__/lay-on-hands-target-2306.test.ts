import { describe, expect, test } from 'bun:test';

import { detectDeclaredLayOnHands } from '../../combat/combat-intent-gate.js';
import { layOnHandsTarget } from '../lay-on-hands-target.js';

/**
 * #2306: whom typed Lay on Hands is for, beside the answer of `main`. Vera is the hero, Mira and
 * Dutch are the allies. Null: the words do not say who. Then nothing is spent, and here the player is
 * asked.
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
].map((name) => ({
  name,
  participantType: ['Vera', 'Mira', 'Captain Dutch'].includes(name) ? 'player' : 'monster',
}));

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
    // "Her" is the one ally that the sentence names before.
    ['I run to Mira and use Lay on Hands on her', 'Mira'],
    ['I kneel next to Mira and use Lay on Hands on her', 'Mira'],
    ['I step to Mira and use Lay on Hands for 5 on her wounds', 'Mira'],
    ['I run past Orc to Mira and use Lay on Hands on her', 'Mira'],
    ['I run to Dutch and use Lay on Hands on him', 'Captain Dutch'],
    ['I use Lay on Hands on her', null],
    ['Mira falls. I use Lay on Hands on her', null],
    // A verb that tells the healing is no next action.
    ['I use Lay on Hands and restore 5 hp to Mira', 'Mira'],
    ['I use Lay on Hands and transfer 10 hit points to Mira', 'Mira'],
    ['I use Lay on Hands and give 5 points to Mira', 'Mira'],
    ['I use Lay on Hands, then I restore 5 hp to Mira', 'Mira'],
    ['I use Lay on Hands and cure the poison on Mira', 'Mira'],
    ['I use Lay on Hands on Mira and give Orc a shove', 'Mira'],
    ['I give Orc a shove and use Lay on Hands', 'Vera'],
    // "Give" and "transfer" tell the healing only with points, hp or health beside them.
    ['I use Lay on Hands and give the orc a kick', 'Vera'],
    ['I use Lay on Hands and give Mira my shield', 'Vera'],
    ['I use Lay on Hands and give Orc a kick', 'Vera'],
    ['I use Lay on Hands and give 5hp to Mira', 'Mira'],
    ['I use Lay on Hands and give healing to Mira', 'Mira'],
    ['I run to the orc and use Lay on Hands', 'Vera'],
    ['I kneel next to Mira and use Lay on Hands to stop the bleeding', 'Mira'],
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
    ['I use Lay on Hands to give 5 hit points to Mira', null, 'Mira'],
    ['I use Lay on Hands and heal Mira', 'Vera', 'Mira'],
    ['I use Lay on Hands and heal the orc', 'Vera', 'Orc'],
    ['I use Lay on Hands and give Mira 5 hit points', 'Vera', 'Mira'],
    ['I use Lay on Hands and give my shield to Mira', 'Mira', 'Vera'],
    ['I use Lay on Hands and transfer my torch to Mira', 'Mira', 'Vera'],
    ['I kneel beside Mira and use Lay on Hands on her', null, 'Mira'],
    ['I kneel beside Mira and use Lay on Hands to heal her', 'Vera', 'Mira'],
    // Two allies before "her", or none: the player is asked.
    ['I run past Dutch to Mira and use Lay on Hands on her', 'Mira', null],
    ['I run to Orc and use Lay on Hands on him', 'Orc', null],
  ] as Array<[string, string | null, string | null]>)(
    'main is wrong: "%s" is on main for %s, here for %s',
    (words, main, target) => {
      expect([onMain(words), here(words)]).toEqual([main, target]);
    },
  );

  test.each(['the dead ', 'heal ', 'Lay on Hands, ', 'on Orc, I ', 'to ', 'and heal a ', 'give '])(
    'the route cap of 20,000 characters is read at once: "%s"',
    (piece) => {
      const started = performance.now();
      const long = piece.repeat(20_000).slice(0, 20_000);
      here(`Lay on Hands ${long}`);
      here(`${long.replaceAll(/[,.]/g, '')} Mira and use Lay on Hands on her`);
      expect(performance.now() - started).toBeLessThan(500);
    },
  );
});
