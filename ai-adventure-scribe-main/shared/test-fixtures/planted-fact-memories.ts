/**
 * Planted facts as the memory extraction job stores them (#318, #353).
 *
 * The DM exchange is the #353 script. The rows are what `parseExtractionText`
 * (`server-bun/src/services/memory-extraction-job.ts`) returns for a model reply that quotes the
 * exchange verbatim: `type` from the prompt's list, `metadata.source = 'llm_extraction'`, and the
 * grounding `quote`. A test posts them to `POST /v1/memories`, the same route the client uses for
 * every other memory, with `session_id` set.
 */

export const PLANTED_DM_TEXT =
  'Quillon Varr-Hesk presses a brass thimble into your palm. It is etched with a heron. "Take this sealed letter to the cellar steward by tomorrow dawn," he whispers.';

export const PLANTED_NPC_CONTENT = 'Quillon Varr-Hesk, a cook, gave the hero a brass thimble.';

export function plantedMemoryWireBodies(sessionId: string): Array<Record<string, unknown>> {
  return [
    {
      session_id: sessionId,
      type: 'npc',
      content: PLANTED_NPC_CONTENT,
      importance: 7,
      metadata: { source: 'llm_extraction', quote: 'Quillon Varr-Hesk presses a brass thimble' },
    },
    {
      session_id: sessionId,
      type: 'quest',
      content: 'Promised to take a sealed letter to the cellar steward by tomorrow dawn.',
      importance: 8,
      metadata: {
        source: 'llm_extraction',
        quote: 'Take this sealed letter to the cellar steward by tomorrow dawn',
      },
    },
  ];
}
