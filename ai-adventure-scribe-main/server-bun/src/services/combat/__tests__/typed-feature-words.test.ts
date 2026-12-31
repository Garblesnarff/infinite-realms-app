import { describe, expect, test } from 'bun:test';

import { readTypedFeature } from '../typed-feature-words.js';

const alone = (intent: object) => ({ intent, more: false });

describe('class features in typed words (#2261)', () => {
  test.each([
    ['I rage.', { type: 'rage' }],
    ['I fly into a rage!', { type: 'rage' }],
    ['Rage!', { type: 'rage' }],
    ['I use my Rage.', { type: 'rage' }],
    ['I use Action Surge.', { type: 'action_surge' }],
    ['I use Divine Sense', { type: 'divine_sense' }],
    ['I use Cunning Action to hide.', { type: 'cunning_action', mode: 'hide' }],
    ['I hide as a bonus action.', { type: 'cunning_action', mode: 'hide' }],
    ['I hide behind the crates as a bonus action.', { type: 'cunning_action', mode: 'hide' }],
    ['I dash behind the crates as a bonus action.', { type: 'cunning_action', mode: 'dash' }],
    [
      'I disengage to the wall using my bonus action.',
      { type: 'cunning_action', mode: 'disengage' },
    ],
    ['I rage as a bonus action.', { type: 'rage' }],
    ['I take the Dash action.', { type: 'dash' }],
    ['I use Disengage', { type: 'disengage' }],
    ['I dash.', { type: 'dash' }],
    ['I dash to the wall.', { type: 'dash' }],
    ['I disengage and step back.', { type: 'disengage' }],
    [
      'I use Flexible Casting to make a first level slot.',
      { type: 'flexible_casting', direction: 'create', slotLevel: 1 },
    ],
    [
      'I turn a 2nd-level slot into sorcery points.',
      { type: 'flexible_casting', direction: 'convert', slotLevel: 2 },
    ],
  ])('%s', (text, intent) => {
    expect(readTypedFeature(text)).toEqual(alone(intent) as never);
  });

  test.each([
    'I rage and attack the goblin.',
    'I’ll rage, then I shove him',
    'I rage. I attack it',
  ])('Rage leaves the rest of "%s" to the storyteller', (text) => {
    expect(readTypedFeature(text)).toEqual({ intent: { type: 'rage' }, more: true });
  });

  test.each([
    '',
    'Can I rage?',
    'I do not rage',
    'The rage in his eyes scares me',
    'I rage at the king',
    'I will rage, if he moves.',
    'I will rage, once he moves',
    'I dash to the wall as soon as he looks away',
    'I dash to the wall after he moves',
    'I rage. Just kidding.',
    'Rage, Mira!',
    'I want to rage, but I hold it back.',
    'I rage. No wait, I do not want that.',
    'I dash to the wall if the goblin moves.',
    'I use my bonus action to drink the potion.',
    'I shout "I rage"',
    'I hide.',
    'I hide as a bonus action and then stab the goblin',
    'I dash at the goblin and stab it',
    'I dash behind the goblin to stab it',
    'I disengage and stab the goblin',
    'I use action surge and attack the goblin',
    'I attack the goblin and rage',
    `I dash to ${'the '.repeat(200)}`,
  ])('"%s" is not one of them', (text) => {
    expect(readTypedFeature(text)).toBeNull();
  });
});
