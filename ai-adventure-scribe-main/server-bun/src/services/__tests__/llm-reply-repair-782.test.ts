/**
 * #782: a reply with a small fault is repaired and kept, not sent again. Real service on the
 * forced-tool path, live schema, stubbed fetch.
 */
import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';

import {
  NULL_TEXT_FAULT,
  UNKNOWN_ENUM_FAULT,
} from '../../../../shared/test-fixtures/dm-reply-faults.js';
import { logger } from '../../lib/logger.js';
import { dmResponseSchema, parseDmResponse } from '../dm/dm-response-schema.js';
import { LLMProviderService, validateToolReplyText } from '../llm-provider-service.js';

const realFetch = globalThis.fetch;
const realEnv = { ...process.env };

const VALID = {
  text: 'The bell tolls once. What do you do?',
  options: ['Wait', 'Walk on'],
  narration_segments: [],
  roll_requests: [],
  combat_transition: 'none',
  map_actions: [],
  handout_actions: [],
  combatants: [],
  combat_actions: [],
};

const run = async (fault: Record<string, unknown>) => {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return Response.json({
      choices: [
        {
          message: {
            tool_calls: [
              { function: { name: 'dm_reply', arguments: JSON.stringify({ ...VALID, ...fault }) } },
            ],
          },
        },
      ],
    });
  }) as never;
  const result = await LLMProviderService.generate({
    prompt: 'volatile user prompt',
    systemPrompt: 'stable system block',
    responseSchema: dmResponseSchema,
    model: 'anthropic/claude-haiku-5.5',
    provider: 'openrouter',
    maxTokens: 100,
  });
  return { calls, reply: JSON.parse(result.text), error: result.error };
};

describe('DM reply repairs (#782)', () => {
  beforeAll(() => {
    process.env.OPENROUTER_API_KEY = 'test-key-not-real';
  });
  afterAll(() => {
    globalThis.fetch = realFetch;
    process.env = realEnv;
  });

  it('keeps a reply that sends "null" as text, in one call', async () => {
    const info = spyOn(logger, 'info');
    const { calls, reply, error } = await run(NULL_TEXT_FAULT);
    expect(error).toBeUndefined();
    expect(calls).toBe(1);
    expect(reply).not.toHaveProperty('final_beat_reached');
    expect(reply).not.toHaveProperty('tracker_changes');
    expect(info.mock.calls.map((c) => c[0])).toContainEqual({
      msg: 'LLM_REPLY_REPAIRED',
      fields: { '/final_beat_reached': 1 },
    });
    info.mockRestore();
  });

  it('keeps a reply with an unknown environment and voice, in one call', async () => {
    const info = spyOn(logger, 'info');
    const { calls, reply, error } = await run(UNKNOWN_ENUM_FAULT);
    expect(error).toBeUndefined();
    expect(calls).toBe(1);
    expect(reply.scene_spec.environment).toBeNull();
    expect(reply.scene_spec.sceneDescription).toBe('A rope bridge.');
    expect(reply.narration_segments[0]).not.toHaveProperty('voice_category');
    const repairs = info.mock.calls.filter(
      (c) => (c[0] as { msg?: string }).msg === 'LLM_REPLY_REPAIRED',
    );
    expect(repairs).toHaveLength(1);
    info.mockRestore();
  });

  it('takes any case and spaces, at depth, and keeps a required "null" strict', () => {
    const reply = JSON.parse(
      validateToolReplyText(
        JSON.stringify({
          ...VALID,
          roll_requests: [
            {
              type: 'check',
              formula: '1d20',
              purpose: 'null and void',
              dc: ' NULL ',
              ac: null,
              advantage: false,
              disadvantage: false,
            },
          ],
        }),
        dmResponseSchema,
      ),
    );
    expect(reply.roll_requests[0].dc).toBeNull();
    expect(reply.roll_requests[0].purpose).toBe('null and void');
    for (const fault of [
      { options: 'null' },
      { combat_transition: 'null' },
      { roll_requests: [{ type: 'attack', formula: 'null' }] },
    ]) {
      expect(() =>
        validateToolReplyText(JSON.stringify({ ...VALID, ...fault }), dmResponseSchema),
      ).toThrow(/does not match schema/);
    }
  });

  const check = (map_actions: unknown[]) =>
    JSON.parse(validateToolReplyText(JSON.stringify({ ...VALID, map_actions }), dmResponseSchema));

  it('leaves map actions as sent, so a move is accepted or refused as before', () => {
    // Refused by the schema, as on main: no move without a square.
    for (const bad of [
      { action: 'move', entityId: 'a', x: 'null', y: 'null' },
      { action: 'forced_move', target: 'a', mode: 'null' },
    ]) {
      expect(() => check([bad])).toThrow(/does not match schema/);
    }
    // Accepted by the schema and the route's parser, as on main, with its legal move.
    const batch = [
      { action: 'forced_move', target: 'null', mode: 'shove' },
      { action: 'move', entityId: 'b', x: 2, y: 3 },
    ];
    const reply = check(batch);
    expect(reply.map_actions).toEqual(batch);
    expect(parseDmResponse(reply).success).toBe(true);
  });

  it('reads an environment that differs only in case as the known value', () => {
    const reply = JSON.parse(
      validateToolReplyText(
        JSON.stringify({ ...VALID, scene_spec: { environment: ' Cave ', seed: null } }),
        dmResponseSchema,
      ),
    );
    expect(reply.scene_spec.environment).toBe('cave');
  });
});
