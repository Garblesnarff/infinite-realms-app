import { beginsNewerTurn } from './dialogue-order';

import type { DialogueRow } from './dialogue-order';

/**
 * #2057: whether a session's newest turn is still one player message.
 *
 * `GET /v1/sessions/:id/messages` counts `offset` from the NEWEST row: the server orders by the
 * place in the story (`dialogue-order.ts`), applies `limit` and `offset`, then returns the page
 * oldest-first (`SessionMessageService.getRecentMessages`). So offset 0 holds the newest rows, and
 * each next page (offset + limit) is older. Shared so the server's real-DB test runs this same
 * check against the real route.
 */

/** The fields of one `GET …/messages` row this check reads. */
export interface SessionMessageRow {
  id?: unknown;
  speaker_type?: unknown;
  context?: unknown;
}

/** One `GET …/messages?offset=&limit=` read. */
export type ListSessionMessagePage = (
  offset: number,
  limit: number,
) => Promise<{ messages: readonly SessionMessageRow[]; total: number }>;

/** Rows per read. The route allows up to 200; one page is almost always enough. */
export const NEWEST_CHECK_PAGE_SIZE = 50;

/**
 * A line that belongs to the turn that runs is not a turn, so the check looks past it (#2236): the
 * "Something went wrong" row of the failed try, or what the server wrote before the DM failed ("The
 * Scholar equips the Dagger"). The server does such a thing once for one player message.
 */
const isLineOfTheTurn = (row: SessionMessageRow): boolean =>
  row.speaker_type === 'system' &&
  !beginsNewerTurn({ sender: 'system', context: row.context as DialogueRow['context'] });

export async function isPlayerMessageNewest(
  listPage: ListSessionMessagePage,
  messageId: string,
): Promise<boolean> {
  for (let offset = 0; ; offset += NEWEST_CHECK_PAGE_SIZE) {
    const { messages, total } = await listPage(offset, NEWEST_CHECK_PAGE_SIZE);
    const newest = [...messages].reverse().find((row) => !isLineOfTheTurn(row));
    if (newest) return newest.id === messageId && newest.speaker_type === 'player';
    if (messages.length === 0 || offset + NEWEST_CHECK_PAGE_SIZE >= total) return false;
  }
}
