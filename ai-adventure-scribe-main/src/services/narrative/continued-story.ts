/**
 * #2336: what the opening of a later session goes on from. The server decides which session came
 * before, or that this one starts from the beginning; this file cuts its last lines to a sane length.
 */
import type { ContinuedStory } from '@/services/ai/shared/types';

import logger from '@/lib/logger';
import { formatConversationHistoryMessage } from '@/services/ai/shared/conversation-history';
import { selectRecentMessagesWithinTokenBudget } from '@/services/ai/shared/token-budget';
import { userDataApi, type StoryBefore } from '@/services/user-data-api';

/** All the last lines together: about 8,000 letters, and 4,000 beside a recap. */
const LAST_LINES_TOKENS = 2_000;
const LAST_LINES_TOKENS_WITH_RECAP = 1_000;
/** One line. A longer one keeps its end, because the story stopped there. */
const LINE_LETTERS = 1_500;

function renderLine({ speaker, text }: StoryBefore['lines'][number]): string {
  const line = formatConversationHistoryMessage({
    id: '',
    timestamp: '',
    role: speaker === 'player' ? 'user' : 'assistant',
    speakerType: speaker,
    content: text,
  } as unknown as Parameters<typeof formatConversationHistoryMessage>[0]);
  if (line.length <= LINE_LETTERS) return line;
  return `${speaker === 'player' ? 'Player' : 'DM'}: …${line.slice(-LINE_LETTERS)}`;
}

export interface StoryOfLastSession {
  /** Null for a start from the beginning. */
  story: ContinuedStory | null;
  recap: string | null;
}

export async function fetchContinuedStory(
  sessionId: string,
  /** The scene that the server put in the new session. */
  scene: string | null | undefined,
): Promise<StoryOfLastSession> {
  try {
    const before = await userDataApi.getStoryBefore(sessionId);
    if (!before) return { story: null, recap: null };
    const lines = selectRecentMessagesWithinTokenBudget(
      before.lines,
      renderLine,
      before.recap ? LAST_LINES_TOKENS_WITH_RECAP : LAST_LINES_TOKENS,
    );
    return {
      story: {
        ...(before.scene ? { scene: before.scene } : {}),
        ...(lines.length ? { lastLines: lines.join('\n\n') } : {}),
      },
      recap: before.recap,
    };
  } catch (error) {
    // A later session must not open the campaign again, so the opening gets what the page has.
    logger.warn('[Initial Greeting] Could not read the last session:', error);
    userDataApi.reportClientFailure(
      'story_before_fetch_failed',
      sessionId,
      error instanceof Error ? error.message : String(error),
    );
    return { story: scene ? { scene } : {}, recap: null };
  }
}
