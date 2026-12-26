import { useQuery, type UseQueryResult } from '@tanstack/react-query';

import type { SessionListApiRow } from '../../../shared/session-list-contract';

import { useAuth } from '@/contexts/AuthContext';
import { sessionStartGameTarget } from '@/features/session-start/session-start-decision';
import { lastSessionActivity, runningSession } from '@/hooks/game-session/session-utils';
import { userDataApi } from '@/services/user-data-api';

const isOfAHero = (row: SessionListApiRow): boolean => Boolean(row.campaign_id && row.character_id);

const isRunning = (row: SessionListApiRow): boolean => row.status === 'active';

/**
 * One row for each hero in each campaign, the last played first: his running session, else his
 * latest session, which was ended by hand (#2383).
 */
async function loadRows(campaignId?: string): Promise<SessionListApiRow[]> {
  const pages = await Promise.all(
    ['active', 'completed'].map((status) =>
      userDataApi.listSessions({ ...(campaignId ? { campaignId } : {}), status, limit: 100 }),
    ),
  );
  const stories = new Map<string, SessionListApiRow[]>();
  for (const row of (pages.flat() as SessionListApiRow[]).filter(isOfAHero)) {
    const key = `${row.campaign_id} ${row.character_id}`;
    stories.set(key, [...(stories.get(key) ?? []), row]);
  }
  const played = (row: SessionListApiRow): number => lastSessionActivity(row) ?? 0;
  const latest = (a: SessionListApiRow, b: SessionListApiRow): number =>
    (b.session_number ?? 0) - (a.session_number ?? 0) || played(b) - played(a);
  return [...stories.values()]
    .flatMap((rows) => runningSession(rows) ?? [...rows].sort(latest)[0] ?? [])
    .sort((a, b) => played(b) - played(a));
}

/** A dead hero's story has no next turn, and a finished one-shot has no next session. */
async function goesOn(story: SessionListApiRow): Promise<boolean> {
  if (await userDataApi.fetchSessionFallenState(story.id)) return false;
  // Without a stored ending the adventure is not finished, so there is nothing to ask.
  if (isRunning(story) || !story.summary?.trim()) return true;
  return !(await userDataApi.fetchSessionCompletionState(story.id));
}

/** The story that was played last, of a hero who lives. Null when there is none. */
export async function loadLastStory(): Promise<SessionListApiRow | null> {
  for (const story of await loadRows()) if (await goesOn(story)) return story;
  return null;
}

/** The stories in one campaign that go on, one for each hero, the last played first (#2344). */
export async function loadStories(campaignId: string): Promise<SessionListApiRow[]> {
  const stories = await loadRows(campaignId);
  const open = await Promise.all(stories.map(goesOn));
  return stories.filter((_, index) => open[index]);
}

/**
 * The page that goes on with this story: the game for a running session, "Choose how to continue"
 * for an ended one. The game route shows that choice itself (#1669).
 */
export const storyTarget = (story: SessionListApiRow): string | null =>
  story.campaign_id && story.character_id
    ? sessionStartGameTarget({
        campaignId: story.campaign_id,
        characterId: story.character_id,
        decision: isRunning(story)
          ? { kind: 'resume', sessionId: story.id }
          : { kind: 'continue', starterCampaignId: story.starter_campaign_id },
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
