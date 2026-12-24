/**
 * #2271: a healing spell the player typed reaches the engine with the player's own target, whatever
 * the model wrote. The board and the prompt are the real ones (`buildTacticalPrompt`).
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

const ADDA = at('adda', 'Adda', 1, 1, 'pc');
const BRAM = at('bram-stone', 'Bram Stone', 2, 1, 'pc');
const MERCY = at('mercy', 'Mercy', 6, 1, 'pc');
const GOBLIN = at('goblin', 'Goblin', 1, 2, 'monster');

const promptFor = (entities: MapEntity[]): string => {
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
    entities,
  };
  return `<tactical_context>\n${buildTacticalPrompt(map, 'adda')}\n</tactical_context>\n<immutable_game_state>{"isInCombat":true}</immutable_game_state>`;
};

/** What a model that did not listen writes: a swing at the goblin. */
const MODEL_SWING: DMCombatAction = {
  actor_id: 'adda',
  action_type: 'attack',
  target_ids: ['goblin'],
  weapon_id: 'mace',
  spell_id: null,
  slot_level: null,
  movement_feet: 0,
};

const reply = (combat_actions: DMCombatAction[]): DMResponse =>
  ({
    text: 'The light gathers.',
    combat_transition: 'none',
    narration_segments: [],
    roll_requests: [],
    combat_actions,
    map_actions: [],
    options: [],
    damage: null,
  }) as unknown as DMResponse;

const typed = (
  words: string,
  {
    party = [ADDA, BRAM],
    held = ['cure-wounds', 'healing-word'],
    actions = [MODEL_SWING],
  }: { party?: MapEntity[]; held?: string[]; actions?: DMCombatAction[] } = {},
) => acceptWhateverWasEmitted(reply(actions), promptFor([...party, GOBLIN]), true, words, held);

const heal = (spell_id: string, target_ids: string[], slot_level: number | null = null) => ({
  actor_id: 'adda',
  action_type: 'cast_spell',
  spell_id,
  slot_level,
  target_ids,
  weapon_id: null,
  movement_feet: 0,
});

describe('a typed healing spell (#2271)', () => {
  test.each([
    ['I cast Cure Wounds on Bram', heal('cure-wounds', ['bram-stone'])],
    ['I cast cure wounds on Bram Stone.', heal('cure-wounds', ['bram-stone'])],
    ['I kneel by Bram and cast cure wounds on him', heal('cure-wounds', ['bram-stone'])],
    ['I cast healing word on myself', heal('healing-word', ['adda'])],
    ['I heal myself', heal('cure-wounds', ['adda'])],
    ['I heal Bram!', heal('cure-wounds', ['bram-stone'])],
    ['I use a 2nd-level slot and cast Cure Wounds on Bram', heal('cure-wounds', ['bram-stone'], 2)],
    ['I cast Mass Healing Word', heal('mass-healing-word', ['adda', 'bram-stone'])],
  ])('%s', (words, action) => {
    const accepted = typed(words);
    expect(accepted.awaitingTarget).toBeFalsy();
    expect(accepted.response.combat_actions).toEqual([action as DMCombatAction]);
  });

  test('"I heal Mercy" at 25 feet takes Healing Word, because Cure Wounds is a touch', () => {
    expect(typed('I heal Mercy', { party: [ADDA, MERCY] }).response.combat_actions).toEqual([
      heal('healing-word', ['mercy']) as DMCombatAction,
    ]);
  });

  test('a hero alone needs no name, and with a companion the player is asked', () => {
    expect(typed('I cast Cure Wounds', { party: [ADDA] }).response.combat_actions).toEqual([
      heal('cure-wounds', ['adda']) as DMCombatAction,
    ]);
    const asked = typed('I cast Cure Wounds');
    expect(asked.awaitingTarget).toBe(true);
    expect(asked.response.text).toBe('Who do you heal?');
    expect(asked.response.combat_actions).toEqual([]);
  });

  test('an attack beside the spell stays, and the spell goes first', () => {
    const { response } = typed(
      'I cast Healing Word on Bram, then I attack the goblin with my mace',
    );
    expect(response.combat_actions.map((action) => [action.action_type, action.spell_id])).toEqual([
      ['cast_spell', 'healing-word'],
      ['attack', null],
    ]);
  });

  test("the model's own target and slot: the target is the player's, the slot is kept", () => {
    const model = heal('cure-wounds', ['goblin'], 3) as DMCombatAction;
    expect(
      typed('I cast Cure Wounds on Bram', { actions: [model] }).response.combat_actions,
    ).toEqual([heal('cure-wounds', ['bram-stone'], 3) as DMCombatAction]);
  });

  test.each([
    'I ask Mercy to cast Cure Wounds on Bram',
    'Should I cast Cure Wounds on Bram?',
    "I don't cast Cure Wounds",
    'If Bram falls, I cast Cure Wounds on him',
    'I drink a potion to heal myself',
    'I use Lay on Hands to heal Bram',
    'I tell Bram that the Cure Wounds scroll is in my bag',
    'I bathe in the healing light',
    'I step toward the heal-all plant',
    'I cast Cure Wounds [spell_id=cure-wounds, spell_level=level 1].',
    '',
    `I look at the ${'very '.repeat(500)}old wall`,
  ])('is not one: %.60s', (words) => {
    const accepted = typed(words, { actions: [] });
    expect(accepted.response.combat_actions.filter((action) => action.spell_id)).toEqual([]);
    expect(accepted.awaitingTarget).toBeFalsy();
  });

  test('"I heal myself" from a hero with no healing spell stays with the storyteller', () => {
    const accepted = typed('I heal myself', { held: [], actions: [] });
    expect(accepted.response.combat_actions).toEqual([]);
  });

  test('500 repeats of the words are read in under 200 ms', () => {
    const started = performance.now();
    typed('I heal and cast cure and heal '.repeat(500));
    expect(performance.now() - started).toBeLessThan(200);
  });
});
