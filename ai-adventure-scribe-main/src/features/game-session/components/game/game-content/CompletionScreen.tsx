import React from 'react';

import { CampaignEndState } from './CampaignEndState';

import { useOptionalCharacter } from '@/contexts/CharacterContext';
import logger from '@/lib/logger';
import { userDataApi, type AdventureGains } from '@/services/user-data-api';

/** #2373: what the adventure gave, read when its last award is on the sheet. Null until then. */
function useAdventureGains(sessionId: string | undefined, ready: boolean): AdventureGains | null {
  const [gains, setGains] = React.useState<AdventureGains | null>(null);
  React.useEffect(() => {
    if (!sessionId || !ready) return;
    let left = false;
    void (async () => {
      try {
        const read = await userDataApi.adventureGains(sessionId);
        if (!left) setGains(read);
      } catch (error) {
        // The end screen stands without them; the sheet still has the totals.
        logger.warn('ADVENTURE_GAINS_FAILED', { error: String(error) });
      }
    })();
    return () => {
      left = true;
    };
  }, [sessionId, ready]);
  return gains;
}

interface CampaignCompleteEndStateProps {
  /** The finished session, for what the adventure gave. */
  sessionId?: string;
  /** Name of the player character who finished the adventure, when known. */
  characterName?: string | null;
  /** Trusted character presentation data from the owning game route. */
  portraitUrl?: string | null;
  identity?: string | null;
  experience?: number | null;
  /** Campaign display name. */
  campaignName?: string | null;
  /** The stored ending summary from the completed one-shot session. */
  summary?: string | null;
  /** Route back into this campaign with a new hero. */
  chooseHeroHref: string;
  /** Wait while the starter-campaign route is resolving. */
  chooseHeroPending?: boolean;
  /** Read-only session log rendered inside the end state. */
  storyContent?: React.ReactNode;
  /** #2373: see CampaignEndState. */
  chronicleSessionId?: string | null;
  /** #1239: see CampaignEndState. Omitted means the hero is not a premade. */
  characterId?: string | null;
  premade?: boolean;
  premadeKept?: boolean;
}

export const CampaignCompleteEndState: React.FC<CampaignCompleteEndStateProps> = ({
  sessionId,
  characterName,
  portraitUrl,
  identity,
  experience,
  campaignName,
  summary,
  chooseHeroHref,
  chooseHeroPending,
  storyContent,
  chronicleSessionId,
  characterId,
  premade,
  premadeKept,
}) => {
  // #1084: the live end state passes no experience; read the run's XP from the loaded sheet.
  // #1161: the live screen mounts before the ending turn's sheet refresh lands
  // (the refresh is async: the ending turn dispatches character-state-updated
  // and the hook refetches), so its first render would show the pre-award
  // total. Hold the XP line until the sheet refresh lands, observed as the
  // context character object changing — SET_CHARACTER replaces the whole
  // character (#1130). The restore path passes an explicit experience prop
  // and never waits: its character was loaded at page load, after the award
  // committed. The ending turn always dispatches the refresh (use-ai-response,
  // #1161), so the wait terminates when the refetch lands; a failed refetch
  // leaves the line hidden rather than showing a known-stale number.
  const characterContext = useOptionalCharacter();
  const contextCharacter = characterContext?.state.character ?? null;
  const [mountCharacter] = React.useState(contextCharacter);
  const sheetRefreshed = experience !== undefined || contextCharacter !== mountCharacter;
  const displayExperience = sheetRefreshed
    ? experience !== undefined
      ? experience
      : (contextCharacter?.experience ?? null)
    : null;
  const gains = useAdventureGains(sessionId, sheetRefreshed);
  return (
    <CampaignEndState
      mode="complete"
      characterName={characterName}
      portraitUrl={portraitUrl}
      identity={identity}
      experience={displayExperience}
      gains={gains}
      campaignName={campaignName}
      summary={summary}
      chooseHeroHref={chooseHeroHref}
      chooseHeroPending={chooseHeroPending}
      storyContent={storyContent}
      chronicleSessionId={chronicleSessionId}
      characterId={characterId}
      premade={premade}
      premadeKept={premadeKept}
    />
  );
};
