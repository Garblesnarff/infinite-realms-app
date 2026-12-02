import React from 'react';

import { openStoryMap } from './story-map-state';
import { useStoryMap } from './useStoryMap';

/**
 * #1884: where a map tile would say "Map unavailable" out of a fight, a campaign with a story
 * map offers it instead: an "Open region map" button and, when the map knows it, the current
 * place. Renders nothing for a campaign with no map, so the caller keeps its own text.
 */
export function RegionMapOffer({
  campaignId,
  fallback = null,
}: {
  campaignId: string | null;
  fallback?: React.ReactNode;
}): React.ReactElement | null {
  const map = useStoryMap(campaignId);
  if (!campaignId || map.status !== 'ready') return <>{fallback}</>;
  const current = map.view.current;
  return (
    <div className="flex flex-col gap-1" data-testid="region-map-offer">
      <button
        type="button"
        className="min-h-11 self-start underline"
        onClick={(event) => openStoryMap(campaignId, event.currentTarget)}
      >
        Open region map
      </button>
      {current && <p className="text-sm">You are at {current.name}</p>}
    </div>
  );
}
