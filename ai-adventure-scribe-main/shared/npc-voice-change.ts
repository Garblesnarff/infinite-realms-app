/**
 * The body `PATCH /v1/npcs/:id/voice` sends.
 *
 * Shared on purpose. The client used to build `{ voice_id }` inline, and the
 * route test built its own. Production imports this module, so it does not
 * live under test-fixtures.
 */

export interface NpcVoiceChangeWire {
  voice_id: string;
}

export function npcVoiceChangeWireBody(voiceId: string): NpcVoiceChangeWire {
  return { voice_id: voiceId };
}
