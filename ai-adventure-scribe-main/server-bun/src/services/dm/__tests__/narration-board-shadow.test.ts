/**
 * #2236: which sentences the board denies. The first group is real DM prose: the wrong positions
 * of the 40-call test on PR #2184, whose digest said ogre 5 ft and goblin 35 ft.
 */
import { describe, expect, test } from 'bun:test';

import {
  boardDistanceShadowPatterns,
  engineWordShadowPatterns,
} from '../../../../../shared/narration-board-shadow.js';

const OGRE = { names: ['Ogre'], distanceFeet: 5 };
const GOBLIN = { names: ['Goblin'], distanceFeet: 35 };
const BOTH = [OGRE, GOBLIN];

describe('a distance that the board denies (#2236)', () => {
  test.each([
    // Real replies.
    [
      "Far to the north, the ogre's greatclub crashes down a stride short of you.",
      BOTH,
      ['adjacent_told_far_off', 'adjacent_told_out_of_reach'],
    ],
    ['You are only ten feet from the brute now.', [OGRE], ['stated_feet']],
    [
      'You are not in its reach yet, so the blade cuts through open air.',
      [OGRE],
      ['adjacent_told_out_of_reach'],
    ],
    [
      'The goblin is already in reach, and the strike is yours to make.',
      BOTH,
      ['distant_told_in_reach'],
    ],
    // The same claims in other words.
    ['The ogre is out of reach.', BOTH, ['adjacent_told_out_of_reach']],
    ['The goblin stands ten feet away.', BOTH, ['stated_feet']],
    ['The ogre looms 30 ft. away.', BOTH, ['stated_feet']],
    ['The goblin is within ten feet of you.', BOTH, ['stated_feet']],
    ['The ogre is no longer within your reach.', BOTH, ['adjacent_told_out_of_reach']],
    ['The goblin is seven feet away.', BOTH, ['stated_feet']],
    ['The ogre is 10ft away.', BOTH, ['stated_feet']],
    // Nouns that only look like a move.
    ['The closest goblin in the front rank stands ten feet away.', BOTH, ['stated_feet']],
    ['The goblin snarls, twenty-five feet from you.', BOTH, ['stated_feet']],
    ['The goblin is one hundred feet away.', BOTH, ['stated_feet']],
    ["The ogre is 10' away.", BOTH, ['stated_feet']],
    ['The goblin is forty five feet away.', BOTH, ['stated_feet']],
    ["You are out of the ogre's reach.", BOTH, ['adjacent_told_out_of_reach']],
    ['The goblin raises its bow; the ogre is far away.', [OGRE], ['adjacent_told_far_off']],
    ['The ogre is not yet in reach.', BOTH, ['adjacent_told_out_of_reach']],
    ['The ogre stands beyond the reach of your blade.', BOTH, ['adjacent_told_out_of_reach']],
    ['The brute stands ten feet away as the horn sounds.', [OGRE], ['stated_feet']],
  ])('%s', (text, creatures, expected) => {
    expect(boardDistanceShadowPatterns(text, creatures)).toEqual(expected);
  });

  test.each([
    ['The ogre looms five feet away.', BOTH],
    // Three feet is the next square.
    ['The ogre is three feet from you.', BOTH],
    ['The goblin watches from thirty-five feet away.', BOTH],
    ['The goblin is still out of reach.', BOTH],
    ['The ogre is within reach of your blade.', BOTH],
    ['The ogre is within ten feet of you.', BOTH],
    ['The goblin is more than ten feet away.', BOTH],
    ['The ogre is not out of reach.', BOTH],
    ['The goblin is within range of your bow.', BOTH],
    // A move or a size is not a distance.
    ['The ogre staggers back ten feet from the blow.', BOTH],
    ['The goblin runs 30 feet away from the fire.', BOTH],
    ['The ogre stands ten feet tall.', BOTH],
    // A distance to a thing, or a sound far away, is not about the hero and a creature.
    ['You stand ten feet from the altar.', [OGRE]],
    ['The altar is ten feet away.', [OGRE]],
    ['The ogre is ten feet from the pillar.', BOTH],
    ['The ogre stands ten feet away from the pillar.', BOTH],
    ['The horn sounds far away.', [OGRE]],
    ['The ogre hurls a barrel across the courtyard.', BOTH],
    // The past, "not" and "almost" are not a place either.
    ['The ogre was ten feet away a moment ago; now it looms over you.', BOTH],
    ['The ogre is not far away.', BOTH],
    ['The ogre is not ten feet away.', BOTH],
    ['The goblin is almost within reach.', BOTH],
    ['The goblin is thirty five feet away.', BOTH],
    // Something else is the subject of the distance.
    ['Far off, a horn sounds as the ogre roars.', BOTH],
    ['The chest is ten feet away and the ogre guards it.', BOTH],
    ['Your dropped sword is out of reach as the ogre advances.', BOTH],
    ['The ogre guards a chest ten feet away.', BOTH],
    ['The chest by the ogre is ten feet away.', BOTH],
    ["The ogre's club is out of reach.", BOTH],
    ['The ogre tracks are ten feet away.', BOTH],
    ['The ogre roars, and the door is out of reach.', BOTH],
    ['It is ten feet away.', [OGRE]],
    ['The ogre stares far away.', BOTH],
    ['The enemy archers are ten feet away.', [OGRE]],
    ['The ogre is out of reach of the torchlight.', BOTH],
    // A plan is not a place.
    ['If the ogre were ten feet away, you could shoot.', BOTH],
    // Speech is not narration, and an engine line is not prose.
    ['"The ogre is ten feet away!" the guard shouts.', BOTH],
    ['⚙ Ogre is 10 ft away.', BOTH],
    // Nobody is named and two creatures are on the board.
    ['It is ten feet away.', BOTH],
    // The distance is between the two creatures.
    ['The goblin stands ten feet from the ogre, out of reach.', BOTH],
  ])('nothing for: %s', (text, creatures) => {
    expect(boardDistanceShadowPatterns(text, creatures)).toEqual([]);
  });

  test('a shared name counts only when the board denies it for each of them', () => {
    const near = { names: ['Goblin 1', 'Goblin'], distanceFeet: 5 };
    const far = { names: ['Goblin 2', 'Goblin'], distanceFeet: 35 };
    expect(boardDistanceShadowPatterns('The goblin is out of reach.', [near, far])).toEqual([]);
    expect(boardDistanceShadowPatterns('The goblin is ten feet away.', [near, far])).toEqual([
      'stated_feet',
    ]);
    expect(boardDistanceShadowPatterns('Goblin 1 is out of reach.', [near, far])).toEqual([
      'adjacent_told_out_of_reach',
    ]);
  });

  test("a sentence about an ally is not about the hero's distance", () => {
    expect(
      boardDistanceShadowPatterns('The ogre is ten feet away from Reeves.', BOTH, ['Reeves']),
    ).toEqual([]);
  });

  test('an empty reply, an empty board and an empty name give nothing', () => {
    expect(boardDistanceShadowPatterns('', BOTH)).toEqual([]);
    expect(boardDistanceShadowPatterns(null, BOTH)).toEqual([]);
    expect(boardDistanceShadowPatterns('It is ten feet away.', [])).toEqual([]);
    expect(
      boardDistanceShadowPatterns('It is ten feet away.', [{ names: [''], distanceFeet: 5 }, OGRE]),
    ).toEqual([]);
  });

  test('a very long reply ends quickly', () => {
    const long = `The ogre ${'moves and '.repeat(20_000)}is ten feet away.`;
    const started = performance.now();
    boardDistanceShadowPatterns(long, BOTH);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe('the word "engine" in prose (#2236)', () => {
  test.each([
    'The engine says that your blow lands.',
    'By the ENGINE, the strike misses.',
    'The arcane engine decides you hit.',
    "The engine's verdict is a miss.",
    'The engine has resolved your attack.',
  ])('counts: %s', (text) => expect(engineWordShadowPatterns(text)).toEqual(['engine_word']));

  test.each([
    'The siege engine creaks.',
    'The engine-room is hot.',
    "The siege tower's engine hums.",
    'The engine roars to life.',
    'The engine rolls forward.',
    'You duck by the engine as the ogre hits the wall.',
    'The engine rolls the barrel away.',
    'The ogre stands by the engine.',
    'The great brass engine of the mill turns.',
    'An engine of war rolls forward.',
    'The gnomish engineer waves.',
    '"The engine is broken," she says.',
    '⚙ Engine: Longsword attack — hit.',
    '',
  ])('nothing for: %s', (text) => expect(engineWordShadowPatterns(text)).toEqual([]));
});
