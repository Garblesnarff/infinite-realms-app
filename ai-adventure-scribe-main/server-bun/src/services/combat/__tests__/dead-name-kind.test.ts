/**
 * #2373: which dead name is a person, and which is a kind that can come again. The names stand in
 * this repository's tests and starter data.
 */
import { describe, expect, it } from 'bun:test';

import {
  isGoneForGood,
  kindInNarration,
  speaksOfBody,
  storyNameKey,
  usageOf,
  type StoryNames,
} from '../dead-name-kind.js';

const keys = (...names: string[]) => new Set(names.map(storyNameKey));
const NOBODY: StoryNames = { mainCast: keys(), minorCast: keys(), creatures: keys() };
const STORY: StoryNames = {
  mainCast: keys('Captain Sarah Reeves', 'The Sour Knight', 'Unit 734', 'Quill'),
  minorCast: keys('Mina', 'Anna Smith', 'Goblin', 'Registry Clerks', 'Registry Runner'),
  creatures: keys('The Unwashed Dish', 'Rot-Maw', 'Wall-Mouth', 'Pepper King (Crime Lord)'),
};

describe('isGoneForGood', () => {
  it.each([
    'Goblin',
    'goblin',
    'Goblin 2',
    'Shadow Roach 2',
    'Chrono-Hound',
    'Gluten Golem',
    'Mill Wight',
    'Giant Rats',
    'Town Guards',
    'Guard',
    'Elder Wyrm',
  ])('%s can come again, whatever the words are', (name) => {
    expect(isGoneForGood(name, NOBODY, `${name} lunges.`)).toBe(false);
  });

  it.each([
    'Captain Hale',
    'Captain Sarah Reeves',
    'Professor Emil Darkwater',
    'Lieutenant Kell Voss',
    'Sister Vola',
    'Brother Aldric',
    'Elder Mira',
    'Queen Morvain',
    'Snout the Tinker',
    'Kaelen the Warlock',
  ])('%s is a person, in any story and with no words', (name) => {
    expect(isGoneForGood(name, NOBODY, '')).toBe(true);
  });

  it.each(['Quill', 'the sour knight', 'Unit 734', 'Mina', 'Anna Smith', 'Registry Runner'])(
    '%s stays dead where the cast names them',
    (name) => {
      expect(isGoneForGood(name, STORY, 'The rain falls.')).toBe(true);
    },
  );

  it.each(['Unwashed Dish', 'Rot-Maw', 'Wall-Mouth', 'Pepper King', 'Goblin', 'Registry Clerks'])(
    '%s can come again where the bestiary names it, or the cast line is a kind',
    (name) => {
      expect(isGoneForGood(name, STORY, '')).toBe(false);
    },
  );

  // Nobody in the cast, no title: a job as surname, or one name.
  it.each([
    'Jory',
    'Tobias',
    'Anna Smith',
    'Tom Baker',
    'John Hunter',
    'Mara Vell',
    'Dutch Pellam',
  ])('%s is a person when the words use the bare name', (name) => {
    for (const words of [`I attack ${name}`, `The rain falls. Then ${name} draws a knife.`])
      expect(isGoneForGood(name, NOBODY, words)).toBe(true);
  });

  it.each(['Knife Cook', 'Hollow Warden', 'Cave Fisher', 'Ash Binder'])(
    '%s can come again when the words use it as a kind, or say nothing',
    (name) => {
      const lower = name.toLowerCase();
      for (const words of [
        `I attack the ${lower}`,
        `A wounded ${lower} steps out.`,
        `The ${name} is back.`,
        `Two ${name}s step out.`,
        '',
      ])
        expect(isGoneForGood(name, NOBODY, words)).toBe(false);
    },
  );

  it.each(['', '骨'])('"%s" matches nobody', (name) => {
    expect(isGoneForGood(name, { ...NOBODY, minorCast: keys('Mina') }, '')).toBe(false);
  });
});

describe('usageOf', () => {
  it.each([
    ['Another Registry Runner blocks the door.', 'kind'],
    ['A registry runner blocks the door.', 'kind'],
    ['Two breathless Registry Runners arrive.', 'kind'],
    ['The second Registry Runner arrives.', 'kind'],
    ['Registry Runner 2 arrives.', 'kind'],
    ['Registry Runner bows. The Registry Runner leaves.', 'kind'],
    ['Registry Runner bows.', 'person'],
    ['A breathless Registry Runner arrives.', null],
    ['The runner is back at the desk.', null],
    ['', null],
  ])('"%s": %s', (words, expected) => {
    expect(usageOf('Registry Runner', words)).toBe(expected as never);
  });
});

describe('the words of the turn', () => {
  it.each([
    ['I attack the dead goblin', true],
    ['I kick the slain little goblin.', true],
    ['I stab the goblin’s corpse', true],
    ['I burn the body of the goblin', true],
    ['I attack the undead goblin', false],
    ['I attack the goblin that stands over the dead guard', false],
    ['I attack the goblin', false],
  ])('"%s" means the body: %s', (words, expected) => {
    expect(speaksOfBody(words, 'Goblin')).toBe(expected);
  });

  it.each([
    ['A goblin climbs out of the pit.', 'standing'],
    ['Three goblins stand over the dead goblin. One goblin hisses.', 'standing'],
    ['The goblin remains on its feet.', 'standing'],
    ['The goblin is dead, but another goblin steps out.', 'standing'],
    ['The goblin is dead and two goblins stand over it.', 'standing'],
    ['The dead goblin lies in the mud.', 'body'],
    ['A dead goblin lies in the mud.', 'body'],
    ['Water drips.', null],
  ])('"%s" shows %s', (narration, expected) => {
    expect(kindInNarration(narration, 'Goblin')).toBe(expected as never);
  });

  it('reads a very long text at once', () => {
    const long = 'a second third the dead body of the goblin and Mara Vell '.repeat(500);
    const start = performance.now();
    usageOf('Mara Vell', long);
    speaksOfBody(long, 'Mara Vell');
    kindInNarration(long, 'Mara Vell');
    expect(performance.now() - start).toBeLessThan(200);
  });
});
