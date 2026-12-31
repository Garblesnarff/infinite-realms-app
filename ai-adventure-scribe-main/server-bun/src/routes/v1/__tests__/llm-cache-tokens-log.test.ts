/**
 * #352: the LLM_CACHE_TOKENS line carries outputTokens, so one log line shows
 * a DM turn's whole token cost. Drives the real /v1/llm/generate route and the
 * real LLMProviderService. Only auth, the logger (info entries captured), rate
 * limit, quota/usage, persistence and the upstream HTTP call (globalThis.fetch)
 * are stubbed; the stubbed reply uses OpenRouter's real usage shape. Log only:
 * the request body sent to OpenRouter must not change. Set CAPTURE_REQUEST_BODY
 * to a path to write the raw body for a byte diff against main.
 */
import { writeFileSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { Elysia } from 'elysia';

type LogEntry = Record<string, unknown>;

const loggedInfoEntries: LogEntry[] = [];
let capturedBody: string | undefined;

const ENVELOPE = {
  text: 'The tavern door creaks open on lamplight and low voices. A hooded figure at the corner table looks up and gestures toward the empty chair. "You made it," she says quietly. What do you do?',
  options: [
    'A. **Take the seat** and ask what she knows.',
    'B. **Scan the room** for trouble first.',
  ],
  narration_segments: [],
  roll_requests: [],
  combat_transition: 'none',
  map_actions: [],
  handout_actions: [],
  combatants: [],
  combat_actions: [],
};
const ENVELOPE_JSON = JSON.stringify(ENVELOPE);

const testLogger = {
  debug: () => {},
  info: (msg: unknown) => {
    if (msg && typeof msg === 'object' && !Array.isArray(msg)) {
      loggedInfoEntries.push(msg as LogEntry);
    }
  },
  warn: () => {},
  error: () => {},
  child: () => testLogger,
};

// The caller owns the session here; session-owner.real-db.test.ts has the owner check itself.
mock.module('../../../services/session/session-owner.js', () => ({
  ownsSession: async () => true,
}));
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId: 'cache-tokens-user', email: 'cachetokens@example.test', plan: 'free' },
    error: null,
  }),
}));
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
      remaining: 9,
      resetAt: new Date(Date.now() + 60_000),
      usageId: 201,
    }),
    refundQuota: async () => {},
    recordProviderUsage: async () => 202,
    deleteUsageRows: async () => ({ deleted: 0 }),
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
mock.module('../../../lib/user-plan.js', () => ({
  resolveUserPlanStrict: async () => 'free',
}));

const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
const { llmRoutes } = await import('../llm.js');
const { resetCircuitBreakersForTests } = await import('../../../utils/circuit-breaker.js');
const { resetProviderKeyLimitForTests } = await import('../../../services/llm-provider-service.js');

const app = createRequestPipelineApp().use(llmRoutes);

const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };

const dmTurnBody = JSON.stringify({
  prompt: '<game_context>volatile</game_context><player_input>I look around</player_input>',
  systemPrompt: '<persona>stable system block</persona>',
  player_input: 'I look around',
  maxTokens: 8192,
  temperature: 0.9,
  provider: 'openrouter',
  requestType: 'user',
  sessionId: '123e4567-e89b-12d3-a456-426614174000',
});

const postGenerate = (): Promise<Response> =>
  app.handle(
    new Request('http://localhost/v1/llm/generate', {
      method: 'POST',
      headers: { authorization: 'Bearer smoke-token', 'content-type': 'application/json' },
      body: dmTurnBody,
    }),
  );

beforeEach(() => {
  loggedInfoEntries.length = 0;
  capturedBody = undefined;
  process.env.OPENROUTER_API_KEY = 'test-key';
  process.env.OPENROUTER_TEXT_MODEL = 'primary/model';
  process.env.OPENROUTER_FALLBACK_MODELS = 'secondary/model,tertiary/model';
  process.env.CB_FAILURE_THRESHOLD = '100';
  resetCircuitBreakersForTests();
  resetProviderKeyLimitForTests();
  globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) => {
    const urlStr = String(url);
    if (urlStr.includes('chat/completions')) {
      capturedBody = typeof init?.body === 'string' ? init.body : undefined;
      if (process.env.CAPTURE_REQUEST_BODY && capturedBody) {
        writeFileSync(process.env.CAPTURE_REQUEST_BODY, capturedBody);
      }
      return new Response(
        JSON.stringify({
          id: 'chatcmpl-cache-tokens-fixture',
          object: 'chat.completion',
          created: 1_700_000_000,
          model: 'primary/model',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: ENVELOPE_JSON },
              finish_reason: 'stop',
            },
          ],
          usage: {
            prompt_tokens: 16640,
            completion_tokens: 512,
            total_tokens: 17152,
            prompt_tokens_details: { cached_tokens: 11325, cache_write_tokens: 0 },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return originalFetch(url as RequestInfo, init as RequestInit);
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  process.env = { ...originalEnv };
});

describe('#352 LLM_CACHE_TOKENS log includes outputTokens', () => {
  it('logs outputTokens and leaves the provider request body unchanged', async () => {
    const response = await postGenerate();
    expect(response.status).toBe(200);

    const cacheLines = loggedInfoEntries.filter((e) => e.msg === 'LLM_CACHE_TOKENS');
    expect(cacheLines).toHaveLength(1);
    expect(cacheLines[0]).toMatchObject({
      inputTokens: 16640,
      outputTokens: 512,
      cachedTokens: 11325,
      cacheWriteTokens: 0,
    });

    expect(capturedBody).toBeDefined();
    const parsed = JSON.parse(capturedBody as string) as Record<string, unknown>;

    // The log field never leaks into the provider request.
    const hasOutputTokens = (obj: unknown): boolean => {
      if (obj === null || typeof obj !== 'object') return false;
      if (Array.isArray(obj)) return obj.some(hasOutputTokens);
      for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
        if (k === 'outputTokens') return true;
        if (hasOutputTokens(v)) return true;
      }
      return false;
    };
    expect(hasOutputTokens(parsed)).toBe(false);

    expect(Object.keys(parsed).sort()).toEqual(
      ['max_tokens', 'messages', 'model', 'temperature', 'usage'].sort(),
    );
  });
});
