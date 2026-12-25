import { describe, expect, it } from 'bun:test';

import { typedRest, typedRestType } from '../typed-rest.js';

const LONG = [
  'Long rest.',
  'long rest',
  'Take a long rest!',
  'I want to take a long rest.',
  'I would like to take a long rest',
  "I'd like to take a long rest.",
  'I’ll take a long rest',
  'I will take a long rest.',
  "Let's take a long rest.",
  'We take a full long rest.',
  'I take a long rest in the tavern, no guards tonight.',
  'I take a long rest. Nothing can stop me now.',
  'I take a long rest, not a short one.',
  'I take a long rest with no fire',
  "I take a long rest because I can't go on.",
  'I take a long rest after the fight.',
  '*I take a long rest.*',
  'I sleep until morning.',
  'I sleep till dawn',
  'We rest until the next morning.',
  'I sleep the whole night.',
  'I sleep through the night.',
  'I rest for the night',
  'I go to bed.',
  'I go to bed and sleep well.',
  'I go to bed early',
  'I go to sleep.',
  'I go to sleep by the fire, sword in hand.',
];
const SHORT = [
  'Short rest',
  'Short rest.',
  'A short rest please.',
  'I take a short rest.',
  'I take a quick short rest.',
  'I want to take a short rest here.',
  'We rest for an hour.',
  'I take a short rest, no fire.',
];
const UNSURE = ['I rest.', 'I rest', 'We rest here.', 'I want to rest.', 'I take a rest.'];
const NOTHING = [
  '',
  '   ',
  'I tell him to rest',
  'I tell Bram to take a long rest.',
  'the rest of the gold',
  'I take the rest of the gold.',
  'I take the full rest of the gold',
  'I give her the rest',
  'we should rest soon?',
  'We should rest soon.',
  "I don't want to rest",
  "I don't want to take a long rest.",
  'I do not take a long rest.',
  'Long rest?',
  'No long rest.',
  'I refuse to take a long rest',
  'I never sleep until morning.',
  'I rest my hand on the hilt.',
  'I rest my case.',
  'I rest against the wall.',
  'I rest the lantern on the table.',
  'I take a long rest, no, wait.',
  'I take a long rest. Actually, I search the room.',
  'I take a long rest, but not here.',
  'I take a long rest tomorrow.',
  'I will take a long rest when we are home.',
  'I take a long rest if the door locks.',
  'I take a long rest in town if they let us in.',
  'I want to take a long rest at the next inn.',
  'I go to bed and wait for the thief.',
  'I go to bed and pretend to sleep.',
  'I go to bed number four and look at the man.',
  'I go to the bed and search it.',
  'I go to Bed and Breakfast Lane.',
  'I go to sleep for an hour.',
  'I sleep for an hour.',
  'I sleep on it.',
  '"I take a long rest," says Bram.',
  'He takes a long rest.',
  'I restore the statue.',
  'I long to rest.',
  'I put the long rest potion on the table.',
  'I rolled 15',
];

describe('typedRest (#2336)', () => {
  it.each(LONG)('a long rest: %s', (text) => {
    expect(typedRest(text)).toEqual({ type: 'long', unsure: false });
  });
  it.each(SHORT)('a short rest: %s', (text) => {
    expect(typedRest(text)).toEqual({ type: 'short', unsure: false });
  });
  it.each(UNSURE)('a rest of no named length: %s', (text) => {
    expect(typedRest(text)).toEqual({ type: 'short', unsure: true });
  });
  it.each(NOTHING)('not a rest: %s', (text) => {
    expect(typedRestType(text)).toBeNull();
  });

  it('takes no time on long input', () => {
    const long = [
      'I take a long rest' + ', no guards'.repeat(500),
      'I take a long rest' + ' if'.repeat(5000),
      'I go to bed' + ' and'.repeat(5000),
      'I rest' + ' .!'.repeat(5000),
      'long rest' + ' '.repeat(5000) + 'x',
      'I want to '.repeat(5000),
      'I take a long rest' + '-'.repeat(20000),
    ];
    for (const text of long) {
      const start = performance.now();
      typedRest(text);
      expect(performance.now() - start).toBeLessThan(50);
    }
  });
});
