import { describe, expect, it, mock } from 'bun:test';
import { Elysia } from 'elysia';

// #823: the real active-combat LLM route must honor the player's aim and weapon,
// or ask for a target, instead of accepting the provider fixture's dagger attack.

let generatedPrompts: string[] = [];
let modelReply = '';

import { createDmResponseSchema } from '../../../services/dm/dm-response-schema.js';
import { buildTacticalPrompt } from '../../../tactical/prompt.js';

import type { TacticalMap } from '../../../tactical/types.js';

// The live encounter the mocked service returns. Tests set `mockActiveEncounter`
// before each request; undefined means no fight is active.
let mockActiveEncounter: { id: string } | undefined;

// The caller owns the session here; session-owner.real-db.test.ts has the owner check itself.
mock.module('../../../services/session/session-owner.js', () => ({
  ownsSession: async () => true,
}));
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId: 'defense-user', email: 'defense@example.test', plan: 'free' },
    error: null,
  }),
}));
const testLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => testLogger,
};
mock.module('../../../lib/logger.js', () => ({
  logger: testLogger,
  combatLogger: testLogger,
  spellLogger: testLogger,
  progressionLogger: testLogger,
  errorLogSerializers: {},
  default: testLogger,
}));
mock.module('../../../middleware/admin.js', () => ({ isAdmin: () => false }));
mock.module('../../../middleware/rate-limit.js', () => ({
  planRateLimit: () => new Elysia({ name: 'test-plan-rate-limit' }),
}));
mock.module('../../../services/ai-usage-service.js', () => ({
  AIUsageService: {
    checkQuotaAndConsume: async () => ({
      allowed: true,
      remaining: 99,
      resetAt: new Date(Date.now() + 60_000),
    }),
    recordProviderUsage: async () => {},
  },
}));
mock.module('../../../services/llm-provider-service.js', () => ({
  LLMProviderService: {
    generate: async (args: { prompt: string }) => {
      generatedPrompts.push(args.prompt);
      return { text: modelReply, provider: 'openrouter', model: 'test/model' };
    },
  },
}));
// Mock the combat encounter service: the fixture below follows the real producer,
// CombatEncounterService.getActiveEncounter
// (server-bun/src/services/combat/combat-encounter-service.ts), which selects the
// active combatEncounters row for the session.
mock.module('../../../services/combat/combat-encounter-service.js', () => ({
  CombatEncounterService: {
    getLatestConcludedEncounter: async () => undefined,
    getActiveEncounter: async () => mockActiveEncounter,
  },
}));

// Route contract tests stub persistence; roll serialization is exercised with real PostgreSQL.
mock.module('../../../services/session/session-message-service.js', () => ({
  SessionMessageService: {
    withRollTurn: async (
      _sessionId: string,
      _userId: string,
      _playerInput: string | undefined,
      _rollId: string | undefined,
      _replyId: string | undefined,
      generate: () => Promise<unknown>,
    ) => generate(),
  },
}));

const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
// #1344: the generate handler re-resolves the plan strictly; the auth stub's
// plan is what the strict lookup must return here.
mock.module('../../../lib/user-plan.js', () => ({
  resolveUserPlanStrict: async () => 'free',
}));
const { llmRoutes } = await import('../llm.js');
const app = createRequestPipelineApp().use(llmRoutes);

const postGenerate = (body: Record<string, unknown>): Promise<Response> =>
  app.handle(
    new Request('http://localhost/v1/llm/generate', {
      method: 'POST',
      headers: { authorization: 'Bearer <redacted>', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );

// Wire body the client really sends (src/infrastructure/api/rest-client.ts
// LlmApiClient.generateText via src/services/ai-service.ts chatWithDM). Note: no
// combatEntry — the client only sends it when combat is NOT active.
const dmTurnBody = (playerInput: string): Record<string, unknown> => ({
  prompt: 'The fight rages on.',
  player_input: playerInput,
  maxTokens: 8192,
  temperature: 0.9,
  provider: 'openrouter',
  requestType: 'user',
  sessionId: 'session-defense-1',
});

const map: TacticalMap = {
  id: 'map',
  sessionId: 'session-defense-1',
  width: 12,
  height: 12,
  round: 1,
  sceneDescription: '',
  cells: Array.from({ length: 12 }, () =>
    Array.from({ length: 12 }, () => ({
      terrain: 'floor',
      blocksMovement: false,
      blocksSight: false,
      cover: 0,
      elevation: 0,
    })),
  ),
  entities: [
    {
      id: 'hero',
      name: 'Hero',
      type: 'pc',
      x: 1,
      y: 1,
      size: 'medium',
      speedFeet: 30,
      movementRemaining: 30,
    },
    {
      id: 'cultist-1',
      name: 'Cultist 1',
      type: 'monster',
      x: 2,
      y: 1,
      size: 'medium',
      speedFeet: 30,
      movementRemaining: 30,
    },
    {
      id: 'cultist-3',
      name: 'Cultist 3',
      type: 'monster',
      x: 3,
      y: 3,
      size: 'medium',
      speedFeet: 30,
      movementRemaining: 30,
    },
  ],
};
const envelope = () => ({
  text: 'The cultists watch you.',
  narration_segments: [],
  roll_requests: [],
  combat_transition: 'none',
  combat_actions: [
    {
      actor_id: 'hero',
      action_type: 'attack',
      target_ids: ['cultist-1'],
      weapon_id: 'dagger',
      spell_id: null,
      slot_level: null,
      movement_feet: 0,
    },
  ],
  combatants: [],
  scene_spec: null,
  map_actions: [],
  handout_actions: [],
  options: [],
});
const turn = async (
  words: string,
  board: TacticalMap = map,
  reply: string = JSON.stringify(envelope()),
) => {
  mockActiveEncounter = { id: 'encounter-defense-1' };
  generatedPrompts = [];
  modelReply = reply;
  const response = await postGenerate({
    ...dmTurnBody(words),
    prompt: `<tactical_context>\n${buildTacticalPrompt(board, 'hero')}\n</tactical_context>\n<immutable_game_state>{"isInCombat":true,"encounterId":"encounter-defense-1"}</immutable_game_state>`,
    responseSchema: createDmResponseSchema(),
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { text: string };
  expect(generatedPrompts).toHaveLength(1);
  return JSON.parse(body.text);
};

describe('#823 player aim on the real LLM route (provider stub, no model calls)', () => {
  it('asks who to aim at rather than auto-targeting a creature for Burning Hands', async () => {
    const result = await turn('I cast Burning Hands');
    expect(result.text).toBe('Who do you aim at?');
    expect(result.combat_actions).toEqual([]);
    expect(result.roll_requests).toEqual([]);
  });
  it('asks who to aim at rather than auto-targeting Cultist 3 for Fire Bolt', async () => {
    const result = await turn('I cast Fire Bolt');
    expect(result.text).toBe('Who do you aim at?');
    expect(result.combat_actions).toEqual([]);
  });
  it('aims the cone at the named creature from the caster, not the nearest hostile', async () => {
    const result = await turn('I cast Burning Hands at Cultist 3');
    expect(result.combat_actions).toEqual([
      {
        actor_id: 'hero',
        action_type: 'cast_spell',
        spell_id: 'burning-hands',
        slot_level: 1,
        origin: { x: 1, y: 1 },
        direction: { x: 2, y: 2 },
      },
    ]);
  });
  it('accepts a compass direction for a cone', async () => {
    const result = await turn('I cast Burning Hands northeast');
    expect(result.combat_actions[0].direction).toEqual({ x: 1, y: -1 });
  });
  it('keeps Fire Bolt on its named target', async () => {
    const result = await turn('I cast Fire Bolt at Cultist 3');
    expect(result.combat_actions[0]).toMatchObject({
      spell_id: 'fire-bolt',
      target_ids: ['cultist-3'],
      weapon_id: null,
    });
  });
  it('replaces the model dagger with the declared quarterstaff', async () => {
    const result = await turn('I strike Cultist 3 with my quarterstaff');
    expect(result.combat_actions[0]).toMatchObject({
      action_type: 'attack',
      weapon_id: 'quarterstaff',
      target_ids: ['cultist-3'],
    });
    expect(result.roll_requests).toEqual([]);
  });
  it('does not invent a named weapon when the player only declares an attack', async () => {
    const result = await turn('I attack Cultist 3');
    expect(result.combat_actions[0]).toMatchObject({
      action_type: 'attack',
      weapon_id: null,
      target_ids: ['cultist-3'],
    });
  });
  it('keeps an explicit punch unarmed instead of using the model dagger', async () => {
    const result = await turn('I punch Cultist 3');
    expect(result.combat_actions[0]).toMatchObject({
      action_type: 'attack',
      weapon_id: 'unarmed-strike',
      target_ids: ['cultist-3'],
    });
  });
  it.each(['I attack', 'I punch'])(
    'asks for a target instead of queuing the model dagger: %s',
    async (words) => {
      const result = await turn(words);
      expect(result.text).toBe('Who do you aim at?');
      expect(result.combat_actions).toEqual([]);
      expect(result.roll_requests).toEqual([]);
    },
  );
});

// Hark N2-003 (#1171). The id `knight` is what "the knight" matches; the display name is
// what "Static Knight" matches. The model's reply is the unasked dagger from #823.
const knightMap: TacticalMap = {
  ...map,
  entities: [
    map.entities[0],
    {
      id: 'knight',
      name: 'Static Knight',
      type: 'monster',
      x: 2,
      y: 1,
      size: 'medium',
      speedFeet: 30,
      movementRemaining: 30,
    },
  ],
};

describe('#1171 a typed non-engine cast is not a weapon attack', () => {
  it('replaces the model dagger with the declared Charm Person cast', async () => {
    const result = await turn('I cast Charm Person on the Static Knight', knightMap);
    expect(result.combat_actions).toEqual([
      {
        actor_id: 'hero',
        action_type: 'cast_spell',
        spell_id: 'charm-person',
        slot_level: 1,
        target_ids: ['knight'],
        weapon_id: null,
        movement_feet: 0,
      },
    ]);
    expect(result.roll_requests).toEqual([]);
    expect(JSON.stringify(result.combat_actions)).not.toContain('dagger');
  });

  it('does not translate a dagger attack roll_request into a weapon attack', async () => {
    const result = await turn(
      'I cast Charm Person on the Static Knight',
      knightMap,
      JSON.stringify({
        ...envelope(),
        combat_actions: [],
        roll_requests: [
          {
            type: 'attack',
            formula: '1d20+4',
            purpose: 'Dagger attack against the Static Knight',
            dc: null,
            ac: 16,
            advantage: false,
            disadvantage: false,
          },
        ],
      }),
    );
    expect(result.combat_actions).toEqual([
      expect.objectContaining({ action_type: 'cast_spell', spell_id: 'charm-person' }),
    ]);
    expect(
      result.combat_actions.some(
        (action: { action_type: string }) => action.action_type === 'attack',
      ),
    ).toBe(false);
    expect(result.roll_requests).toEqual([]);
  });

  it('still resolves Fire Bolt at the knight as a spell attack', async () => {
    const result = await turn('I cast Fire Bolt at the knight', knightMap);
    expect(result.combat_actions[0]).toMatchObject({
      action_type: 'cast_spell',
      spell_id: 'fire-bolt',
      target_ids: ['knight'],
      weapon_id: null,
    });
  });

  it('still treats "I attack with my dagger" as a weapon attack', async () => {
    const untargeted = await turn('I attack with my dagger', knightMap);
    expect(untargeted.text).toBe('Who do you aim at?');
    expect(untargeted.combat_actions).toEqual([]);

    const aimed = await turn('I attack the Static Knight with my dagger', knightMap);
    expect(aimed.combat_actions[0]).toMatchObject({
      action_type: 'attack',
      weapon_id: 'dagger',
      target_ids: ['knight'],
    });
  });

  it('keeps a dagger the player also declared beside the narrated cast', async () => {
    const result = await turn(
      'I cast Charm Person on the Static Knight and I attack the Static Knight with my dagger',
      knightMap,
    );
    expect(result.combat_actions[0]).toMatchObject({
      action_type: 'attack',
      weapon_id: 'dagger',
      target_ids: ['knight'],
    });
  });
});

// Hark N3-097 (#612). The model answered a typed longsword attack with a miss and no
// roll. The route under test is POST /v1/llm/generate, the same one the client uses.
const veteranMap: TacticalMap = {
  ...map,
  entities: [
    map.entities[0],
    {
      id: 'veteran',
      name: 'Veteran',
      type: 'monster',
      x: 2,
      y: 1,
      size: 'medium',
      speedFeet: 30,
      movementRemaining: 30,
    },
  ],
};

describe('#612 a declared longsword attack is rolled, not narrated as a miss', () => {
  const expectUnrolledLongsword = (result: {
    combat_actions: unknown[];
    roll_requests: unknown[];
    text: string;
    damage?: { amount: number; source: string } | null;
    combatants?: unknown[];
  }): void => {
    expect(result.combat_actions).toEqual([
      expect.objectContaining({
        action_type: 'attack',
        actor_id: 'hero',
        weapon_id: 'longsword',
        target_ids: ['veteran'],
      }),
    ]);
    expect(result.roll_requests).toEqual([]);
    expect(result.damage ?? null).toBeNull();
    expect(result.combatants ?? []).toEqual([]);
    expect(result.text.trim().length).toBeGreaterThan(0);
    expect(result.text).not.toMatch(/\bmiss(?:es|ed|ing)?\b/i);
    expect(result.text).not.toMatch(/\b(hits?|strikes?|damage[ds]?)\b/i);
  };

  it('turns "I attack the Veteran with my longsword" into an engine attack with no miss prose', async () => {
    const result = await turn(
      'I attack the Veteran with my longsword',
      veteranMap,
      JSON.stringify({
        ...envelope(),
        text: 'The Veteran waits. Your longsword swings and misses the Veteran.',
        combat_actions: [],
        roll_requests: [],
      }),
    );
    expectUnrolledLongsword(result);
    expect(result.text).toContain('The Veteran waits.');
  });

  it('drops a fabricated hit and does not apply its damage', async () => {
    const result = await turn(
      'I attack the Veteran with my longsword',
      veteranMap,
      JSON.stringify({
        ...envelope(),
        text: 'Your longsword hits the Veteran for 6 damage.',
        damage: { amount: 6, source: 'longsword' },
        combat_actions: [],
        roll_requests: [
          {
            type: 'damage',
            formula: '1d8+3',
            purpose: 'longsword',
            dc: null,
            ac: null,
            advantage: false,
            disadvantage: false,
          },
        ],
      }),
    );
    expectUnrolledLongsword(result);
    expect(result.text).toBe('The attack waits on your roll.');
  });

  it('keeps a reply when the model wrote only the miss', async () => {
    const result = await turn(
      'I attack the Veteran with my longsword',
      veteranMap,
      JSON.stringify({
        ...envelope(),
        text: 'Your longsword swings and misses the Veteran.',
        combat_actions: [],
        roll_requests: [],
      }),
    );
    expectUnrolledLongsword(result);
    expect(result.text).toBe('The attack waits on your roll.');
  });
});

describe('#2236 the weapon the player typed is the weapon of the attack', () => {
  const swordless = (targetId: string) =>
    JSON.stringify({
      ...envelope(),
      combat_actions: [
        { ...envelope().combat_actions[0], target_ids: [targetId], weapon_id: null },
      ],
    });

  it.each([
    ['I hit it with my longsword', 'longsword'],
    ['I drive my long sword into its chest', 'long sword'],
    ['I draw my longsword and attack the knight', 'longsword'],
    ['I drop my bow and stab the knight with my dagger', 'dagger'],
    ['I fire a bolt from my light crossbow at the knight', 'light crossbow'],
    ['I strike the knight with my battleaxe', 'battleaxe'],
  ])('one creature: %s', async (words, weapon) => {
    const result = await turn(words, knightMap, swordless('knight'));
    expect(result.combat_actions).toEqual([
      expect.objectContaining({
        action_type: 'attack',
        weapon_id: weapon,
        target_ids: ['knight'],
      }),
    ]);
  });

  it('takes the nearest creature for "it" only when the reply aims there too', async () => {
    const near = await turn('I hit it with my longsword', map, swordless('cultist-1'));
    expect(near.combat_actions[0]).toMatchObject({
      weapon_id: 'longsword',
      target_ids: ['cultist-1'],
    });
    const far = await turn('I hit it with my longsword', map, swordless('cultist-3'));
    expect(far.text).toBe('Who do you aim at?');
    expect(far.combat_actions).toEqual([]);
  });

  it.each([
    'I do not hit it with my longsword',
    'I drop my longsword and attack',
    'I dodge the longsword of the knight and strike back',
    'I draw my longsword and my dagger and attack',
  ])('leaves the weapon of the reply alone: %s', async (words) => {
    const result = await turn(words, knightMap, swordless('knight'));
    expect(result.combat_actions[0].weapon_id).toBeNull();
  });

  it.each([
    'I punch the knight',
    'I punched the knight',
    'I kick the knight',
    'I kicked the knight',
    'I head-butted the knight',
    'I headbutt the knight',
    'I elbowed the knight',
    'I elbow the knight',
    'I kneed the knight',
    'I kneed him',
    'I kicked it',
  ])('a strike with the body is unarmed, also in the past form: %s', async (words) => {
    const result = await turn(words, knightMap, swordless('knight'));
    expect(result.combat_actions[0]).toMatchObject({
      weapon_id: 'unarmed-strike',
      target_ids: ['knight'],
    });
  });

  it('a body part that is struck is not the weapon', async () => {
    const result = await turn('I stab the knight in the knee with my dagger', knightMap);
    expect(result.combat_actions[0].weapon_id).toBe('dagger');
  });

  // An ally has the type of the player: the digest lists every other type as an enemy.
  const withMira: TacticalMap = {
    ...knightMap,
    entities: [
      ...knightMap.entities,
      { ...knightMap.entities[1], id: 'mira', name: 'Mira', type: 'pc', x: 2, y: 2 },
    ],
  };

  it.each([
    ['I hit it with my longsword', withMira],
    ['I punch him in the face', withMira],
    ['I drive my long sword into its chest', withMira],
    ['I swing my axe at its left wing', knightMap],
    ['I fire a bolt from my light crossbow at it', knightMap],
    ['I hit her hard with my mace', knightMap],
    ['I draw my longsword and I hit it', knightMap],
  ])('a pronoun is the only enemy, also with an ally beside it: %s', async (words, board) => {
    const result = await turn(words, board, swordless('knight'));
    expect(result.combat_actions).toEqual([expect.objectContaining({ target_ids: ['knight'] })]);
  });

  it.each([
    ['I punch Mira in her face', withMira],
    ['I punch Mira in her face', knightMap],
    ['i punch mira in her face', knightMap],
    ['I attack the dragon and its rider', knightMap],
    ['I attack its rider', knightMap],
    ['I stab her brother with my dagger', knightMap],
    ['The dragon roars. I hit it with my longsword', knightMap],
    ['Mira screams. I hit it with my longsword', knightMap],
    ['I attack it and the dragon', knightMap],
    ['Mira steps aside and I hit it with my longsword', withMira],
  ])('asks when the words name somebody else: %s', async (words, board) => {
    const result = await turn(words, board, swordless('knight'));
    expect(result.text).toBe('Who do you aim at?');
    expect(result.combat_actions).toEqual([]);
  });

  it('asks when the reply aims at somebody else', async () => {
    const result = await turn('I hit it with my longsword', withMira, swordless('mira'));
    expect(result.text).toBe('Who do you aim at?');
    expect(result.combat_actions).toEqual([]);
  });
});
