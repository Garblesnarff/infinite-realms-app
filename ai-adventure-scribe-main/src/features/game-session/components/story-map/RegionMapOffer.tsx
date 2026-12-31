import React from 'react';

import { openStoryMap, useSessionStoryMapCharacter } from './story-map-state';
import { useStoryMap } from './useStoryMap';

/**
 * #1884: where a map tile would say "Map unavailable" out of a fight, a campaign with a story
 * map offers it instead: an "Open region map" button and, when the map knows it, the current
 * place. A campaign with no map, or a map request that failed, gets the caller's `fallback`.
 * While the map request is open it renders nothing, so a campaign that has a map never shows
 * "Map unavailable" first (#1884 FIX at 547a3a3d). #2018: a starter campaign whose map was never
 * written says so in plain words instead of the fallback.
 */
export function RegionMapOffer({
  campaignId,
  characterId: heroFromCaller,
  fallback = null,
  oneLine = false,
}: {
  campaignId: string | null;
  /** #1906: the session's hero; omitted, the hero GameMainContent stored for the session. */
  characterId?: string | null;
  fallback?: React.ReactNode;
  /** #2402: the button and the place beside each other, for the row under the story on a phone. */
  oneLine?: boolean;
}): React.ReactElement | null {
  const sessionHero = useSessionStoryMapCharacter();
  const characterId = heroFromCaller === undefined ? sessionHero : heroFromCaller;
  const map = useStoryMap(campaignId, characterId);
  if (campaignId && map.status === 'unavailable' && map.reason === 'no_map_rows') {
    return (
      <p className="text-sm" data-testid="region-map-missing">
        This adventure has no region map yet.
      </p>
    );
  }
  if (!campaignId || map.status === 'unavailable' || map.status === 'error') {
    return <>{fallback}</>;
  }
  if (map.status === 'loading') return null;
  const current = map.view.current;
  return (
    <div
      className={
        oneLine ? 'flex min-w-0 flex-1 items-center justify-between gap-3' : 'flex flex-col gap-1'
      }
      data-testid="region-map-offer"
    >
      <button
        type="button"
        className={oneLine ? 'min-h-11 shrink-0 underline' : 'min-h-11 self-start underline'}
        onClick={(event) => openStoryMap(campaignId, event.currentTarget, characterId)}
      >
        Open region map
      </button>
      {current && (
        <p className={oneLine ? 'min-w-0 truncate text-sm' : 'text-sm'}>
          You are at {current.name}
        </p>
      )}
    </div>
  );
}
