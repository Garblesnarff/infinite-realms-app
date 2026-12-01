/**
 * The NPCs the latest voice-cast call returned. The chat cast list reads this.
 * A newer cast replaces the list. A cast that is no longer the current request
 * does not write it.
 */

export interface VoiceCastNpc {
  npcId: string;
  name: string;
  voiceId: string;
}

export interface VoiceCastSegment {
  character?: string | null;
  npc_id?: string | null;
  voice_id?: string | null;
  voice_muted?: boolean | null;
}

type Listener = () => void;

let npcs: readonly VoiceCastNpc[] = [];
const listeners = new Set<Listener>();

export function campaignIdFromGamePath(pathname: string): string | null {
  const match = /^\/game\/([^/]+)/.exec(pathname);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/** One row per NPC the cast route returned. The player character stays out. */
export function voiceCastNpcsFromSegments(segments: readonly VoiceCastSegment[]): VoiceCastNpc[] {
  const byId = new Map<string, VoiceCastNpc>();
  for (const segment of segments) {
    if (segment.voice_muted) continue;
    const npcId = segment.npc_id?.trim();
    if (!npcId) continue;
    const previous = byId.get(npcId);
    const name = segment.character?.trim() || previous?.name || 'NPC';
    const voiceId = segment.voice_id?.trim() || previous?.voiceId || '';
    byId.set(npcId, { npcId, name, voiceId });
  }
  return [...byId.values()];
}

export function rememberVoiceCast(segments: readonly VoiceCastSegment[]): void {
  npcs = voiceCastNpcsFromSegments(segments);
  for (const listener of listeners) listener();
}

export function subscribeVoiceCast(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getVoiceCastNpcs(): readonly VoiceCastNpc[] {
  return npcs;
}

export function resetVoiceCastForTests(): void {
  npcs = [];
  listeners.clear();
}
