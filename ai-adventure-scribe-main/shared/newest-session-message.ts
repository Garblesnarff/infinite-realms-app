/**
 * #2057: whether a session's newest saved message is still one player message.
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

/** A failed turn's "Something went wrong" row is not a turn: the check looks past it. */
const isErrorRecoveryRow = (row: SessionMessageRow): boolean =>
  row.speaker_type === 'system' &&
  (row.context as Record<string, unknown> | null | undefined)?.intent === 'error_recovery';

export async function isPlayerMessageNewest(
  listPage: ListSessionMessagePage,
  messageId: string,
): Promise<boolean> {
  for (let offset = 0; ; offset += NEWEST_CHECK_PAGE_SIZE) {
    const { messages, total } = await listPage(offset, NEWEST_CHECK_PAGE_SIZE);
    const newest = [...messages].reverse().find((row) => !isErrorRecoveryRow(row));
    if (newest) return newest.id === messageId && newest.speaker_type === 'player';
    if (messages.length === 0 || offset + NEWEST_CHECK_PAGE_SIZE >= total) return false;
  }
}
