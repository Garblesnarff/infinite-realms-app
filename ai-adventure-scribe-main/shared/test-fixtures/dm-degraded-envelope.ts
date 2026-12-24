/**
 * #46: the envelopes POST /v1/llm/generate answers, with HTTP 200, when no storyteller
 * candidate replied. The server tests assert that the real route sends exactly these, as JSON and
 * as the stream's `done` payload; the client tests feed them to the real client.
 */
export const DEGRADED_UNAVAILABLE = {
  parsed: false,
  degraded: true,
  reason: 'llm_generate_unavailable',
  text: 'The Dungeon Master pauses. The storyteller service did not answer; try your action again.',
} as const;

/** The same failure when the player's daily unit was not given back. */
export const DEGRADED_UNAVAILABLE_COUNTED = {
  parsed: false,
  degraded: true,
  reason: 'llm_generate_unavailable_counted',
  text: "The storyteller did not answer. Your message is still here. This try counted as one of today's messages.",
} as const;

export const DEGRADED_KEY_LIMIT = {
  parsed: false,
  degraded: true,
  reason: 'llm_provider_key_limit',
  text: 'The Dungeon Master is unavailable right now. Your turn was not lost; try again in a few minutes.',
} as const;
