/** This browser's choice to skip one NPC's lines. The server still casts the voice. */
export const npcVoiceMuteKey = (campaignId: string, npcId: string): string =>
  `ir:npc-voice-mute:${campaignId}:${npcId}`;

export function setNpcNarrationMuted(campaignId: string, npcId: string, muted: boolean): void {
  const key = npcVoiceMuteKey(campaignId, npcId);
  if (muted) window.localStorage.setItem(key, '1');
  else window.localStorage.removeItem(key);
}

/** True when any campaign on this browser has muted this NPC id. */
export function isNpcNarrationMuted(npcId: string | null | undefined): boolean {
  if (!npcId || typeof window === 'undefined') return false;
  const suffix = `:${npcId}`;
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (
      key?.startsWith('ir:npc-voice-mute:') &&
      key.endsWith(suffix) &&
      window.localStorage.getItem(key) === '1'
    ) {
      return true;
    }
  }
  return false;
}
