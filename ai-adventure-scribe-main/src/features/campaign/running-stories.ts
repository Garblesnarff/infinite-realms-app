import { useQuery, type UseQueryResult } from '@tanstack/react-query';

import type { SessionListApiRow } from '../../../shared/session-list-contract';

import { useAuth } from '@/contexts/AuthContext';
import { sessionStartGameTarget } from '@/features/session-start/session-start-decision';
import { lastSessionActivity, runningSession } from '@/hooks/game-session/session-utils';
import { userDataApi } from '@/services/user-data-api';

const isOfAHero = (row: SessionListApiRow): boolean => Boolean(row.campaign_id && row.character_id);

/** The running story that was played last, of a hero who lives. Null when there is none. */
export async function loadLastStory(): Promise<SessionListApiRow | null> {
  let running = await userDataApi.listSessions({ status: 'active', limit: 100 });
  for (;;) {
    const last = runningSession(running.filter(isOfAHero));
    if (!last) return null;
    // A dead hero's story has no next turn.
    if (!(await userDataApi.fetchSessionFallenState(last.id))) return last;
    running = running.filter((row) => row.id !== last.id);
  }
}

/** The running stories in one campaign, one for each hero who lives, the last played first (#2344). */
export async function loadRunningStories(campaignId: string): Promise<SessionListApiRow[]> {
  const rows = (
    await userDataApi.listSessions({ campaignId, status: 'active', limit: 100 })
  ).filter(isOfAHero);
  const stories = [...new Set(rows.map((row) => row.character_id))].flatMap(
    (hero) => runningSession(rows.filter((row) => row.character_id === hero)) ?? [],
  );
  const fallen = await Promise.all(
    stories.map((story) => userDataApi.fetchSessionFallenState(story.id)),
  );
  return stories
    .filter((_, index) => !fallen[index])
    .sort((a, b) => (lastSessionActivity(b) ?? 0) - (lastSessionActivity(a) ?? 0));
}

/** The page of the game that opens this running session. */
export const storyTarget = (story: SessionListApiRow): string | null =>
  story.campaign_id && story.character_id
    ? sessionStartGameTarget({
        campaignId: story.campaign_id,
        characterId: story.character_id,
        decision: { kind: 'resume', sessionId: story.id },
      })
    : null;

export const storyHeroName = (story: SessionListApiRow): string | null =>
  (story.character as { name?: string | null } | null)?.name ?? null;

export function useLastStory(): UseQueryResult<SessionListApiRow | null> {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['continue-story', user?.id],
    queryFn: loadLastStory,
    enabled: Boolean(user?.id),
    staleTime: 0, // The player comes back to this page from the game.
    refetchOnMount: 'always',
    retry: false,
  });
}
