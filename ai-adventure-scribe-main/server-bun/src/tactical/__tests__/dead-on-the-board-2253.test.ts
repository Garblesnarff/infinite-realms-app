import { describe, expect, test } from 'bun:test';

import { acceptWhateverWasEmitted } from '../accept-attack-dialects.js';
import { planApproach } from '../approach.js';
import { dispatchMapAction } from '../dispatch.js';
import { checkLineOfSight, getCover, getDistance, moveEntity } from '../engine.js';
import { assignEntitySlugs, resolveEntityRef } from '../identity.js';
import { buildTacticalPrompt } from '../prompt.js';
import { buildStallDirective } from '../stall-breaker.js';

import type { DMResponse } from '../../services/dm/dm-response-schema.js';
import type { MapEntity, TacticalMap } from '../types.js';

/**
 * #2253: who reads a board on which a creature is dead. `markDeadOnBoard` sets `isLiving` from the
 * participant row; `dead-on-the-board-2253.real-db.test.ts` proves that half on PostgreSQL.
 */
const entity = (
  id: string,
  name: string,
  x: number,
  y: number,
  extra: Partial<MapEntity> = {},
): MapEntity => ({
  id,
  name,
  x,
  y,
  size: 'medium',
  type: 'monster',
  speedFeet: 30,
  movementRemaining: 30,
  ...extra,
});
const board = (entities: MapEntity[]): TacticalMap => ({
  id: 'map',
  sessionId: 'session',
  width: 10,
  height: 10,
  round: 1,
  sceneDescription: 'test',
  cells: Array.from({ length: 10 }, () =>
    Array.from({ length: 10 }, () => ({
      terrain: 'floor' as const,
      blocksMovement: false,
      blocksSight: false,
      cover: 0 as const,
      elevation: 0,
    })),
  ),
  entities: assignEntitySlugs(entities),
});
const hero = () => entity('hero', 'Esme', 5, 4, { type: 'pc' });
const dead = { isLiving: false };

describe('a living creature on the square of a dead one', () => {
  const shared = () => board([hero(), entity('a', 'Ogre', 5, 4, dead), entity('b', 'Orc', 8, 4)]);

  test('the lookups, the lines and the distances still tell the two apart', () => {
    const map = shared();
    expect(resolveEntityRef(map.entities, 'ogre')?.id).toBe('a');
    expect(resolveEntityRef(map.entities, 'esme')?.id).toBe('hero');
    expect(getDistance(map.entities[0]!, map.entities[1]!)).toBe(0);
    expect(checkLineOfSight(map, 'hero', 'a')).toBe(true);
    expect(checkLineOfSight(map, 'b', 'hero')).toBe(true);
    expect(getCover(map, 'b', 'hero')).toBe(0);
  });

  test('a foe walks up to the hero, and may end on a body', () => {
    const map = board([hero(), entity('a', 'Ogre', 6, 4, dead), entity('b', 'Orc', 9, 4)]);
    expect(planApproach(map, 'b', 'hero', 5)).toMatchObject({ inReach: true, costFeet: 15 });
    expect(moveEntity(map, 'b', 6, 4).success).toBe(true);
  });

  test('a shove goes over a body, and stops at a living creature', () => {
    const shove = (extra: Partial<MapEntity>) => {
      const map = board([hero(), entity('a', 'Orc', 6, 4), entity('b', 'Ogre', 7, 4, extra)]);
      const pushed = dispatchMapAction(map, {
        action: 'forced_move',
        target: 'orc',
        mode: 'shove',
        origin: { x: 5, y: 4 },
        distance: 10,
        destination: null,
      } as never);
      return { applied: pushed.applied, x: map.entities[1]!.x };
    };
    expect(shove(dead)).toEqual({ applied: true, x: 8 });
    expect(shove({})).toEqual({ applied: false, x: 6 });
  });
});

test('the stall directive never offers a dead creature as the target', () => {
  const directive = buildStallDirective(
    board([hero(), entity('a', 'Ogre', 6, 4, dead), entity('b', 'Orc', 8, 4)]),
    'esme',
    3,
  );
  expect(directive).toContain('copying ids from this exact list: esme, orc\n');
  expect(directive).toContain('esme attacks orc');
  expect(directive).not.toContain('ogre');
});

test('a refused name is answered with the living only', () => {
  const map = board([hero(), entity('a', 'Ogre', 6, 4, dead), entity('b', 'Orc', 8, 4)]);
  const result = dispatchMapAction(map, {
    action: 'move',
    entityId: 'wyvern',
    x: 1,
    y: 1,
    changes: null,
  } as never);
  expect(result).toMatchObject({
    applied: false,
    refusal: { message: "no entity 'wyvern'; current entities: esme@5,4, orc@8,4" },
  });
});

describe('the player names a dead creature', () => {
  /** The board and the turn order as one request holds them: Dutch is dead, Aldous lives. */
  const accept = (
    playerInput: string,
    overrides: Partial<DMResponse> = {},
    second = 'Aldous Crane',
    heldSpells: string[] = [],
    deadName = 'Dutch Pellam',
  ) => {
    const map = board([hero(), entity('a', deadName, 6, 4, dead), entity('b', second, 7, 4)]);
    const [, first, other] = map.entities;
    const prompt =
      `<tactical_context>\n${buildTacticalPrompt(map, 'esme')}\n\n<turn_order round="1">\n` +
      '→ 1. esme | Esme | 30/30 HP | action:available | CURRENT TURN | role:player\n' +
      `  2. ${first!.slug} | ${deadName} | 0/20 HP | action:available DEAD | role:hostile\n` +
      `  3. ${other!.slug} | ${second} | 20/20 HP | action:available | role:hostile\n` +
      '</turn_order>\n</tactical_context>';
    const response = {
      text: 'The dust settles.',
      narration_segments: [],
      roll_requests: [],
      combat_transition: 'none',
      scene_spec: null,
      map_actions: [],
      handout_actions: [],
      combatants: [],
      combat_actions: [],
      ...overrides,
    } as DMResponse;
    return acceptWhateverWasEmitted(response, prompt, true, playerInput, heldSpells);
  };
  const acceptTwo = (deadOne: string, living: string, words: string, spells: string[] = []) =>
    accept(words, {}, living, spells, deadOne);
  const targets = (accepted: ReturnType<typeof accept>) =>
    accepted.response.combat_actions.map((action) =>
      'target_ids' in action ? action.target_ids : null,
    );

  const aimed = {
    actor_id: 'esme',
    action_type: 'attack' as const,
    target_ids: ['dutch-pellam'],
    weapon_id: 'sword',
    spell_id: null,
    slot_level: null,
    movement_feet: 0,
  };

  test.each([
    ['the model declared nothing', {}],
    ['the model declared the attack on him', { combat_actions: [aimed] }],
    [
      'the model aimed at the living one',
      { combat_actions: [{ ...aimed, target_ids: ['aldous-crane'] }] },
    ],
  ])('nobody is struck in his place, and the player hears that he is dead: %s', (_case, reply) => {
    const accepted = accept('I attack Dutch Pellam with my sword', reply);
    expect(accepted.response.text).toBe('Dutch Pellam is already dead. Who do you aim at?');
    expect(accepted.awaitingTarget).toBe(true);
    expect(targets(accepted)).toEqual([]);
  });

  test.each([
    'Dutch Pellam is dead. I swing my sword.',
    'Dutch Pellam is dead. I attack!',
    'I step over Dutch Pellam. I swing my sword.',
  ])('an attack beside words about the dead is still made: %s', (words) => {
    expect(targets(accept(words))).toEqual([['aldous-crane']]);
  });

  test('a cone with a clear aim goes off, also over a body', () => {
    const cast = accept('I cast Burning Hands east over Dutch Pellam');
    expect(cast.awaitingTarget).toBe(false);
    expect(cast.response.combat_actions).toEqual([
      expect.objectContaining({ spell_id: 'burning-hands', direction: { x: 1, y: 0 } }),
    ]);
    expect(accept('I cast Burning Hands at Dutch Pellam').response.text).toBe(
      'Dutch Pellam is already dead. Who do you aim at?',
    );
  });

  test('the one the player avenges takes no attack from the living one', () => {
    for (const words of [
      'I swing my sword to avenge Dutch Pellam and hit Aldous Crane',
      'I attack Aldous Crane to avenge Dutch Pellam',
    ])
      expect(targets(accept(words))).toEqual([['aldous-crane']]);
    // No living one is named: the player is asked.
    expect(accept('I attack him to avenge Dutch Pellam').awaitingTarget).toBe(true);
  });

  test('of two strikes the one at the living is made, but a spell at him does not go to the living', () => {
    expect(targets(accept('I kick Dutch and stab Aldous Crane'))).toEqual([['aldous-crane']]);
    for (const words of [
      'I cast Guiding Bolt at Dutch and swing at Aldous Crane',
      'I cast Guiding Bolt at Dutch, then I swing at Aldous Crane',
    ])
      for (const reply of [{}, atAldous]) asks(accept(words, reply, undefined, ['guiding-bolt']));
  });

  test('words about him that are no attack get no such answer', () => {
    for (const words of [
      'I search Dutch Pellam',
      'I cast Revivify on Dutch Pellam',
      'I do not attack Dutch Pellam',
    ])
      expect(accept(words).awaitingTarget).toBeFalsy();
  });

  test('a living foe named beside him, or no name at all, still gets the attack', () => {
    expect(targets(accept('I attack Aldous Crane beside the body of Dutch Pellam'))).toEqual([
      ['aldous-crane'],
    ]);
    expect(targets(accept('I attack with my sword'))).toEqual([['aldous-crane']]);
  });

  test('a name that a dead and a living foe share means the living one', () => {
    expect(targets(accept('I attack Dutch Pellam', {}, 'Dutch Pellam'))).toEqual([
      ['dutch-pellam-2'],
    ]);
  });

  test('a DM roll against him does not become an attack on whoever is nearest', () => {
    const roll = {
      type: 'attack' as const,
      formula: '1d20+4',
      purpose: 'esme attacks dutch-pellam',
      dc: null,
      ac: null,
      advantage: false,
      disadvantage: false,
    };
    expect(targets(accept('', { roll_requests: [roll] }))).toEqual([]);
  });

  test('darts split with a dead one: nothing is cast, and the player hears who is dead', () => {
    const words = 'I cast Magic Missile at Dutch Pellam and Aldous Crane';
    const accepted = accept(words, {}, undefined, ['magic-missile']);
    expect(accepted.response.text).toBe('Dutch Pellam is already dead. Who do you aim at?');
    expect(targets(accepted)).toEqual([]);
    // The living one has the same name: he is not called dead.
    const shared = 'I cast Magic Missile at Dutch Pellam and the dragon';
    expect(accept(shared, {}, 'Dutch Pellam', ['magic-missile']).response.text).toBe(
      'Who do you aim at?',
    );
  });

  test('a healing spell on a dead one says that he is dead, and casts nothing', () => {
    const accepted = accept('I cast Cure Wounds on Dutch Pellam', {}, undefined, ['cure-wounds']);
    expect(accepted.response.text).toBe(
      'Dutch Pellam is dead, and a healing spell does not bring back the dead. Who do you heal?',
    );
    expect(accepted.response.combat_actions).toEqual([]);
  });

  test('a burst at a dead one asks, and one that the DM aimed at a point goes off', () => {
    const words = 'I cast Fireball at Dutch Pellam';
    expect(accept(words, {}, undefined, ['fireball']).response.text).toBe(
      'Dutch Pellam is already dead. Who do you aim at?',
    );
    const burst = {
      actor_id: 'esme',
      action_type: 'cast_spell' as const,
      spell_id: 'fireball',
      slot_level: 3,
      origin: { x: 7, y: 4 },
      direction: null,
    };
    const aimedBurst = accept(words, { combat_actions: [burst] }, undefined, ['fireball']);
    expect(aimedBurst.response.combat_actions).toEqual([burst]);
  });

  const asks = (accepted: ReturnType<typeof accept>, name = 'Dutch Pellam') => {
    expect(accepted.response.text).toBe(`${name} is already dead. Who do you aim at?`);
    expect(targets(accepted)).toEqual([]);
  };
  const atAldous = { combat_actions: [{ ...aimed, target_ids: ['aldous-crane'] }] };

  test.each([
    'I attack Dutch',
    'I attack Pellam!',
    'I stab poor old Dutch with my sword',
    'I swing my sword at dutch again',
    "I stab Dutch's heart",
    'I drive my sword into the heart of Dutch',
    'I draw my sword and attack Dutch',
    'I draw my sword and attack Dutch Pellam',
    'I attack the dead Dutch',
    'I attack the body of Dutch',
    "I hack at Dutch Pellam's corpse",
    'I stab the lifeless body of Dutch Pellam',
  ])('a part of his name, or his body, is still him: %s', (words) => {
    asks(accept(words, atAldous));
    // With no attack from the model, words that no reader takes for one stay no attack.
    if (words.includes('draw')) expect(targets(accept(words))).toEqual([]);
    else asks(accept(words));
  });

  test.each([
    'I attack the dead goblin',
    'I attack the body of the goblin',
    "I stab the goblin's corpse",
    'I attack goblin 1',
    'I attack goblin one',
    // He is not dead, but the words say so: ask.
    'I attack the dead goblin 2',
  ])('with a living one of the same name the player hears which one is dead: %s', (words) => {
    asks(acceptTwo('Goblin', 'Goblin', words), 'Goblin 1');
  });

  test.each([
    ['I attack the goblin', 'Goblin', 'Goblin', 'goblin-2'],
    ['I attack goblin 2', 'Goblin', 'Goblin', 'goblin-2'],
    ['I attack Dutch', 'Dutch Pellam', 'Dutch Orlan', 'dutch-orlan'],
    ['I attack the captain', 'Bandit Captain', 'Guard Captain', 'guard-captain'],
    ['I attack the dead knight', 'Knight', 'Dead Knight', 'dead-knight'],
    ['I attack the orc beside the dead goblin', 'Goblin', 'Orc', 'orc'],
    ['I attack over the body of the goblin', 'Goblin', 'Orc', 'orc'],
    ['I loot the dead goblin. I attack!', 'Goblin', 'Orc', 'orc'],
    // A word of his name that is an ordinary word here.
    ['I swing my sword', 'Keeper of the Sword', 'Orc', 'orc'],
    ['I attack from the tower', 'Tower Guard', 'Orc', 'orc'],
    ['I attack from the old bridge', 'Old Tom', 'Orc', 'orc'],
    ['I attack in the name of Tom', 'Old Tom', 'Orc', 'orc'],
    ['I attack with my guard up', 'Tower Guard', 'Orc', 'orc'],
    ['I attack the beast', 'Shadow Beast', 'Wolf', 'wolf'],
  ])('the living one is struck: "%s" (dead %s, living %s)', (words, deadOne, living, slug) => {
    expect(targets(acceptTwo(deadOne, living, words))).toEqual([[slug]]);
  });

  test('areas and split darts at a dead one that shares its name', () => {
    const two = (words: string, spell: string) => acceptTwo('Goblin', 'Goblin', words, [spell]);
    asks(two('I cast Burning Hands at the dead goblin', 'burning-hands'), 'Goblin 1');
    expect(
      two('I cast Burning Hands east over the dead goblin', 'burning-hands').response
        .combat_actions,
    ).toEqual([expect.objectContaining({ direction: { x: 2, y: 0 } })]);
    // The number must not be dropped: goblin 1 is not the living goblin 2.
    asks(two('I cast Magic Missile at goblin 1 and goblin 2', 'magic-missile'), 'Goblin 1');
    // The name of the spell is not the Burning Man.
    expect(
      acceptTwo('Burning Man', 'Orc', 'I cast Burning Hands', ['burning-hands']).response.text,
    ).toBe('Who do you aim at?');
  });

  test('a very long message is read at once', () => {
    const started = performance.now();
    accept('I attack the dead old '.repeat(500));
    accept('the body of the dead '.repeat(500) + 'I attack Dutch');
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
