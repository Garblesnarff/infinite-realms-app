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
 * #2048 review: when the first read misses, the server is usually still generating. Wait this long
 * before each further read (6 reads; the last one 150 s after the turn failed), and stop at the
 * first hit. 150 s covers both known ways a reply lands late:
 * - Generation runs on after the client's 90 s timer: a provider attempt may take 60 s
 *   (TEXT_PROVIDER_TIMEOUT_MS) and a schema retry makes a second one, so the reply can land
 *   up to about 30-60 s after the client gave up, later on a failover.
 * - A `ready` reply whose transcript write failed is published again by this same GET only
 *   once it has sat for DM_REPLY_PUBLISH_RETRY_GRACE_MS (120 s, #1502).
 * The gaps grow so a reply that lands at once shows fast, and a long wait costs six small reads.
 */
export const SAVED_REPLY_RETRY_DELAYS_MS = [3_000, 6_000, 12_000, 24_000, 45_000, 60_000] as const;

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

/**
 * Reads again on the SAVED_REPLY_RETRY_DELAYS_MS schedule after a first read missed. Resolves with
 * the reply at the first hit, or null when every read missed or `signal` aborted (the player sent
 * another turn or left the session). No read starts after the abort.
 */
export async function waitForSavedDmReply(
  sessionId: string,
  reservedRowId: string,
  signal: AbortSignal,
): Promise<ChatMessage | null> {
  for (const delayMs of SAVED_REPLY_RETRY_DELAYS_MS) {
    if (!(await sleepUnlessAborted(delayMs, signal))) return null;
    const reply = await readSavedDmReply(sessionId, reservedRowId);
    if (signal.aborted) return null;
    if (reply) return reply;
  }
  return null;
}

/** False when `signal` aborts before `ms` pass. */
function sleepUnlessAborted(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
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
