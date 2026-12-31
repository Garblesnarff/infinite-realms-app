/**
 * #2271: Inflict Wounds, Blight and Shatter are also ordinary words. When the hero has the spell, a sentence
 * that names it keeps the model's cast; without the spell the words are a swing.
 */
import { describe, expect, test } from 'bun:test';

import { acceptWhateverWasEmitted } from '../accept-attack-dialects.js';
import { buildTacticalPrompt } from '../prompt.js';

import type { DMResponse } from '../../services/dm/dm-response-schema.js';
import type { MapEntity, TacticalMap } from '../types.js';

const at = (id: string, name: string, x: number, type: MapEntity['type']): MapEntity => ({
  id,
  name,
  x,
  y: 1,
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
  entities: [at('adda', 'Adda', 1, 'pc'), at('goblin', 'Goblin', 2, 'monster')],
};
const PROMPT = `<tactical_context>\n${buildTacticalPrompt(map, 'adda')}\n</tactical_context>\n<immutable_game_state>{"isInCombat":true}</immutable_game_state>`;

const accept = (words: string | undefined, reply: Partial<DMResponse>, held: string[]) =>
  acceptWhateverWasEmitted(
    {
      text: 'Dark light gathers.',
      combat_transition: 'none',
      narration_segments: [],
      roll_requests: [],
      combat_actions: [],
      map_actions: [],
      options: [],
      damage: null,
      ...reply,
    } as unknown as DMResponse,
    PROMPT,
    true,
    words,
    held,
  ).response.combat_actions.map((action) => [action.action_type, action.spell_id ?? null]);

const cast = (spell_id: string) => ({
  actor_id: 'adda',
  action_type: 'cast_spell' as const,
  target_ids: ['goblin'],
  weapon_id: null,
  spell_id,
  slot_level: null,
  movement_feet: 0,
});

describe('a spell whose name is an ordinary word (#2271)', () => {
  test.each([
    ['I attack the goblin with Inflict Wounds', 'inflict-wounds'],
    ['I strike the goblin with Blight', 'blight'],
  ])('%s keeps the cast of %s', (words, id) => {
    expect(accept(words, { combat_actions: [cast(id)] }, [id])).toEqual([['cast_spell', id]]);
  });

  test('a roll that the model asks for by the name of the spell is the spell', () => {
    const roll_requests = [
      { type: 'attack', formula: '1d20+5', purpose: 'Inflict Wounds against the goblin' },
    ] as never;
    expect(accept(undefined, { roll_requests }, ['inflict-wounds'])).toEqual([
      ['cast_spell', 'inflict-wounds'],
    ]);
  });

  test('"I inflict wounds on the goblin with my mace" is a swing, also for a hero with the spell', () => {
    expect(
      accept('I attack the goblin and inflict wounds with my mace', {}, ['inflict-wounds']),
    ).toEqual([['attack', null]]);
  });

  test.each([
    "I shatter the goblin's shield with my mace",
    'I smash the goblin and shatter its bones',
    'Shatter the goblin!',
  ])('"%s" is a swing, also for a hero with Shatter', (words) => {
    const swing = { ...cast(''), action_type: 'attack' as const, spell_id: null };
    expect(accept(words, { combat_actions: [swing as never] }, ['shatter'])).toEqual([
      ['attack', null],
    ]);
  });
});
