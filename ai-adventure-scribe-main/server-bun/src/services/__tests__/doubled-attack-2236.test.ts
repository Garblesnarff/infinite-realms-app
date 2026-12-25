/**
 * #2236: one typed attack is one attack. Hetzner's live test (12-24, on #2253) saw it come back as
 * two attack actions for the hero on three builds; the engine refused the second, and the story
 * said that the action was not resolved.
 */
import { afterAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { logger } from '../../lib/logger.js';
import { claimFirstOffenseHint } from '../../tactical/encounter-hints.js';
import { assignEntitySlugs } from '../../tactical/identity.js';
import { buildTacticalPrompt } from '../../tactical/prompt.js';
import { enforceCombatTransitionContract } from '../combat-transition-enforcement.js';
import { LLMProviderService } from '../llm-provider-service.js';

import type { MapEntity, TacticalMap } from '../../tactical/types.js';
import type { DMResponse } from '../dm/dm-response-schema.js';

const logs: Array<Record<string, unknown>> = [];
const keep = ((entry: Record<string, unknown>) => void logs.push(entry)) as never;
const generate = spyOn(LLMProviderService, 'generate');
const spies = [
  spyOn(logger, 'warn').mockImplementation(keep),
  spyOn(logger, 'error').mockImplementation(keep),
  spyOn(logger, 'info').mockImplementation(keep),
];

const HERO_ID = '11111111-1111-4111-8111-111111111111';
const GOBLIN_ID = '22222222-2222-4222-8222-222222222222';

const seat = (id: string, name: string, x: number, type: 'pc' | 'monster'): MapEntity => ({
  id,
  name,
  x,
  y: 1,
  size: 'medium',
  type,
  speedFeet: 30,
  movementRemaining: 30,
});

/** The request of a fight turn: digest, turn order and game state, as the client builds them. */
const promptFor = (foes: string[], holder: 'hero' | 'foe' = 'hero'): string => {
  const entities = assignEntitySlugs([
    seat(HERO_ID, 'Marta', 1, 'pc'),
    ...foes.map((name, index) => seat(`${GOBLIN_ID}${index || ''}`, name, 2 + index, 'monster')),
  ]);
  const map: TacticalMap = {
    id: 'map',
    sessionId: 'session',
    width: 12,
    height: 4,
    round: 1,
    sceneDescription: 'test',
    cells: Array.from({ length: 4 }, () =>
      Array.from({ length: 12 }, () => ({
        terrain: 'floor' as const,
        blocksMovement: false,
        blocksSight: false,
        cover: 0 as const,
        elevation: 0,
      })),
    ),
    entities,
  };
  const active = entities[holder === 'hero' ? 0 : 1];
  const order = entities.map(
    (entity, index) =>
      `${entity === active ? '→' : ' '} ${index + 1}. ${entity.slug} | ${entity.name} | 9/12 HP | action:available${entity === active ? ' | CURRENT TURN' : ''} | role:${entity.type === 'pc' ? 'player' : 'hostile'}`,
  );
  const state = {
    isInCombat: true,
    encounterId: 'enc-2236',
    currentTurnPlayerId: active.id,
    participants: entities.map(({ id, name }) => ({ id, name })),
  };
  return (
    `<tactical_context>\n${buildTacticalPrompt(map, active.id)}\n\n<turn_order round="1">\n${order.join('\n')}\n</turn_order>\n</tactical_context>\n` +
    `<immutable_game_state>${JSON.stringify(state)}</immutable_game_state>`
  );
};

const attack = (actor_id: string, target: string, weapon_id: string | null = null) => ({
  actor_id,
  action_type: 'attack' as const,
  target_ids: [target],
  weapon_id,
  spell_id: null,
  slot_level: null,
  movement_feet: 0,
});

const send = async (options: {
  typed: string;
  actions: Array<ReturnType<typeof attack>>;
  rolls?: string[];
  foes?: string[];
  attacksLeft?: number | null;
  holder?: 'hero' | 'foe';
}) => {
  const heroAttacksLeft = async () => options.attacksLeft ?? null;
  const result = await enforceCombatTransitionContract({
    result: {
      text: JSON.stringify({
        text: 'Marta sets her feet.',
        narration_segments: [],
        roll_requests: (options.rolls ?? []).map((purpose) => ({
          type: 'attack',
          formula: '1d20',
          purpose,
        })),
        combat_transition: 'none',
        scene_spec: null,
        map_actions: [],
        handout_actions: [],
        combatants: [],
        combat_actions: options.actions,
      }),
      provider: 'openrouter',
    },
    prompt: promptFor(options.foes ?? ['Goblin'], options.holder),
    playerInput: options.typed,
    heroAttacksLeft,
    maxTokens: 4000,
    temperature: 0.9,
    provider: 'openrouter',
    responseSchema: { properties: { combat_transition: {}, roll_requests: {} } },
  });
  return (JSON.parse(result.text) as DMResponse).combat_actions as Array<ReturnType<typeof attack>>;
};

describe('one typed attack is one attack (#2236)', () => {
  beforeEach(() => {
    logs.length = 0;
    // The hint about attack rolls is given already, so no second model call is made.
    claimFirstOffenseHint('encounter:enc-2236');
    generate.mockReset();
    generate.mockImplementation((async () => {
      throw new Error('no second model call is expected');
    }) as never);
  });
  afterAll(() => {
    generate.mockRestore();
    for (const spy of spies) spy.mockRestore();
  });

  test('the model names the hero by the participant id: one attack, with the words of the player', async () => {
    const actions = await send({
      typed: 'I attack the goblin with my longsword',
      actions: [attack(HERO_ID, 'goblin', 'javelin')],
      attacksLeft: null,
    });
    expect(actions).toEqual([attack('marta', 'goblin', 'longsword')]);
  });

  test('the model writes the same attack two times: one attack, and the log says so', async () => {
    const actions = await send({
      typed: 'I draw my longsword and attack the goblin',
      actions: [attack('marta', 'goblin', 'longsword'), attack('marta', 'goblin', 'longsword')],
      attacksLeft: 1,
    });
    expect(actions).toEqual([attack('marta', 'goblin', 'longsword')]);
    expect(logs).toContainEqual(
      expect.objectContaining({ msg: 'DM_DOUBLED_ATTACK_DROPPED', dropped: 1, attacksLeft: 1 }),
    );
  });

  test.each([
    ['first', ['goblin-2', 'goblin-1'], 'goblin-2'],
    ['second', ['goblin-1', 'goblin-2'], 'goblin-2'],
    ['second, by its name', ['Goblin 1', 'Goblin 2'], 'Goblin 2'],
    ['second, by its participant id', [GOBLIN_ID, `${GOBLIN_ID}1`], `${GOBLIN_ID}1`],
  ])('two goblins, and the named one stands %s: that attack stays', async (_n, targets, kept) => {
    const actions = await send({
      typed: 'I draw my longsword and attack Goblin 2',
      foes: ['Goblin 1', 'Goblin 2'],
      actions: targets.map((target) => attack('marta', target)),
      attacksLeft: 1,
    });
    expect(actions.map((action) => action.target_ids)).toEqual([[kept]]);
  });

  test('no attack is at the named goblin: the first one stays', async () => {
    const actions = await send({
      typed: 'I draw my longsword and attack Goblin 2',
      foes: ['Goblin 1', 'Goblin 2', 'Goblin 3'],
      actions: [attack('marta', 'goblin-3'), attack('marta', 'goblin-1')],
      attacksLeft: 1,
    });
    expect(actions.map((action) => action.target_ids)).toEqual([['goblin-3']]);
  });

  test('two attack rolls for one swing are one attack', async () => {
    const actions = await send({
      typed: 'I draw my longsword and attack the goblin',
      actions: [],
      rolls: ['Marta attacks the goblin with longsword', 'Marta attacks the goblin'],
      attacksLeft: 1,
    });
    expect(actions).toEqual([attack('marta', 'goblin', 'longsword')]);
  });

  test.each<[string, string, number | null]>([
    ['Extra Attack has a second swing', 'I draw my longsword and attack the goblin', 2],
    ['the attacks left are not known', 'I draw my longsword and attack the goblin', null],
    ['the player asks for two', 'I draw my longsword and attack the goblin twice', 1],
    ['the other weapon', 'I draw my dagger and attack the goblin with my off-hand too', 1],
    ['two creatures are named', 'I draw my longsword and attack the goblin and the wolf', 1],
    ['a group is named', 'I draw my longsword and attack the beasts', 1],
  ])('both attacks stay when %s', async (_name, typed, attacksLeft) => {
    const written = [attack('marta', 'goblin'), attack('marta', 'wolf')];
    const actions = await send({ typed, foes: ['Goblin', 'Wolf'], actions: written, attacksLeft });
    expect(actions.map((action) => action.target_ids[0])).toEqual(['goblin', 'wolf']);
  });

  test('a creature that strikes two times on its own turn keeps both', async () => {
    const claws = [attack('goblin', 'marta'), attack('goblin', 'marta')];
    const actions = await send({
      typed: 'I wait',
      actions: claws,
      attacksLeft: 1,
      holder: 'foe',
    });
    expect(actions).toHaveLength(2);
  });
});
