/**
 * #352: the second cache breakpoint is off unless LLM_SCENE_CACHE_ENABLED is
 * true, and goes only to a model whose profile takes it. Real service, stubbed fetch.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';

import {
  DM_SCENE_CACHE_BODY,
  DM_SCENE_PREFIX,
} from '../../../../shared/test-fixtures/dm-scene-cache-body.js';
import { LLMProviderService } from '../llm-provider-service.js';

const realFetch = globalThis.fetch;
const realEnv = { ...process.env };

const userContent = async (model: string): Promise<unknown> => {
  let sent: { messages: { content: unknown }[] } | undefined;
  globalThis.fetch = (async (_url: unknown, init: { body: string }) => {
    sent = JSON.parse(init.body);
    return Response.json({ choices: [{ message: { content: 'ok' } }] });
  }) as never;
  await LLMProviderService.generate({
    prompt: DM_SCENE_CACHE_BODY.prompt,
    cachePrefixChars: DM_SCENE_PREFIX.length,
    model,
    provider: 'openrouter',
  });
  return sent!.messages.at(-1)!.content;
};

describe('second cache breakpoint switch (#352)', () => {
  beforeAll(() => {
    process.env.OPENROUTER_API_KEY = 'test-key-not-real';
  });
  afterAll(() => {
    globalThis.fetch = realFetch;
    process.env = realEnv;
  });

  it('sends the plain string when the flag is unset', async () => {
    delete process.env.LLM_SCENE_CACHE_ENABLED;
    expect(await userContent('anthropic/claude-haiku-5.5')).toBe(DM_SCENE_CACHE_BODY.prompt);
  });

  it('splits for an Anthropic model when the flag is true', async () => {
    process.env.LLM_SCENE_CACHE_ENABLED = 'true';
    expect(await userContent('anthropic/claude-haiku-5.5')).toEqual([
      { type: 'text', text: DM_SCENE_PREFIX, cache_control: { type: 'ephemeral' } },
      { type: 'text', text: DM_SCENE_CACHE_BODY.prompt.slice(DM_SCENE_PREFIX.length) },
    ]);
  });

  it('sends a Gemini model the plain string', async () => {
    process.env.LLM_SCENE_CACHE_ENABLED = 'true';
    expect(await userContent('google/gemini-3.1-flash-lite')).toBe(DM_SCENE_CACHE_BODY.prompt);
  });
});
