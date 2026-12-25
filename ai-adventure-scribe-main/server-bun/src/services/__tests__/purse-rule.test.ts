import { describe, expect, test } from 'bun:test';

import { withoutPurseSentences } from '../narrative/purse-rule.js';

const HERO = ['Brisa Tolland'];

describe('purse rule (#2176)', () => {
  test.each([
    'The player is short on coin',
    'Short on coin after the night at the inn',
    'Brisa Tolland has only 4 gp',
    'Brisa is down to four gold pieces',
    "Brisa's purse is nearly empty",
    'Four gold pieces left',
    'Four gold pieces',
    'The player cannot afford a room',
    'Brisa has thirteen gold pieces.',
    'Brisa has nineteen gp',
    'Brisa has sixty gp',
    'Brisa has ninety-five silver',
    'Brisa has a dozen coins',
    'Brisa has four hundred gold.',
    'Brisa has two dozen gp',
    'Brisa has four hundred and fifty gold pieces',
    'Brisa has half a dozen silver',
  ])('states the purse: %s', (content) => {
    expect(withoutPurseSentences(content, HERO)).toBe('');
  });

  test.each([
    '',
    'The ale costs 2 gp',
    'Merrit offers a reward of 50 gold pieces',
    'The player paid 4 gp for the room',
    'Merrit is short on coin',
    'The player has a sword worth 30 gp.',
    'The player has the ring for 5 gp in the window.',
    'Brisa has a bounty of 100 gp on her head.',
    'The bounty is 50 gp left unpaid.',
    'The bounty is 50 gp left.',
    'The party has 50 gp of debt to the smith.',
    'You have 10 gp owed to you by the smith.',
    'Brisa notices Merrit has 50 gp in his purse.',
    'The player has four gold rings',
    'A gold dragon sleeps under the hill',
    'The thief left four coins on the altar',
    `Brisa walks on. ${'The crowd cheers. '.repeat(2000)}`,
  ])('is not the purse: %s', (content) => {
    expect(withoutPurseSentences(content, HERO)).toBe(content);
  });

  test('a price beside the purse stays', () => {
    expect(withoutPurseSentences('The ferry costs 5 gp, and Brisa has 2 gp.', HERO)).toBe(
      'The ferry costs 5 gp.',
    );
  });

  test('a title is not the hero', () => {
    for (const [hero, content] of [
      ['Lady Vex', 'The lady merchant has 30 gp for the ferry.'],
      ['The Wanderer', 'The innkeeper has 5 gp of debt owed to the smith.'],
    ] as const) {
      expect(withoutPurseSentences(content, [hero])).toBe(content);
    }
  });

  test('a summary keeps its other sentences', () => {
    expect(withoutPurseSentences('The party reached the inn. The party has 4 gp.', HERO)).toBe(
      'The party reached the inn.',
    );
  });
});
