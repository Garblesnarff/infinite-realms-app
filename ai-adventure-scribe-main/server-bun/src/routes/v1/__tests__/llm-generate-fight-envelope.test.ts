/**
 * #352: the game-state JSON no longer repeats the tactical text. The server reads `isInCombat`
 * from that JSON and the digest from `<tactical_context>`; this posts the client's exact JSON
 * through the real route and shows both are still read. The provider is stubbed.
 */
import { describe, expect, it, mock } from 'bun:test';
import { Elysia } from 'elysia';

import { DM_FIGHT_ENVELOPE } from '../../../../../shared/test-fixtures/dm-fight-game-state';
import { buildTacticalPrompt } from '../../../tactical/prompt.js';

import type { TacticalMap } from '../../../tactical/types.js';

let reply = '';
const silent = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => silent,
};

mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId: 'smoke-user', email: 'smoke@example.test', plan: 'free' },
    error: null,
  }),
}));
mock.module('../../../lib/logger.js', () => ({
  logger: silent,
  combatLogger: silent,
  spellLogger: silent,
  progressionLogger: silent,
  errorLogSerializers: {},
  default: silent,
}));
mock.module('../../../middleware/admin.js', () => ({ isAdmin: () => false }));
mock.module('../../../middleware/rate-limit.js', () => ({
  planRateLimit: () => new Elysia({ name: 'test-plan-rate-limit' }),
}));
mock.module('../../../services/ai-usage-service.js', () => ({
  AIUsageService: {
    checkQuotaAndConsume: async () => ({ allowed: true, remaining: 99, resetAt: new Date() }),
    recordProviderUsage: async () => {},
  },
}));
mock.module('../../../services/llm-provider-service.js', () => ({
  LLMProviderService: {
    generate: async () => ({ text: reply, provider: 'openrouter', model: 'test/model' }),
  },
}));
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
mock.module('../../../lib/user-plan.js', () => ({ resolveUserPlanStrict: async () => 'free' }));
const { llmRoutes } = await import('../llm.js');
const app = createRequestPipelineApp().use(llmRoutes);

const board: TacticalMap = {
  id: 'map',
  sessionId: 'session',
  width: 10,
  height: 10,
  round: 2,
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
      id: 'seeker',
      name: 'The Seeker',
      x: 1,
      y: 1,
      size: 'medium',
      type: 'pc',
      speedFeet: 30,
      movementRemaining: 30,
    },
    {
      id: 'void-maw',
      name: 'Void-Maw',
      x: 2,
      y: 1,
      size: 'medium',
      type: 'monster',
      speedFeet: 30,
      movementRemaining: 30,
    },
  ],
};

describe('#352 fight-turn game state on POST /v1/llm/generate', () => {
  it('still reads the fight from the client JSON and the board from <tactical_context>', async () => {
    reply = JSON.stringify({
      text: 'You raise your blade.',
      narration_segments: [],
      roll_requests: [
        { type: 'attack', formula: '1d20', purpose: 'seeker attacks void-maw', dc: null, ac: null },
      ],
      combat_transition: 'none',
      scene_spec: null,
      map_actions: [],
      handout_actions: [],
      combatants: [],
      combat_actions: [],
    });
    const response = await app.handle(
      new Request('http://localhost/v1/llm/generate', {
        method: 'POST',
        headers: { authorization: 'Bearer smoke-token', 'content-type': 'application/json' },
        body: JSON.stringify({
          prompt:
            `<tactical_context>\n${buildTacticalPrompt(board, 'seeker')}\n</tactical_context>\n\n` +
            `<immutable_game_state>${DM_FIGHT_ENVELOPE}</immutable_game_state>\n\n` +
            '<player_input>\nI strike the Void-Maw.\n</player_input>',
          systemPrompt: '<persona>stable system block</persona>',
          player_input: 'I strike the Void-Maw.',
          maxTokens: 8192,
          temperature: 0.9,
          provider: 'openrouter',
          requestType: 'user',
        }),
      }),
    );

    expect(response.status).toBe(200);
    const envelope = JSON.parse(((await response.json()) as { text: string }).text);
    // Both happen only when the server sees an active fight and can read the board.
    expect(envelope.roll_requests).toEqual([]);
    expect(envelope.combat_actions).toMatchObject([
      { actor_id: 'seeker', action_type: 'attack', target_ids: ['void-maw'] },
    ]);
  });
});
