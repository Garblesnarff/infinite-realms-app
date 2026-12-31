import { formatDistanceToNow } from 'date-fns';
import React from 'react';
import { Link } from 'react-router-dom';

import { useCampaignsList } from '../../hooks/use-campaigns-list';

import { Button } from '@/components/ui/button';
import { IRPanel } from '@/components/ui/ir-primitives';
import { storyHeroName, storyTarget, useLastStory } from '@/features/campaign/running-stories';
import { lastSessionActivity } from '@/hooks/game-session/session-utils';
import { stripAssetTags } from '@/lib/utils';

/**
 * #2336: the first page opens the story that was played last. It opens the running session
 * (#2326), or the choice for a session that the player ended (#2383), and never makes one. With no
 * story, or when the read fails, there is no card and the page is as before. The page of an
 * adventure shows the last story of that adventure (#2402).
 */
export const ContinueStoryCard: React.FC<{
  /** The name comes with it: the list of campaigns can be older than a game that just started. */
  adventure?: { id: string; title: string };
}> = ({ adventure }) => {
  const { data: campaigns } = useCampaignsList();
  const { data: story } = useLastStory(adventure?.id);

  const name = adventure?.title ?? campaigns?.find((row) => row.id === story?.campaign_id)?.name;
  if (!story || !name) return null;

  const target = storyTarget(story);
  if (!target) return null;

  const hero = storyHeroName(story);
  const playedAt = lastSessionActivity(story);
  const scene = stripAssetTags(story.current_scene_description ?? '').trim();

  return (
    <IRPanel className="mb-8 p-5 sm:p-6">
      <section
        aria-labelledby="continue-story"
        className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-semibold text-infinite-gold">Continue your story</p>
          <h2
            id="continue-story"
            className="line-clamp-2 break-words text-xl font-bold text-foreground sm:text-2xl"
          >
            {name}
          </h2>
          <p className="break-words text-sm text-muted-foreground">
            {hero ? `${hero}. ` : ''}
            {playedAt !== null &&
              `Last played ${formatDistanceToNow(playedAt, { addSuffix: true })}.`}
          </p>
          {scene && <p className="line-clamp-2 break-words text-base text-foreground">{scene}</p>}
        </div>
        <Button asChild variant="ir-gold" size="lg" className="min-h-11 w-full shrink-0 sm:w-auto">
          <Link to={target}>Continue</Link>
        </Button>
      </section>
    </IRPanel>
  );
};
