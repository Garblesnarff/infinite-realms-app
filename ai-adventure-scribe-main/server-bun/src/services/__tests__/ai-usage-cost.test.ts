/**
 * Dollar rows written by recordProviderUsage (#2160).
 * Image output uses the per-million image rate. Voice passes an explicit
 * character cost because the token table cannot express $0.05 / 1K chars.
 */
import { describe, expect, it, mock } from 'bun:test';

const inserts: unknown[][] = [];
const warnings: Array<Record<string, unknown>> = [];
let failWrites = false;

const sql = Object.assign(
  async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    if (failWrites && values.length > 0) {
      throw new Error('ai_usage insert failed');
    }
    if (values.length > 0) inserts.push(values);
    return [{ cost_usd: 0 }];
  },
  {
    begin: async () => {
      throw new Error('quota path is not under test');
    },
  },
);

mock.module('../../lib/db.js', () => ({ sql }));
mock.module('../../lib/logger.js', () => ({
  logger: {
    debug: () => {},
    info: () => {},
    warn: (entry: Record<string, unknown>) => warnings.push(entry),
    error: () => {},
  },
}));

const { AIUsageService, elevenLabsCharacterCostUsd } = await import('../ai-usage-service.js');
const { getModelPricing, perMillionRatesFromOpenRouterPricing, setFetchedModelPricing } =
  await import('../model-pricing.js');

describe('image and voice dollar costs', () => {
  it('prices google/gemini-3.1-flash-image at $0.50 in, $3 text out and $60 image-output', () => {
    expect(getModelPricing('google/gemini-3.1-flash-image')).toEqual({
      input: 0.5,
      output: 3,
      imageOutput: 60,
    });
    expect(
      perMillionRatesFromOpenRouterPricing({
        prompt: '0.0000005',
        completion: '0.000003',
        image_output: '0.00006',
      }),
    ).toEqual({ input: 0.5, output: 3, imageOutput: 60 });
    const textOnly = perMillionRatesFromOpenRouterPricing({
      prompt: '0.0000002',
      completion: '0.0000008',
    });
    expect(textOnly?.input).toBeCloseTo(0.2);
    expect(textOnly?.output).toBeCloseTo(0.8);
    expect(textOnly?.imageOutput).toBeUndefined();
  });

  it('writes image cost from prompt and completion tokens', async () => {
    inserts.length = 0;
    await AIUsageService.recordProviderUsage({
      userId: 'image-cost-user',
      plan: 'pro',
      type: 'image',
      provider: 'openrouter',
      model: 'google/gemini-3.1-flash-image',
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    });

    const row = inserts.find((values) => values.includes('google/gemini-3.1-flash-image'));
    expect(row).toBeTruthy();
    expect(row).toContain(1_000_000);
    expect(row).toContain(60.5);
  });

  it('prices text completion and image tokens apart when the provider reports both (#2182)', async () => {
    inserts.length = 0;
    await AIUsageService.recordProviderUsage({
      userId: 'mixed-cost-user',
      plan: 'pro',
      type: 'image',
      provider: 'openrouter',
      model: 'google/gemini-3.1-flash-image',
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      imageOutputTokens: 400_000,
    });

    const row = inserts.find((values) => values.includes('mixed-cost-user'));
    // 1M in * $0.50 + 600K text * $3 + 400K image * $60, per million.
    expect(row).toContain(0.5 + 1.8 + 24);
    expect(row?.at(-2)).toBe(400_000);
  });

  it('prices image-model text output at the text rate when no image tokens are reported', async () => {
    inserts.length = 0;
    await AIUsageService.recordProviderUsage({
      userId: 'text-on-image-model-user',
      plan: 'pro',
      type: 'llm',
      provider: 'openrouter',
      model: 'google/gemini-3.1-flash-image',
      inputTokens: 0,
      outputTokens: 1_000_000,
    });

    const row = inserts.find((values) => values.includes('text-on-image-model-user'));
    expect(row).toContain(3);
    expect(row?.at(-2)).toBeNull();
  });

  it('prices an image call with no breakdown wholly at the image rate and stores NULL', async () => {
    inserts.length = 0;
    await AIUsageService.recordProviderUsage({
      userId: 'no-breakdown-user',
      plan: 'pro',
      type: 'image',
      provider: 'openrouter',
      model: 'google/gemini-3.1-flash-image',
      inputTokens: 0,
      outputTokens: 1_000_000,
    });

    const row = inserts.find((values) => values.includes('no-breakdown-user'));
    expect(row).toContain(60);
    expect(row?.at(-2)).toBeNull();
  });

  it('clamps reported image tokens to the output total and falls back to the text rate', async () => {
    inserts.length = 0;
    await AIUsageService.recordProviderUsage({
      userId: 'clamp-user',
      plan: 'pro',
      type: 'image',
      provider: 'openrouter',
      model: 'google/gemini-2.5-flash-image',
      inputTokens: 0,
      outputTokens: 1_000_000,
      imageOutputTokens: 5_000_000,
    });

    const row = inserts.find((values) => values.includes('clamp-user'));
    // google/gemini-2.5-flash-image has no image-output rate: $2.50 text rate applies.
    expect(row).toContain(2.5);
    expect(row?.at(-2)).toBe(1_000_000);
  });

  it('stores voice characters in input_tokens and the character price in cost_usd', async () => {
    inserts.length = 0;
    const characters = 2500;
    await AIUsageService.recordProviderUsage({
      userId: 'voice-cost-user',
      plan: 'pro',
      type: 'voice',
      provider: 'elevenlabs',
      model: 'eleven_turbo_v2_5',
      inputTokens: characters,
      outputTokens: 0,
      costUsd: elevenLabsCharacterCostUsd(characters),
    });

    const row = inserts.find((values) => values.includes('elevenlabs'));
    expect(row).toEqual(
      expect.arrayContaining([
        'elevenlabs',
        'eleven_turbo_v2_5',
        characters,
        0,
        elevenLabsCharacterCostUsd(characters),
      ]),
    );
    expect(elevenLabsCharacterCostUsd(characters)).toBe((characters * 0.05) / 1000);
  });

  it('writes session_id on the same row as cost_usd', async () => {
    inserts.length = 0;
    await AIUsageService.recordProviderUsage({
      userId: 'session-cost-user',
      plan: 'pro',
      type: 'llm',
      provider: 'openrouter',
      model: 'deepseek/deepseek-chat',
      inputTokens: 10,
      outputTokens: 20,
      costUsd: 1.25,
      sessionId: 'session-2160',
    });

    const row = inserts.find((values) => values.includes('session-2160'));
    expect(row).toEqual(expect.arrayContaining(['session-2160', 1.25]));
  });

  it('resolves when the usage insert fails', async () => {
    failWrites = true;
    // #350 FIX round 2: recordProviderUsage now returns the row id (or null
    // when there is none) instead of void; a failed insert still resolves.
    await expect(
      AIUsageService.recordProviderUsage({
        userId: 'failed-cost-user',
        plan: 'free',
        type: 'image',
        provider: 'openrouter',
        model: 'google/gemini-3.1-flash-image',
        inputTokens: 1,
        outputTokens: 1,
        sessionId: 'session-fail',
      }),
    ).resolves.toBeNull();
    failWrites = false;
  });
});

describe('prompt-cache dollar costs (#2267)', () => {
  const HAIKU = 'anthropic/claude-haiku-5.5';

  /** The `pricing` objects of OpenRouter /api/v1/models on 2026-12-25. */
  const listed = {
    [HAIKU]: {
      prompt: '0.0000001',
      completion: '0.0000005',
      input_cache_read: '0.00000001',
      input_cache_write: '0.000000125',
    },
    'google/gemini-3.1-flash-lite': {
      prompt: '0.00000025',
      completion: '0.0000015',
      input_cache_read: '0.000000025',
      input_cache_write: '0.0000000833333333333333',
    },
    'deepseek/deepseek-v3.2-exp': { prompt: '0.00000027', completion: '0.00000041' },
  };

  const costOf = async (usage: {
    model?: string;
    inputTokens: number;
    outputTokens?: number;
    cachedInputTokens?: number;
    cacheWriteTokens?: number;
  }): Promise<number> => {
    setFetchedModelPricing(
      Object.entries(listed).map(([id, pricing]) => [
        id,
        perMillionRatesFromOpenRouterPricing(pricing)!,
      ]),
    );
    inserts.length = 0;
    warnings.length = 0;
    await AIUsageService.recordProviderUsage({
      userId: 'cache-cost-user',
      plan: 'pro',
      type: 'llm',
      provider: 'openrouter',
      model: HAIKU,
      outputTokens: 0,
      ...usage,
    });
    setFetchedModelPricing([]);
    const row = inserts.find((values) => values.includes('cache-cost-user'))!;
    // The stored token counts do not change: the whole input stays in input_tokens.
    expect(row[7]).toBe(usage.inputTokens);
    return row[10] as number;
  };

  it('prices a cached turn: 32,678 of 34,300 input tokens at the read rate', async () => {
    const cost = await costOf({
      inputTokens: 34_300,
      outputTokens: 800,
      cachedInputTokens: 32_678,
      cacheWriteTokens: 0,
    });
    // 1,622 * $0.10 + 32,678 * $0.01 + 800 * $0.50, per million. It was $0.00383.
    expect(cost).toBeCloseTo(0.00088898, 10);
  });

  it('prices the first turn: the written tokens cost more than plain input', async () => {
    const cost = await costOf({
      inputTokens: 33_841,
      cachedInputTokens: 0,
      cacheWriteTokens: 32_678,
    });
    // 1,163 * $0.10 + 32,678 * $0.125, per million.
    expect(cost).toBeCloseTo(0.00420105, 10);
  });

  it('prices a turn that reads one part and writes another', async () => {
    const cost = await costOf({
      inputTokens: 34_000,
      cachedInputTokens: 17_762,
      cacheWriteTokens: 14_916,
    });
    expect(cost).toBeCloseTo((1_322 * 0.1 + 17_762 * 0.01 + 14_916 * 0.125) / 1_000_000, 10);
  });

  it('prices a model with no listed cache rate in full', async () => {
    const cost = await costOf({
      model: 'deepseek/deepseek-v3.2-exp',
      inputTokens: 34_300,
      cachedInputTokens: 32_678,
      cacheWriteTokens: 1_000,
    });
    expect(cost).toBeCloseTo((34_300 * 0.27) / 1_000_000, 10);
  });

  it('prices an answer with no breakdown in full', async () => {
    expect(await costOf({ inputTokens: 34_300 })).toBeCloseTo(0.00343, 10);
    expect(warnings).toHaveLength(0);
  });

  it('prices in full, with a warning, when the parts are more than the whole', async () => {
    const cost = await costOf({
      inputTokens: 1_622,
      cachedInputTokens: 32_678,
      cacheWriteTokens: 0,
    });
    expect(cost).toBeCloseTo((1_622 * 0.1) / 1_000_000, 10);
    expect(warnings).toContainEqual(
      expect.objectContaining({ msg: 'AI_USAGE_CACHE_TOKENS_MISMATCH', cacheReadTokens: 32_678 }),
    );
  });

  it('reads a broken count as zero', async () => {
    const cost = await costOf({
      inputTokens: 34_300,
      cachedInputTokens: Number.NaN,
      cacheWriteTokens: -5,
    });
    expect(cost).toBeCloseTo(0.00343, 10);
  });

  it('does not take the Gemini storage charge for the price of a written token', async () => {
    const model = 'google/gemini-3.1-flash-lite';
    expect(perMillionRatesFromOpenRouterPricing(listed[model])?.cacheWrite).toBeUndefined();
    const cost = await costOf({ model, inputTokens: 10_000, cacheWriteTokens: 10_000 });
    expect(cost).toBeCloseTo((10_000 * 0.25) / 1_000_000, 10);
  });

  it('leaves out a cache rate that the price list does not carry', () => {
    const rates = perMillionRatesFromOpenRouterPricing({
      prompt: '0.0000001',
      completion: '0.0000005',
      input_cache_read: null,
      input_cache_write: 'n/a',
    });
    expect(rates?.cacheRead).toBeUndefined();
    expect(rates?.cacheWrite).toBeUndefined();
  });
});
