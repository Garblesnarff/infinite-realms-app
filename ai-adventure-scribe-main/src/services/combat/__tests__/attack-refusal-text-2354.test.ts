import { describe, expect, it } from 'vitest';

import { attackRefusalText } from '../attack-refusal-text';

describe('attackRefusalText (#2354)', () => {
  it('names the ammunition that is missing', () => {
    expect(attackRefusalText({ reason: 'no_ammunition', ammunition: 'bolts' })).toBe(
      'You have no bolts for that weapon. Choose another weapon.',
    );
  });

  it.each([
    ['weapon_not_equipped', 'That weapon is not equipped. Equip it first.'],
    ['out_of_range', 'The target is out of range. Move closer.'],
    ['total_cover', 'The target is behind full cover.'],
    ['no_line_of_sight', 'You cannot see the target from here.'],
  ])('has a sentence for %s', (reason, text) => {
    expect(attackRefusalText({ reason }, 'Attack refused: raw_code')).toBe(text);
  });

  it('keeps a server message that is written for the player', () => {
    const message = 'Reckless Attack requires a melee weapon attack.';
    expect(attackRefusalText({ reason: 'reckless_attack_refused' }, message)).toBe(message);
  });

  it.each([
    [undefined, 'Attack proposal rejected (500)'],
    [{}, 'Actor is not the current-turn participant'],
    [{ reason: 'actor_unconscious' }, 'An unconscious creature cannot act'],
    [{ reason: '' }, 'x'],
    [{ reason: 'constructor' }, 'x'],
    [{ reason: 'no_ammunition' }, 'Cannot use Crossbow, Hand: no bolts'],
  ])('says nothing for %j, so the general line shows', (refusal, message) => {
    expect(attackRefusalText(refusal, message)).toBeUndefined();
  });
});
