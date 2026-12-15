import type { ChatMessage } from '@/types/game';

import { sessionRowToChatMessage } from '@/hooks/use-messages';
import { fetchSessionTrackers } from '@/services/session-trackers';
import { userDataApi } from '@/services/user-data-api';

/** How many of the session's newest rows are searched for the turn's reply. */
export const SAVED_REPLY_WINDOW = 20;

/**
 * The failed turn's error waits on this read, so it is bounded. A dead connection would
 * otherwise hold the error back for each request's own 30 s ceiling.
 */
export const SAVED_REPLY_READ_TIMEOUT_MS = 5_000;

/**
 * #2048: a turn that ended without its reply on screen (the stream closed with no `done`, the
 * client timer fired, or the connection dropped) may still have a reply the server saved under the
 * turn's reserved id (#2218). Read the session's newest rows and return that DM row, with the
 * server's current story trackers, ready to render. Null when the row is not there or a read fails:
 * the caller then keeps its error and Retry.
 */
export async function readSavedDmReply(
  sessionId: string,
  reservedRowId: string,
): Promise<ChatMessage | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), SAVED_REPLY_READ_TIMEOUT_MS);
  });
  try {
    return await Promise.race([readReply(sessionId, reservedRowId), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function readReply(sessionId: string, reservedRowId: string): Promise<ChatMessage | null> {
  try {
    // The route counts `offset` from the newest row (session-message-service getRecentMessages).
    const { messages } = await userDataApi.listSessionMessages(sessionId, 0, SAVED_REPLY_WINDOW);
    const row = messages.find(
      (message: { id?: unknown; speaker_type?: unknown }) =>
        message.id === reservedRowId && message.speaker_type === 'dm',
    );
    if (!row) return null;
    const reply = sessionRowToChatMessage(row);
    // The tracker line rides in the generate reply this turn never received; the stored row does
    // not carry it. Read the server's value, the same read the reply path falls back to.
    const storyTrackers = await fetchSessionTrackers(sessionId);
    return storyTrackers && storyTrackers.length > 0
      ? { ...reply, context: { ...reply.context, storyTrackers } }
      : reply;
  } catch {
    return null;
  }
}
