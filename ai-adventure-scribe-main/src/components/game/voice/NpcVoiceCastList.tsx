import { useEffect, useSyncExternalStore, type JSX } from 'react';

import { NpcVoiceCard } from './NpcVoiceCard';

import {
  campaignIdFromGamePath,
  clearVoiceCast,
  getVoiceCastNpcs,
  subscribeVoiceCast,
} from '@/services/voice/npc-voice-cast-list';

/**
 * The cast list from plan item 5 on #729: one voice card per NPC the latest
 * voice-cast call returned. The game route's :id is the campaign id. Off that
 * route the list stays unmounted so a missing campaign cannot write a mute key.
 */
export function NpcVoiceCastList(): JSX.Element | null {
  const campaignId =
    typeof window === 'undefined' ? null : campaignIdFromGamePath(window.location.pathname);
  const npcs = useSyncExternalStore(
    subscribeVoiceCast,
    () => getVoiceCastNpcs(campaignId),
    () => getVoiceCastNpcs(campaignId),
  );
  useEffect(() => clearVoiceCast, []);
  if (!campaignId || npcs.length === 0) return null;

  return (
    <section aria-label="Cast">
      {npcs.map((npc) => (
        <NpcVoiceCard
          key={npc.npcId}
          campaignId={campaignId}
          npcId={npc.npcId}
          name={npc.name}
          voiceId={npc.voiceId}
        />
      ))}
    </section>
  );
}
