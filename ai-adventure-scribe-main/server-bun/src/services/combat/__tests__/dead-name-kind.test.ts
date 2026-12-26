/**
 * #2373: which dead name is a person, and which is a kind that can come again. The names stand in
 * this repository's tests and starter data.
 */
import { describe, expect, it } from 'bun:test';

import {
  deadNameKind,
  kindInNarration,
  proseBringsAnother,
  proseNamesOnePerson,
  speaksOfBody,
  storyNameKey,
  type StoryNames,
} from '../dead-name-kind.js';

const keys = (...names: string[]) => new Set(names.map(storyNameKey));
const NOBODY: StoryNames = { mainCast: keys(), minorCast: keys(), creatures: keys() };
const STORY: StoryNames = {
  mainCast: keys('Captain Sarah Reeves', 'The Sour Knight', 'Unit 734', 'Quill'),
  minorCast: keys('Mina', 'Goblin', 'Registry Clerks', 'Registry Runner'),
  creatures: keys('The Unwashed Dish', 'Rot-Maw', 'Wall-Mouth', 'Pepper King (Crime Lord)'),
};

describe('deadNameKind', () => {
  it.each([
    'Goblin',
    'goblin',
    'Goblin 2',
    'Shadow Roach 2',
    'Knife Cook',
    'Chrono-Hound',
    'Hollow Warden',
    'Gluten Golem',
    'Chitinous Hunter',
    'Mill Wight',
    'Giant Rats',
    'Town Guards',
    'Elder Wyrm',
    'Brother Wolf 2',
  ])('%s is a kind, in any story', (name) => {
    expect(deadNameKind(name, NOBODY)).toBe('kind');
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
  ])('%s is a person, in any story', (name) => {
    expect(deadNameKind(name, NOBODY)).toBe('person');
  });

  it.each(['Quill', 'the sour knight', 'Unit 734', 'Mina', 'Registry Runner'])(
    '%s is a person where the cast names them',
    (name) => {
      expect(deadNameKind(name, STORY)).toBe('person');
    },
  );

  it.each(['Unwashed Dish', 'Rot-Maw', 'Wall-Mouth', 'Pepper King', 'Goblin', 'Registry Clerk'])(
    '%s is a kind where the bestiary names it, or the cast line is a kind',
    (name) => {
      expect(deadNameKind(name, STORY)).not.toBe('person');
    },
  );

  // Nobody can place these from the name alone, so the fight is offered.
  it.each([
    'Dutch Pellam',
    'Mara Vell',
    'Head Chef Balthazar',
    'Cave Fisher',
    'Axe Beak',
    '',
    '骨',
  ])('"%s" is unsure in a story that does not know it', (name) => {
    expect(deadNameKind(name, NOBODY)).toBe('unsure');
  });
});

describe('the words of the turn', () => {
  it.each([
    ['Mara Vell lunges at you.', true],
    ['You turn. Behind the bar, Mara Vell waits.', true],
    ['', false],
    ['The Mara Vell lunges.', false],
    ['A wounded Mara Vell lunges.', false],
    ['Two Mara Vells lunge.', false],
    ['Mara Vell 2 lunges.', false],
    ['A mara vell is a kind of hare. Mara Vell runs.', false],
  ])('"%s" names one person: %s', (prose, expected) => {
    expect(proseNamesOnePerson(prose, 'Mara Vell')).toBe(expected);
  });

  it('one word is never enough: every sentence starts with a capital', () => {
    expect(proseNamesOnePerson('Goblin arrows fly.', 'Goblin')).toBe(false);
  });

  it.each([
    ['Another Registry Runner blocks the door.', true],
    ['A registry runner blocks the door.', true],
    ['Two breathless Registry Runners arrive.', true],
    ['The second Registry Runner arrives.', true],
    ['The Registry Runner looks up.', false],
    ['The Registry Runner has a second Registry seal.', false],
  ])('"%s" brings another: %s', (prose, expected) => {
    expect(proseBringsAnother(prose, 'Registry Runner')).toBe(expected);
  });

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
    ['The dead goblin lies in the mud.', 'body'],
    ['Water drips.', null],
  ])('"%s" shows %s', (narration, expected) => {
    expect(kindInNarration(narration, 'Goblin')).toBe(expected as never);
  });

  it('reads a very long text at once', () => {
    const long = 'a second third the dead body of the goblin and Mara Vell '.repeat(500);
    const start = performance.now();
    proseNamesOnePerson(long, 'Mara Vell');
    proseBringsAnother(long, 'Mara Vell');
    speaksOfBody(long, 'Mara Vell');
    kindInNarration(long, 'Mara Vell');
    expect(performance.now() - start).toBeLessThan(200);
  });
});
