import { type QueryClient, useQuery, type UseQueryResult } from '@tanstack/react-query';

import { isFinishedOneShotSession } from '../../../shared/one-shot-completion';

import type { SessionListApiRow } from '../../../shared/session-list-contract';

import { useAuth } from '@/contexts/AuthContext';
import {
  CAMPAIGNS_LIST_STALE_TIME_MS,
  campaignsListQueryKey,
  type CampaignListRow,
} from '@/features/campaign/hooks/use-campaigns-list';
import { sessionStartGameTarget } from '@/features/session-start/session-start-decision';
import { lastSessionActivity, runningSession } from '@/hooks/game-session/session-utils';
import { userDataApi } from '@/services/user-data-api';

const isOfAHero = (row: SessionListApiRow): boolean => Boolean(row.campaign_id && row.character_id);

const isRunning = (row: SessionListApiRow): boolean => row.status === 'active';

/** How many heroes are asked for at the same time. */
const READS_AT_ONCE = 5;

/** Whose list of campaigns to use. The pages share one copy of it (`useCampaignsList`). */
export interface StoryReader {
  client: QueryClient;
  userId: string | undefined;
}

/** The length of each campaign of the player. When the list cannot be read, the older one, or none. */
async function campaignLengths(
  { client, userId }: StoryReader,
  staleTime = CAMPAIGNS_LIST_STALE_TIME_MS,
): Promise<Map<string, unknown>> {
  const campaigns = await client
    .fetchQuery({
      queryKey: campaignsListQueryKey(userId),
      queryFn: () => userDataApi.listCampaigns(),
      staleTime,
    })
    .catch(() => client.getQueryData<CampaignListRow[]>(campaignsListQueryKey(userId)) ?? []);
  return new Map(campaigns.map((row) => [row.id, row.campaign_length]));
}

/**
 * One row for each hero in each campaign, the last played first: his running session, else his
 * latest session, which was ended by hand (#2383). A finished one-shot has no next session, also
 * when a later session of it was ended by hand.
 */
async function loadRows(reader: StoryReader, campaignId?: string): Promise<SessionListApiRow[]> {
  const list = (status: string): Promise<SessionListApiRow[]> =>
    userDataApi.listSessions({ ...(campaignId ? { campaignId } : {}), status, limit: 100 });
  const [known, active, ended] = await Promise.all([
    campaignLengths(reader),
    list('active'),
    // Without the ended ones, the running stories still show.
    list('completed').catch(() => []),
  ]);
  // A game that has just begun is in a campaign that the shared list does not have yet (#2393).
  const isListOld = [...active, ...ended].some(
    (row) => isOfAHero(row) && !known.has(row.campaign_id ?? ''),
  );
  const lengths = isListOld ? await campaignLengths(reader, 0) : known;
  const stories = new Map<string, SessionListApiRow[]>();
  for (const row of [...active, ...ended].filter(isOfAHero)) {
    const key = `${row.campaign_id} ${row.character_id}`;
    stories.set(key, [...(stories.get(key) ?? []), row]);
  }
  const isFinished = (row: SessionListApiRow): boolean => {
    // An ending in a campaign of unknown length is taken as final: "Continue" would be a false
    // promise there.
    const length = lengths.has(row.campaign_id ?? '')
      ? (lengths.get(row.campaign_id ?? '') as string | null)
      : 'one-shot';
    return isFinishedOneShotSession({ ...row, campaignLength: length });
  };
  const played = (row: SessionListApiRow): number => lastSessionActivity(row) ?? 0;
  const latest = (a: SessionListApiRow, b: SessionListApiRow): number =>
    (b.session_number ?? 0) - (a.session_number ?? 0) || played(b) - played(a);
  return [...stories.values()]
    .flatMap((rows) => {
      const running = runningSession(rows);
      if (running) return running;
      return rows.some(isFinished) ? [] : [...rows].sort(latest)[0];
    })
    .sort((a, b) => played(b) - played(a));
}

/** A dead hero's story has no next turn. A story that cannot be read hides no other one. */
async function goOn(stories: SessionListApiRow[]): Promise<SessionListApiRow[]> {
  const fallen = await Promise.allSettled(
    stories.map((story) => userDataApi.fetchSessionFallenState(story.id)),
  );
  return stories.filter((_, index) => {
    const read = fallen[index];
    return read.status === 'fulfilled' && !read.value;
  });
}

/**
 * The story that was played last, of a hero who lives. Null when there is none. With an adventure,
 * only the stories of that one count (#2402).
 */
export async function loadLastStory(
  reader: StoryReader,
  starterCampaignId?: string,
): Promise<SessionListApiRow | null> {
  const stories = (await loadRows(reader)).filter(
    (row) => !starterCampaignId || row.starter_campaign_id === starterCampaignId,
  );
  // Most often the first one goes on, so it is asked for alone.
  for (let from = 0, count = 1; from < stories.length; from += count, count = READS_AT_ONCE) {
    const [last] = await goOn(stories.slice(from, from + count));
    if (last) return last;
  }
  return null;
}

/**
 * The hero of the one-shot that was finished last, when he lives (#2393). Null when there is none.
 * A finished story has no next turn, so its hero needs another adventure.
 */
export async function loadFinishedHero(
  reader: StoryReader,
): Promise<{ id: string; name: string } | null> {
  const [lengths, ended] = await Promise.all([
    campaignLengths(reader),
    userDataApi.listSessions({ status: 'completed', limit: 100 }),
  ]);
  const finished = (ended as SessionListApiRow[])
    .filter(isOfAHero)
    .filter((row) =>
      isFinishedOneShotSession({
        ...row,
        campaignLength: lengths.get(row.campaign_id ?? '') as string | null | undefined,
      }),
    )
    .sort((a, b) => (lastSessionActivity(b) ?? 0) - (lastSessionActivity(a) ?? 0));
  for (let from = 0; from < finished.length; from += READS_AT_ONCE) {
    const [last] = await goOn(finished.slice(from, from + READS_AT_ONCE));
    const name = last && storyHeroName(last);
    if (last?.character_id && name) return { id: last.character_id, name };
  }
  return null;
}

/** The stories in one campaign that go on, one for each hero, the last played first (#2344). */
export async function loadStories(
  reader: StoryReader,
  campaignId: string,
): Promise<SessionListApiRow[]> {
  const stories = await loadRows(reader, campaignId);
  const open: SessionListApiRow[] = [];
  for (let from = 0; from < stories.length; from += READS_AT_ONCE)
    open.push(...(await goOn(stories.slice(from, from + READS_AT_ONCE))));
  return open;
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

export function useLastStory(starterCampaignId?: string): UseQueryResult<SessionListApiRow | null> {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['continue-story', user?.id, ...(starterCampaignId ? [starterCampaignId] : [])],
    queryFn: ({ client }) => loadLastStory({ client, userId: user?.id }, starterCampaignId),
    enabled: Boolean(user?.id),
    staleTime: 0, // The player comes back to this page from the game.
    refetchOnMount: 'always',
    retry: false,
  });
}

/** Asked for only when no story goes on. */
export function useFinishedHero(
  enabled: boolean,
): UseQueryResult<{ id: string; name: string } | null> {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['finished-hero', user?.id],
    queryFn: ({ client }) => loadFinishedHero({ client, userId: user?.id }),
    enabled: enabled && Boolean(user?.id),
    staleTime: 0,
    refetchOnMount: 'always',
    retry: false,
  });
}
