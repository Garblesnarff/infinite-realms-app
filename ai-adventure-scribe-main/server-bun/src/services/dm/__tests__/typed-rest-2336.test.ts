import { describe, expect, it } from 'bun:test';

import { typedRest, typedRestType } from '../typed-rest.js';

const LONG = [
  'Long rest.',
  'long rest',
  'Long rest, please',
  'A long rest!',
  'Take a long rest!',
  'I want to take a long rest.',
  'I want to take a long rest here.',
  'I would like to take a long rest',
  "I'd like to take a long rest.",
  'I’ll take a long rest',
  'I will take a long rest.',
  "I'm going to take a long rest.",
  "I'm taking a long rest.",
  "Let's take a long rest.",
  'Okay, I take a long rest.',
  'I take a long rest in the tavern, no guards tonight.',
  '*I want to take a long rest.*',
  'I sleep.',
  'I sleep until morning.',
  'I sleep till dawn',
  'We rest until the next morning.',
  'I sleep the whole night.',
  'I sleep through the night.',
  'We will rest for the night.',
  'I go to bed.',
  "I'm going to bed.",
  'I go to bed and sleep.',
  'I go to bed early',
  'I go to sleep by the fire.',
  "I lock the door. I don't trust him. I go to bed.",
  'Is it safe here? I go to bed.',
];
const SHORT = [
  'Short rest',
  'Short rest.',
  'I want to take a short rest here.',
  'Okay, I take a quick short rest.',
  'We will rest for an hour.',
];
const UNSURE = ['I rest.', 'I rest', 'We rest here.', 'I want to rest.', 'I take a rest.'];
/** Read as before this change (#751), right or not. */
const AS_BEFORE: [string, 'long' | 'short'][] = [
  ['I take a full long rest - eight hours sleeping and tending my wounds...', 'long'],
  ['I take a long rest after the fight.', 'long'],
  ['I take a long rest. Nothing moves.', 'long'],
  ['I sleep for 8 hours by the fire', 'long'],
  ['I rest for the night and dream of home', 'long'],
  ['We rest for an hour behind the rocks', 'short'],
];
const NOTHING = [
  '',
  '   ',
  '...',
  'I will take a long rest after I kill the troll.',
  "I'd like to take a long rest, but first I search the room.",
  'I will go to bed early tomorrow',
  'I will go to bed later.',
  'I go to bed when the candle is out.',
  'I go to bed once the door is locked.',
  'I want to take a long rest before the battle.',
  'If it is quiet, fine. Long rest.',
  'Unless he comes back. I go to bed.',
  'First we eat. Long rest.',
  'I want to take a long rest at the next inn.',
  'I want to take a long rest and then attack.',
  'I sleep with one eye open.',
  'I sleep in the bed of the dead king.',
  'I go to bed and wait for the thief.',
  'I go to bed and pretend to sleep.',
  'I go to bed. I pretend to sleep.',
  'Long rest. No, wait.',
  'I go to bed number four and look at the man.',
  'I go to the bed and search it.',
  'I go to Bed and Breakfast Lane.',
  'I go to sleep for an hour.',
  'I sleep for an hour.',
  'I sleep on it.',
  'I tell him to rest',
  'I tell Bram to take a long rest.',
  'I tell Bram: long rest.',
  'the rest of the gold',
  'I take the rest of the gold.',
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
  '"I take a long rest," says Bram.',
  '"No. Long rest." I point at the priest, then "I go to bed."',
  "He says: 'Fine. I go to bed.'",
  'He takes a long rest.',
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
  it.each(AS_BEFORE)('as before: %s', (text, type) => {
    expect(typedRest(text)).toEqual({ type, unsure: false });
  });
  it.each(NOTHING)('not a rest: %s', (text) => {
    expect(typedRestType(text)).toBeNull();
  });

  it('takes no time on long input', () => {
    const long = [
      'I want to take a long rest' + ', no guards'.repeat(500),
      'I want to take a long rest' + ' here'.repeat(5000),
      'I go to bed' + ' and'.repeat(5000),
      'I rest' + ' .!'.repeat(5000),
      'long rest' + ' '.repeat(20000) + 'x',
      'I want to '.repeat(5000),
      'I go to bed. '.repeat(5000),
      "'".repeat(20000),
    ];
    for (const text of long) {
      const start = performance.now();
      typedRest(text);
      expect(performance.now() - start).toBeLessThan(50);
    }
  });
});
