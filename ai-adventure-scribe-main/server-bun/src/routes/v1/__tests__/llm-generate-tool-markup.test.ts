/**
 * #2046: tool-call markup in a DM reply never reaches the player. Drives the
 * real /v1/llm/generate route and the real LLMProviderService; only auth, the
 * logger (entries captured), rate limit, quota/usage, persistence and the
 * upstream HTTP call (globalThis.fetch) are stubbed. The stubbed replies use
 * OpenRouter's real chat.completion shape. No live DM or provider call.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { Elysia } from 'elysia';

type LogEntry = Record<string, unknown>;

const loggedInfoEntries: LogEntry[] = [];
const loggedWarnEntries: LogEntry[] = [];
const upstream: Array<{ model: string; body: string }> = [];
/** Reply content per model, consumed in order; the last entry repeats. */
let replies: Record<string, string[]> = {};

const ENVELOPE = {
  text: 'Salt wind drags across the marsh at Leeds Point. A lantern gutters in the window of the old Shourds house, and something heavy shifts in the pines. What do you do?',
  options: ['Knock on the door.', 'Circle toward the pines.'],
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
  warn: (msg: unknown) => {
    if (msg && typeof msg === 'object' && !Array.isArray(msg)) {
      loggedWarnEntries.push(msg as LogEntry);
    }
  },
  error: () => {},
  child: () => testLogger,
};

// The caller owns the session here; session-owner.real-db.test.ts has the owner check itself.
mock.module('../../../services/session/session-owner.js', () => ({
  ownsSession: async () => true,
}));
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId: 'tool-markup-user', email: 'toolmarkup@example.test', plan: 'free' },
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

const postGenerate = async (): Promise<Record<string, unknown>> => {
  const response = await app.handle(
    new Request('http://localhost/v1/llm/generate', {
      method: 'POST',
      headers: { authorization: 'Bearer smoke-token', 'content-type': 'application/json' },
      body: dmTurnBody,
    }),
  );
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, unknown>;
};

const chatCompletion = (model: string, content: string): Response =>
  new Response(
    JSON.stringify({
      id: 'chatcmpl-tool-markup-fixture',
      object: 'chat.completion',
      created: 1_700_000_000,
      model,
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );

const markupLines = (outcome: string): LogEntry[] =>
  loggedWarnEntries.filter((e) => e.msg === 'LLM_REPLY_TOOL_MARKUP' && e.outcome === outcome);

/** The story text the route hands the client (the envelope JSON in `text`). */
const storyText = (body: Record<string, unknown>): string => {
  const envelope = JSON.parse(String(body.text)) as { text: string };
  return envelope.text;
};

beforeEach(() => {
  loggedInfoEntries.length = 0;
  loggedWarnEntries.length = 0;
  upstream.length = 0;
  replies = {};
  process.env.OPENROUTER_API_KEY = 'test-key';
  process.env.OPENROUTER_TEXT_MODEL = 'google/primary-model';
  process.env.OPENROUTER_FALLBACK_MODELS = 'mistralai/secondary-model';
  process.env.CB_FAILURE_THRESHOLD = '100';
  resetCircuitBreakersForTests();
  resetProviderKeyLimitForTests();
  globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) => {
    if (String(url).includes('chat/completions')) {
      const body = typeof init?.body === 'string' ? init.body : '';
      const model = String((JSON.parse(body) as { model?: unknown }).model);
      upstream.push({ model, body });
      const queue = replies[model] ?? [ENVELOPE_JSON];
      const content = queue.length > 1 ? (queue.shift() as string) : queue[0];
      return chatCompletion(model, content);
    }
    return originalFetch(url as RequestInfo, init as RequestInit);
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  process.env = { ...originalEnv };
});

describe('#2046 tool-call markup in a DM reply', () => {
  it('a clean reply is byte-identical and logs no markup line', async () => {
    const body = await postGenerate();
    expect(storyText(body)).toBe(ENVELOPE.text);
    expect(upstream.map((u) => u.model)).toEqual(['google/primary-model']);
    expect(loggedWarnEntries.filter((e) => e.msg === 'LLM_REPLY_TOOL_MARKUP')).toEqual([]);
  });

  it('unwraps the exact <invoke dm_reply> shape around a valid reply, with the same request bytes', async () => {
    const cleanBody = await postGenerate();
    const cleanRequest = upstream[0].body;
    upstream.length = 0;

    replies['google/primary-model'] = [`<invoke dm_reply>\n${ENVELOPE_JSON}\n</invoke>`];
    const body = await postGenerate();

    expect(storyText(body)).toBe(ENVELOPE.text);
    expect(body.text).toBe(cleanBody.text);
    expect(String(body.text)).not.toContain('<invoke');
    // Repaired on the first answer: no retry, no failover.
    expect(upstream.map((u) => u.model)).toEqual(['google/primary-model']);
    // (d) the bytes sent to the provider do not change.
    expect(upstream[0].body).toBe(cleanRequest);
    const lines = markupLines('unwrapped');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toEqual({
      msg: 'LLM_REPLY_TOOL_MARKUP',
      outcome: 'unwrapped',
      path: 'strict-json-schema',
      model: 'google/primary-model',
    });
  });

  it('unwraps a <function_calls>/<parameter> wrapper around the reply fields', async () => {
    replies['google/primary-model'] = [
      [
        '<function_calls>',
        '<invoke name="dm_reply">',
        `<parameter name="text">${ENVELOPE.text}</parameter>`,
        `<parameter name="options">${JSON.stringify(ENVELOPE.options)}</parameter>`,
        '</invoke>',
        '</function_calls>',
      ].join('\n'),
    ];
    const body = await postGenerate();
    expect(storyText(body)).toBe(ENVELOPE.text);
    expect(String(body.text)).not.toMatch(/<\/?(?:invoke|parameter|function_calls)/);
    expect(upstream.map((u) => u.model)).toEqual(['google/primary-model']);
    expect(markupLines('unwrapped')).toHaveLength(1);
  });

  it('forced-tool path: unwraps a reply written as markup in content instead of a tool call', async () => {
    process.env.OPENROUTER_TEXT_MODEL = 'anthropic/primary-model';
    replies['anthropic/primary-model'] = [
      [
        '<invoke name="dm_reply">',
        ...Object.entries(ENVELOPE).map(
          ([key, value]) =>
            `<parameter name="${key}">${typeof value === 'string' ? value : JSON.stringify(value)}</parameter>`,
        ),
        '</invoke>',
      ].join('\n'),
    ];
    const body = await postGenerate();
    expect(storyText(body)).toBe(ENVELOPE.text);
    expect(upstream.map((u) => u.model)).toEqual(['anthropic/primary-model']);
    expect(markupLines('unwrapped')[0]).toMatchObject({ path: 'forced-tool' });
  });

  it('rejects markup inside the narration and takes the retry/failover path', async () => {
    // The Hark shape: a valid JSON reply whose text runs on into markup and a
    // line spoken for the player.
    const leaked = JSON.stringify({
      ...ENVELOPE,
      text: `${ENVELOPE.text}\n\n<invoke dm_reply>\nPlayer: "I knock."`,
    });
    replies['google/primary-model'] = [leaked];
    const body = await postGenerate();

    expect(storyText(body)).toBe(ENVELOPE.text);
    expect(String(body.text)).not.toContain('<invoke');
    // Same-model retry once, then failover to the next candidate.
    expect(upstream.map((u) => u.model)).toEqual([
      'google/primary-model',
      'google/primary-model',
      'mistralai/secondary-model',
    ]);
    // Retries and failover send the same request bytes as the first attempt.
    expect(new Set(upstream.slice(0, 2).map((u) => u.body)).size).toBe(1);
    const rejected = markupLines('rejected');
    expect(rejected).toHaveLength(2);
    for (const line of rejected) {
      expect(Object.keys(line).sort()).toEqual(['model', 'msg', 'outcome', 'path']);
    }
  });

  it('rejects markup around garbage and fails over', async () => {
    replies['google/primary-model'] = ['<invoke dm_reply>\nThe fog</invoke>'];
    const body = await postGenerate();
    expect(storyText(body)).toBe(ENVELOPE.text);
    expect(upstream.map((u) => u.model)).toEqual([
      'google/primary-model',
      'google/primary-model',
      'mistralai/secondary-model',
    ]);
    expect(markupLines('unwrapped')).toEqual([]);
  });

  it('never ships markup when every candidate answers with it', async () => {
    const leaked = JSON.stringify({ ...ENVELOPE, text: `${ENVELOPE.text}\n<invoke dm_reply>` });
    replies['google/primary-model'] = [leaked];
    replies['mistralai/secondary-model'] = [leaked];
    const body = await postGenerate();
    expect(JSON.stringify(body)).not.toContain('<invoke');
    // Every upstream answer was rejected for its markup; none shipped.
    expect(upstream.length).toBeGreaterThanOrEqual(4);
    expect(markupLines('rejected')).toHaveLength(upstream.length);
    // The player gets the existing degraded turn, not the markup.
    expect(body).toMatchObject({ parsed: false, degraded: true });
  });
});

describe('#2046 SHADOW: narration that speaks as the player', () => {
  it('logs a count and changes nothing', async () => {
    const voiced = { ...ENVELOPE, text: `${ENVELOPE.text}\nPlayer: "I knock on the door."` };
    replies['google/primary-model'] = [JSON.stringify(voiced)];
    const body = await postGenerate();
    // Shadow: the reply ships unchanged.
    expect(storyText(body)).toBe(voiced.text);
    const lines = loggedWarnEntries.filter((e) => e.msg === 'DM_PLAYER_VOICE_SHADOW');
    expect(lines).toEqual([
      {
        msg: 'DM_PLAYER_VOICE_SHADOW',
        lines: 1,
        kinds: ['player_label'],
        model: 'google/primary-model',
      },
    ]);
  });

  it('logs nothing for a clean reply', async () => {
    await postGenerate();
    expect(loggedWarnEntries.filter((e) => e.msg === 'DM_PLAYER_VOICE_SHADOW')).toEqual([]);
  });
});
