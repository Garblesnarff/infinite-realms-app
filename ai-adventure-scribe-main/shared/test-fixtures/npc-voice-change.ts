/**
 * The body `PATCH /v1/npcs/:id/voice` sends.
 *
 * Shared on purpose. The client used to build `{ voice_id }` inline, and the
 * route test built its own. One fixture is the body both sides use.
 */

export interface NpcVoiceChangeWire {
  voice_id: string;
}

export function npcVoiceChangeWireBody(voiceId: string): NpcVoiceChangeWire {
  return { voice_id: voiceId };
}
