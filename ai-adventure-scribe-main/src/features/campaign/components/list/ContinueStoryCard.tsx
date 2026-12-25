import { useQuery } from '@tanstack/react-query';
import { formatDistanceToNow } from 'date-fns';
import React from 'react';
import { Link } from 'react-router-dom';

import { useCampaignsList } from '../../hooks/use-campaigns-list';

import type { SessionListApiRow } from '../../../../../shared/session-list-contract';

import { Button } from '@/components/ui/button';
import { IRPanel } from '@/components/ui/ir-primitives';
import { useAuth } from '@/contexts/AuthContext';
import { sessionStartGameTarget } from '@/features/session-start/session-start-decision';
import { lastSessionActivity, runningSession } from '@/hooks/game-session/session-utils';
import { stripAssetTags } from '@/lib/utils';
import { userDataApi } from '@/services/user-data-api';

/** The running story that was played last, of a hero who lives. Null when there is none. */
async function loadLastStory(): Promise<SessionListApiRow | null> {
  let running = await userDataApi.listSessions({ status: 'active', limit: 100 });
  for (;;) {
    const last = runningSession(running.filter((row) => row.campaign_id && row.character_id));
    if (!last) return null;
    // A dead hero's story has no next turn.
    if (!(await userDataApi.fetchSessionFallenState(last.id))) return last;
    running = running.filter((row) => row.id !== last.id);
  }
}

/**
 * #2336: the first page opens the story that was played last. It opens the running session
 * (#2326) and never makes one. With no running story, or when the read fails, there is no card
 * and the page is as before.
 */
export const ContinueStoryCard: React.FC = () => {
  const { user } = useAuth();
  const { data: campaigns } = useCampaignsList();
  const { data: story } = useQuery({
    queryKey: ['continue-story', user?.id],
    queryFn: loadLastStory,
    enabled: Boolean(user?.id),
    staleTime: 0, // The player comes back to this page from the game.
    refetchOnMount: 'always',
    retry: false,
  });

  const campaign = campaigns?.find((row) => row.id === story?.campaign_id);
  if (!story?.campaign_id || !story.character_id || !campaign) return null;

  const target = sessionStartGameTarget({
    campaignId: story.campaign_id,
    characterId: story.character_id,
    decision: { kind: 'resume', sessionId: story.id },
  });
  if (!target) return null;

  const hero = (story.character as { name?: string | null } | null)?.name;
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
            {campaign.name}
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
