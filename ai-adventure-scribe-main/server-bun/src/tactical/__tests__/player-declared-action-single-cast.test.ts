/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-non-null-assertion, @typescript-eslint/explicit-function-return-type */
import { describe, expect, test } from 'bun:test';

import { groundPlayerDeclaredAction } from '../player-declared-action.js';
import { buildTacticalPrompt } from '../prompt.js';

import type { DMResponse } from '../../services/dm/dm-response-schema.js';
import type { TacticalMap } from '../types.js';

/*
 * Coverage proof for #1391 path 5 (passes on main). When a typed cast arrives in combat, the
 * server grounds the reply: every attack or cast of the active player is replaced by the one the
 * player typed, so a model that lists the cast twice still sends the engine one. The last test
 * pins the known gap: with no tactical digest the grounding declines and the doubled cast stays.
 */

const board = (): TacticalMap => ({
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
    {
      id: 'rook',
      name: 'Rook',
      x: 1,
      y: 1,
      size: 'medium',
      type: 'pc',
      speedFeet: 30,
      movementRemaining: 30,
    },
    {
      id: 'goblin',
      name: 'Goblin',
      x: 7,
      y: 7,
      size: 'medium',
      type: 'monster',
      speedFeet: 30,
      movementRemaining: 30,
    },
  ],
});

const promptFor = (map: TacticalMap): string =>
  `<tactical_context>\n${buildTacticalPrompt(map, 'rook')}\n</tactical_context>\n<immutable_game_state>{"isInCombat":true}</immutable_game_state>`;

const response = (overrides: Partial<DMResponse> = {}): DMResponse => ({
  text: 'Rook casts a spell.',
  narration_segments: [],
  roll_requests: [],
  combat_transition: 'none',
  scene_spec: null,
  map_actions: [],
  handout_actions: [],
  combatants: [],
  combat_actions: [],
  ...overrides,
});

const npcAttack = {
  actor_id: 'goblin',
  action_type: 'attack' as const,
  target_ids: ['rook'],
  weapon_id: null,
  spell_id: null,
  slot_level: null,
  movement_feet: 0,
};

const playerCast = (spellId: string, extra: Record<string, unknown> = {}) => ({
  actor_id: 'rook',
  action_type: 'cast_spell' as const,
  target_ids: ['goblin'],
  spell_id: spellId,
  slot_level: spellId === 'burning-hands' ? 1 : null,
  weapon_id: null,
  movement_feet: 0,
  ...extra,
});

describe('typed cast grounding (#1391 path 5)', () => {
  const prompt = promptFor(board());

  test('a) a typed single-target cast listed twice grounds to one cast_spell for the player; NPC actions are kept', () => {
    const result = groundPlayerDeclaredAction(
      response({
        combat_actions: [npcAttack, playerCast('fire-bolt'), playerCast('fire-bolt')],
      }),
      prompt,
      'I cast Fire Bolt at Goblin',
    );
    expect(result).not.toBeNull();
    const actions = result!.response.combat_actions;
    const playerCasts = actions.filter(
      (a) => a.actor_id === 'rook' && a.action_type === 'cast_spell',
    );
    expect(playerCasts).toHaveLength(1);
    expect(playerCasts[0]).toMatchObject({ spell_id: 'fire-bolt', target_ids: ['goblin'] });
    expect(actions.some((a) => a.actor_id === 'goblin' && a.action_type === 'attack')).toBe(true);
  });

  test('b) a typed cone listed twice grounds to one cast_spell with an origin and direction', () => {
    const result = groundPlayerDeclaredAction(
      response({
        combat_actions: [
          playerCast('burning-hands', { target_ids: ['goblin'] }),
          playerCast('burning-hands', { target_ids: ['goblin'] }),
        ],
      }),
      prompt,
      'I cast Burning Hands at Goblin',
    );
    expect(result).not.toBeNull();
    const actions = result!.response.combat_actions;
    const playerCasts = actions.filter(
      (a) => a.actor_id === 'rook' && a.action_type === 'cast_spell',
    );
    expect(playerCasts).toHaveLength(1);
    expect(playerCasts[0].spell_id).toBe('burning-hands');
    expect((playerCasts[0] as any).origin).toBeTruthy();
    expect((playerCasts[0] as any).direction).toBeTruthy();
  });

  const grounded = (combat_actions: unknown[], words: string) =>
    groundPlayerDeclaredAction(
      response({ combat_actions: combat_actions as DMResponse['combat_actions'] }),
      prompt,
      words,
    );
  const own = (result: ReturnType<typeof grounded>) =>
    result!.response.combat_actions.filter((action) => action.actor_id === 'rook');

  test('a typed burst goes to the square of the named creature (#2271)', () => {
    const twice = [playerCast('fireball'), playerCast('fireball')];
    expect(own(grounded(twice, 'I cast Fireball at Goblin'))).toEqual([
      expect.objectContaining({ spell_id: 'fireball', origin: { x: 7, y: 7 }, direction: null }),
    ]);
  });

  test("a typed burst keeps the model's own point, and asks for an aim when there is none", () => {
    const { target_ids: _names, ...area } = playerCast('fireball', {
      origin: { x: 5, y: 6 },
      direction: null,
    });
    expect(own(grounded([area], 'I cast Fireball between them'))).toEqual([
      expect.objectContaining({ spell_id: 'fireball', origin: { x: 5, y: 6 } }),
    ]);
    const asked = grounded([playerCast('fireball')], 'I cast Fireball');
    expect(asked?.awaitingTarget).toBe(true);
    expect(own(asked)).toEqual([]);
  });

  test.each([
    ['I cast Lightning Bolt at Goblin', 'lightning-bolt', { x: 6, y: 6 }],
    ['I cast Thunderwave to the east', 'thunderwave', { x: 1, y: 0 }],
    ['I cast Cone of Cold south', 'cone-of-cold', { x: 0, y: 1 }],
  ])('%s: from the hero, in that direction', (words, id, direction) => {
    expect(own(grounded([playerCast(id)], words))).toEqual([
      expect.objectContaining({ spell_id: id, origin: { x: 1, y: 1 }, direction }),
    ]);
  });

  test('known gap (#1391 path 5): with no tactical digest, a doubled cast passes through ungrounded', () => {
    const doubled = response({
      combat_actions: [playerCast('fire-bolt'), playerCast('fire-bolt')],
    });
    // No <tactical_context> means no active actor to ground against: the function declines, so
    // the reply keeps both casts and the client submits each one (the second is refused).
    const noDigest = '<immutable_game_state>{"isInCombat":true}</immutable_game_state>';
    expect(groundPlayerDeclaredAction(doubled, noDigest, 'I cast Fire Bolt at Goblin')).toBeNull();
  });
});
