/**
 * #2271: a typed Magic Missile or Eldritch Blast that names several enemies reaches the engine with
 * all of them. Anything that is not only a list of enemies keeps the old answer: "Who do you aim at?".
 */
import { describe, expect, test } from 'bun:test';

import { acceptWhateverWasEmitted } from '../accept-attack-dialects.js';
import { buildTacticalPrompt } from '../prompt.js';

import type { DMCombatAction, DMResponse } from '../../services/dm/dm-response-schema.js';
import type { MapEntity, TacticalMap } from '../types.js';

const at = (
  id: string,
  name: string,
  x: number,
  y: number,
  type: MapEntity['type'],
): MapEntity => ({
  id,
  name,
  x,
  y,
  size: 'medium',
  type,
  speedFeet: 30,
  movementRemaining: 30,
});

const map: TacticalMap = {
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
  entities: [
    at('adda', 'Adda', 1, 1, 'pc'),
    at('bram', 'Bram', 2, 1, 'pc'),
    at('goblin', 'Goblin', 5, 2, 'monster'),
    at('wolf', 'Wolf', 5, 5, 'monster'),
    at('orc', 'Orc', 6, 6, 'monster'),
  ],
};
const PROMPT = `<tactical_context>\n${buildTacticalPrompt(map, 'adda')}\n</tactical_context>\n<immutable_game_state>{"isInCombat":true}</immutable_game_state>`;

const typed = (words: string, spell_id: string) =>
  acceptWhateverWasEmitted(
    {
      text: 'Light gathers.',
      combat_transition: 'none',
      narration_segments: [],
      roll_requests: [],
      combat_actions: [
        {
          actor_id: 'adda',
          action_type: 'cast_spell',
          target_ids: ['goblin'],
          weapon_id: null,
          spell_id,
          slot_level: null,
          movement_feet: 0,
        },
      ],
      map_actions: [],
      options: [],
      damage: null,
    } as unknown as DMResponse,
    PROMPT,
    true,
    words,
  );

const targetsOf = (action: DMCombatAction | undefined): string[] =>
  action && 'target_ids' in action ? action.target_ids : [];

describe('a typed spell that names several enemies (#2271)', () => {
  test.each<[string, string[] | 'ask']>([
    ['I cast Magic Missile at the goblin', ['goblin']],
    ['I cast Magic Missile at the goblin and the wolf', ['goblin', 'wolf']],
    ['I cast magic missile at the wolf and at the goblin!', ['wolf', 'goblin']],
    ['Magic Missile on the goblin, the wolf, and the orc.', ['goblin', 'wolf', 'orc']],
    ['I cast Magic Missile at both the goblin and the wolf', ['goblin', 'wolf']],
    ['I cast Eldritch Blast at the goblin and the orc', ['goblin', 'orc']],
    ['I cast Eldritch Blast on Orc and Wolf', ['orc', 'wolf']],
    ['I cast Fire Bolt at the goblin and the wolf', 'ask'],
    ['I cast Magic Missile, two at the goblin and one at the wolf', 'ask'],
    ['I cast Magic Missile with two at the goblin and one at the wolf', 'ask'],
    ['I cast Eldritch Blast at the goblin and attack the wolf', 'ask'],
    ['I cast Eldritch Blast near the goblin and the wolf', 'ask'],
  ])('%s', (words, expected) => {
    const spell = /eldritch/i.test(words)
      ? 'eldritch-blast'
      : /fire/i.test(words)
        ? 'fire-bolt'
        : 'magic-missile';
    const { response, awaitingTarget } = typed(words, spell);
    if (expected === 'ask') {
      expect(awaitingTarget).toBe(true);
      expect(response.combat_actions).toEqual([]);
      return;
    }
    expect(awaitingTarget).toBeFalsy();
    expect(response.combat_actions).toHaveLength(1);
    expect(targetsOf(response.combat_actions[0])).toEqual(expected);
  });

  test.each([
    'I cast Magic Missile at the goblin and Bram',
    'I cast Magic Missile at the wolf and the dragon',
    'I cast Magic Missile at the wolf and dragon',
    'I cast Magic Missile at the wolf, the dragon',
    'I cast Magic Missile at the dragon and the wolf',
    'I cast Eldritch Blast at the wolf and myself',
    'I cast Magic Missile at the wolf and the wolf',
  ])('%s: a second name that is no enemy here is asked about', (words) => {
    const { response, awaitingTarget } = typed(
      words,
      /eldritch/i.test(words) ? 'eldritch-blast' : 'magic-missile',
    );
    expect(awaitingTarget).toBe(true);
    expect(response.combat_actions).toEqual([]);
  });

  test.each<[string, string[], number]>([
    [
      'I cast Magic Missile at the goblin and the wolf with a 2nd-level slot',
      ['goblin', 'wolf'],
      2,
    ],
    ['I cast Magic Missile at the goblin and the wolf at level 3', ['goblin', 'wolf'], 3],
    ['I cast Magic Missile at the goblin and the wolf', ['goblin', 'wolf'], 1],
    ['I cast Magic Missile at the goblin and step back', ['goblin'], 1],
    ['I cast Magic Missile at the goblin, aiming for its chest', ['goblin'], 1],
    ['I cast Magic Missile at the goblin and hope it dies', ['goblin'], 1],
  ])('%s', (words, targets, level) => {
    const [action] = typed(words, 'magic-missile').response.combat_actions;
    expect(targetsOf(action)).toEqual(targets);
    expect(action.slot_level).toBe(level);
  });

  test('500 repeats are read in under a second', () => {
    const started = performance.now();
    typed(`I cast Magic Missile at ${'the goblin and the wolf, '.repeat(500)}`, 'magic-missile');
    typed(`I cast Magic Missile at ${'the '.repeat(500)}`, 'magic-missile');
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
