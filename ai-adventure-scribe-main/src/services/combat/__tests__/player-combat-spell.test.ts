import { describe, expect, it } from 'vitest';

import { resolvePlayerCombatSpell } from '../player-combat-spell';

/** The client's spells come from the list that the server casts by (`shared/player-combat-spells.ts`). */
describe('resolvePlayerCombatSpell (#2271)', () => {
  it.each([
    ['guiding-bolt', { name: 'Guiding Bolt', kind: 'attack' }],
    ['Produce Flame', { name: 'Produce Flame', kind: 'attack' }],
    ['scorching_ray', { name: 'Scorching Ray', kind: 'attack' }],
    [
      'vicious-mockery',
      { name: 'Vicious Mockery', kind: 'save', saveAbility: 'WIS', singleTarget: true },
    ],
    ['blight', { name: 'Blight', kind: 'save', saveAbility: 'CON', singleTarget: true }],
    ['burning-hands', { name: 'Burning Hands', kind: 'save', areaOfEffect: true }],
    ['detect_magic', { name: 'Detect Magic', kind: 'self' }],
    ['cure-wounds', { name: 'Cure Wounds', kind: 'heal' }],
  ])('%s', (ref, expected) => {
    expect(resolvePlayerCombatSpell(ref, ref)).toMatchObject(expected);
  });

  it('an area does not show the card of one target, and an unlisted spell is not one', () => {
    expect(resolvePlayerCombatSpell('burning-hands')?.singleTarget).toBeUndefined();
    expect(resolvePlayerCombatSpell('fireball')).toBeNull();
  });
});
