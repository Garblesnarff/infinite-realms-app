/**
 * #350: a turn degraded by a provider key/credit limit shows the plain
 * maintenance message. #46: no degraded turn consumes the player's daily DM quota.
 * Through the real route (createRequestPipelineApp + llmRoutes); only the
 * provider service and the usage store are stubbed — never a live DM call.
 *
 * The stubbed provider failure mirrors the real chain-exhausted return from
 * LLMProviderService.generateOpenRouter (services/llm-provider-service.ts):
 * error/status/provider/model/upstreamStatus/retryable/details/text.
 */
import { describe, expect, it, mock } from 'bun:test';
import { Elysia } from 'elysia';

import {
  DEGRADED_KEY_LIMIT,
  DEGRADED_UNAVAILABLE_COUNTED,
} from '../../../../../shared/test-fixtures/dm-degraded-envelope.js';

const PLAYER_MESSAGE = DEGRADED_KEY_LIMIT.text;

let quotaConsumeCalls: Array<Record<string, unknown>> = [];
let refundCalls: Array<Record<string, unknown>> = [];
let outageRefundCalls: Array<Record<string, unknown>> = [];
let outageRefundAllowed = true;
let providerGenerateCalls = 0;
// The stubbed provider's answer for the next generate call.
let stubbedProviderResult: Record<string, unknown> = {};
let beforeProviderAnswers: (options: { onToken?: (text: string) => void }) => void = () => {};

mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId: 'key-limit-user', email: 'keylimit@example.test', plan: 'free' },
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
    checkQuotaAndConsume: async (input: Record<string, unknown>) => {
      quotaConsumeCalls.push(input);
      return {
        allowed: true,
        remaining: 9,
        resetAt: new Date(Date.now() + 60_000),
        usageId: 101,
        // #1804: pinned at reserve; the refund assertions below must carry it.
        periodStart: '2026-01-01',
      };
    },
    refundQuota: async (input: Record<string, unknown>) => {
      refundCalls.push(input);
    },
    refundOutage: async (input: Record<string, unknown>) => {
      outageRefundCalls.push(input);
      return outageRefundAllowed;
    },
    recordProviderUsage: async () => 102,
    deleteUsageRows: async () => ({ deleted: 0 }),
  },
}));
mock.module('../../../services/llm-provider-service.js', () => ({
  LLMProviderService: {
    generate: async (options: { onToken?: (text: string) => void }) => {
      providerGenerateCalls += 1;
      beforeProviderAnswers(options);
      return { ...stubbedProviderResult };
    },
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

// The body LlmApiClient.generateText sends for a DM turn.
const dmTurnBody = JSON.stringify({
  prompt: 'The party enters the banquet hall. What do they see?',
  player_input: 'I look around',
  maxTokens: 8192,
  temperature: 0.9,
  provider: 'openrouter',
  requestType: 'user',
});

const postGenerate = (): Promise<Response> =>
  app.handle(
    new Request('http://localhost/v1/llm/generate', {
      method: 'POST',
      headers: { authorization: 'Bearer <redacted>', 'content-type': 'application/json' },
      body: dmTurnBody,
    }),
  );

const postGenerateWith = (extra: Record<string, unknown>): Promise<Response> =>
  app.handle(
    new Request('http://localhost/v1/llm/generate', {
      method: 'POST',
      headers: { authorization: 'Bearer <redacted>', 'content-type': 'application/json' },
      body: JSON.stringify({ ...JSON.parse(dmTurnBody), ...extra }),
    }),
  );

/** The real chain-exhausted shape for an upstream 403 "Key limit exceeded". */
const chainExhaustedKeyLimit = {
  error: 'LLM request failed',
  status: 403,
  provider: 'openrouter',
  model: 'primary/model',
  upstreamStatus: 403,
  retryable: false,
  providerKeyLimit: true,
  details: 'Key limit exceeded',
  attempts: ['primary/model', 'secondary/model', 'tertiary/model'],
  text: '',
};

/** A non-limit failure: same shape, upstream 400 (not retryable, no extra wait). */
const chainExhaustedClientError = {
  ...chainExhaustedKeyLimit,
  status: 400,
  upstreamStatus: 400,
  retryable: false,
  providerKeyLimit: false,
  details: 'bad request',
};

/**
 * The real breaker-open fast-fail shape while the key is known dead
 * (#350 B1): the circuit opened after 3 consecutive key-limit failures, so
 * this turn never reached the chain — but it still carries the signal.
 */
const breakerOpenKeyLimit = {
  error: 'Provider temporarily unavailable',
  status: 503,
  provider: 'openrouter',
  retryAfter: 30,
  upstreamStatus: 403,
  providerKeyLimit: true,
  text: '',
};

describe('POST /v1/llm/generate degraded by a provider key limit (#350)', () => {
  it('shows the maintenance message and refunds the consumed quota unit', async () => {
    quotaConsumeCalls = [];
    refundCalls = [];
    providerGenerateCalls = 0;
    stubbedProviderResult = chainExhaustedKeyLimit;

    const response = await postGenerate();

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toEqual(DEGRADED_KEY_LIMIT);
    // The turn consumed one quota unit up front…
    expect(quotaConsumeCalls).toEqual([
      { userId: 'key-limit-user', plan: 'free', type: 'llm', units: 1 },
    ]);
    // …and got it back: the player's daily DM quota is untouched.
    // #1804: the refund carries the pinned period key from the reserve.
    expect(refundCalls).toEqual([
      { userId: 'key-limit-user', plan: 'free', type: 'llm', units: 1, periodStart: '2026-01-01' },
    ]);
  });

  it('honours the key-limit signal on the breaker-open fast fail (#350 B1)', async () => {
    quotaConsumeCalls = [];
    refundCalls = [];
    providerGenerateCalls = 0;
    stubbedProviderResult = breakerOpenKeyLimit;

    const response = await postGenerate();

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.degraded).toBe(true);
    expect(body.text).toBe(PLAYER_MESSAGE);
    // #1804: the refund carries the pinned period key from the reserve.
    expect(refundCalls).toEqual([
      { userId: 'key-limit-user', plan: 'free', type: 'llm', units: 1, periodStart: '2026-01-01' },
    ]);
    // #350 B1: a key-limit failure is never worth the #312 retry — the key is
    // dead, so retrying only burns up to 5s into a still-open breaker.
    expect(providerGenerateCalls).toBe(1);
  });

  // #46: the old rule kept the unit for these. A failure of ours must not take one of a free
  // player's daily messages.
  it.each([
    ['generate', {}],
    ['stream', { stream: true }],
  ])('gives the unit back once for any other provider failure: %s', async (_path, extra) => {
    quotaConsumeCalls = [];
    outageRefundCalls = [];
    stubbedProviderResult = chainExhaustedClientError;

    const response = await postGenerateWith(extra);

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('"reason":"llm_generate_unavailable"');
    expect(quotaConsumeCalls).toHaveLength(1);
    expect(outageRefundCalls).toEqual([
      { userId: 'key-limit-user', plan: 'free', type: 'llm', periodStart: '2026-01-01' },
    ]);
  });

  it('gives one unit back when the storyteller was asked twice for one request', async () => {
    quotaConsumeCalls = [];
    outageRefundCalls = [];
    providerGenerateCalls = 0;
    stubbedProviderResult = { ...chainExhaustedClientError, retryable: true, retryAfter: 0 };

    await postGenerate();

    expect(providerGenerateCalls).toBe(2);
    expect(quotaConsumeCalls).toHaveLength(1);
    expect(outageRefundCalls).toHaveLength(1);
  });

  it('gives back exactly what it took when the client sends the same failed turn again', async () => {
    quotaConsumeCalls = [];
    outageRefundCalls = [];
    stubbedProviderResult = chainExhaustedClientError;
    const dmReply = { messageId: '123e4567-e89b-12d3-a456-426614174000', inCombat: false };

    await postGenerateWith({ dmReply });
    await postGenerateWith({ dmReply });

    expect(quotaConsumeCalls).toHaveLength(2);
    expect(outageRefundCalls).toHaveLength(2);
  });

  it('keeps the unit when prose of the failed reply was already streamed', async () => {
    quotaConsumeCalls = [];
    outageRefundCalls = [];
    stubbedProviderResult = chainExhaustedClientError;
    beforeProviderAnswers = ({ onToken }) => onToken?.('{"text": "You see a long banquet hall');
    try {
      const body = await (await postGenerateWith({ stream: true })).text();
      expect(body).toContain('You see a long banquet hall');
      expect(body).toContain('"reason":"llm_generate_unavailable_counted"');
      expect(quotaConsumeCalls).toHaveLength(1);
      expect(outageRefundCalls).toHaveLength(0);
    } finally {
      beforeProviderAnswers = () => {};
    }
  });

  it('keeps the unit when the client aborted the request', async () => {
    quotaConsumeCalls = [];
    outageRefundCalls = [];
    stubbedProviderResult = chainExhaustedClientError;
    const controller = new AbortController();
    beforeProviderAnswers = () => controller.abort();
    try {
      await app
        .handle(
          new Request('http://localhost/v1/llm/generate', {
            method: 'POST',
            headers: { authorization: 'Bearer <redacted>', 'content-type': 'application/json' },
            body: dmTurnBody,
            signal: controller.signal,
          }),
        )
        .catch(() => {});
      expect(quotaConsumeCalls).toHaveLength(1);
      expect(outageRefundCalls).toHaveLength(0);
    } finally {
      beforeProviderAnswers = () => {};
    }
  });

  it('says that the try counted when the daily refunds are used up', async () => {
    outageRefundCalls = [];
    stubbedProviderResult = chainExhaustedClientError;
    outageRefundAllowed = false;
    try {
      expect(await (await postGenerate()).json()).toEqual(DEGRADED_UNAVAILABLE_COUNTED);
      expect(outageRefundCalls).toHaveLength(1);
    } finally {
      outageRefundAllowed = true;
    }
  });

  it('shows the maintenance message when the turn carries a dmReply (#350 N5)', async () => {
    quotaConsumeCalls = [];
    refundCalls = [];
    stubbedProviderResult = chainExhaustedKeyLimit;

    // A DM reply is present, so the feature/combat gates run — they must pass
    // an error result through untouched to the degraded branch.
    const response = await postGenerateWith({
      dmReply: { messageId: '123e4567-e89b-12d3-a456-426614174000', inCombat: false },
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.degraded).toBe(true);
    expect(body.text).toBe(PLAYER_MESSAGE);
    // #1804: the refund carries the pinned period key from the reserve.
    expect(refundCalls).toEqual([
      { userId: 'key-limit-user', plan: 'free', type: 'llm', units: 1, periodStart: '2026-01-01' },
    ]);
  });

  it.each([{}, { stream: true }])('never refunds a delivered reply: %j', async (extra) => {
    quotaConsumeCalls = [];
    refundCalls = [];
    outageRefundCalls = [];
    stubbedProviderResult = {
      text: '{"text": "You see a long banquet hall.", "options": [], "narration_segments": [], "roll_requests": [], "combat_transition": "none", "scene_spec": null, "map_actions": [], "handout_actions": [], "combatants": [], "combat_actions": []}',
      provider: 'openrouter',
      model: 'test/model',
    };

    expect(await (await postGenerateWith(extra)).text()).toContain('banquet hall');
    expect(quotaConsumeCalls).toHaveLength(1);
    expect(refundCalls).toHaveLength(0);
    expect(outageRefundCalls).toHaveLength(0);
  });

  it('carries the ai_usage row ids back so the deploy smoke can delete them (#350 FIX round 2)', async () => {
    quotaConsumeCalls = [];
    stubbedProviderResult = {
      // #782 item 3: the route enforces the server-built schema; the mock
      // must return a complete envelope.
      text: '{"text": "You see a long banquet hall.", "options": [], "narration_segments": [], "roll_requests": [], "combat_transition": "none", "scene_spec": null, "map_actions": [], "handout_actions": [], "combatants": [], "combat_actions": []}',
      provider: 'openrouter',
      model: 'test/model',
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    };

    const response = await postGenerate();

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.degraded ?? false).toBe(false);
    expect(body.parsed).toBe(true);
    // The quota row id (101) and the usage-detail row id (102) from the
    // stubbed usage store.
    expect(body.usageIds).toEqual([101, 102]);
  });

  it('reports parsed:false when the model text has no envelope (#350 nit)', async () => {
    quotaConsumeCalls = [];
    stubbedProviderResult = {
      text: 'just some prose with no JSON envelope at all',
      provider: 'openrouter',
      model: 'test/model',
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    };

    const response = await postGenerate();

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.degraded ?? false).toBe(false);
    // A hardcoded `parsed: true` would let this prose-only reply pass the
    // deploy smoke's parsed=true check; the real value must be false.
    expect(body.parsed).toBe(false);
  });
});
