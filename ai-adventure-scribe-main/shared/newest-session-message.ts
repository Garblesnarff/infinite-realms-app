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

/** The intents of a line that is the whole answer: the turn asked the DM nothing, or not again. */
const ENGINE_ANSWER_INTENTS = new Set([
  'combat_pending_intent',
  'combat_entry_declined',
  'combat_intent_no_event',
  'dice_command_error',
  'dice_roll_error',
]);

/**
 * A line that answers the player without the DM (#2236): "You cannot rest in a fight", a death save,
 * a safety command, "That action could not be resolved".
 */
function isEngineAnswer(context: Record<string, unknown> | null | undefined): boolean {
  if (!context) return false;
  const { intent, kind } = context;
  return (
    (typeof intent === 'string' &&
      (ENGINE_ANSWER_INTENTS.has(intent) || intent.startsWith('safety_'))) ||
    kind === 'combat_entry_expired'
  );
}

/** A line with a result card: the engine did act, so it stands also when the turn failed after it. */
const hasEngineCard = (context: Record<string, unknown> | null | undefined): boolean =>
  Array.isArray(context?.engineCards) && context.engineCards.length > 0;

/**
 * A line that a fight left behind: the XP of a won fight, the arrows found again, the "Combat has
 * ended" summary. The engine did act on the message, so a second try could open the fight again,
 * also when the telling failed after it.
 */
function isFightResult(context: Record<string, unknown> | null | undefined): boolean {
  const summary = context?.combatData as { type?: unknown } | null | undefined;
  return Boolean(context?.combatEncounterId) || summary?.type === 'summary';
}

/** One row, as the tab holds it or as the server sends it. */
export interface TurnRow {
  id?: unknown;
  sender?: unknown;
  context?: unknown;
}

/**
 * The newest turn row of a newest-first list, and whether the rows behind it leave it unanswered
 * (#2236). The one rule for the tab and the server:
 * - a DM answer, a player's message, a newer turn (`beginsNewerTurn`) and what a fight left behind
 *   (`isFightResult`) are turns;
 * - an engine line can be the whole answer (`isEngineAnswer`), but not when the turn failed after
 *   it: then it was only a notice on the way. A line with a result card always counts;
 * - each other line belongs to the turn that ran ("The Scholar equips the Dagger"). The server does
 *   such a thing once for one player message, so a second try is safe.
 * `turnFailed` starts true for a Retry, which only a failed turn or a checked offer shows.
 */
export function newestTurnRow<Row extends TurnRow>(
  newestFirst: Iterable<Row>,
  turnFailed = false,
): { row: Row | null; turnFailed: boolean } {
  let failed = turnFailed;
  for (const row of newestFirst) {
    if (row.sender !== 'system') return { row, turnFailed: failed };
    const context = row.context as Record<string, unknown> | null | undefined;
    if (context?.intent === 'error_recovery') {
      failed = true;
      continue;
    }
    const isTurn =
      isFightResult(context) ||
      hasEngineCard(context) ||
      beginsNewerTurn({ sender: 'system', context: context as DialogueRow['context'] });
    if (isTurn || (!failed && isEngineAnswer(context))) return { row, turnFailed: failed };
  }
  return { row: null, turnFailed: failed };
}

/** Whether `messageId` is the player's newest message and nothing answers it. */
export async function isPlayerMessageNewest(
  listPage: ListSessionMessagePage,
  messageId: string,
  { turnFailed = false }: { turnFailed?: boolean } = {},
): Promise<boolean> {
  let failed = turnFailed;
  for (let offset = 0; ; offset += NEWEST_CHECK_PAGE_SIZE) {
    const { messages, total } = await listPage(offset, NEWEST_CHECK_PAGE_SIZE);
    const rows = [...messages]
      .reverse()
      .map(({ id, speaker_type, context }) => ({ id, sender: speaker_type, context }));
    const newest = newestTurnRow(rows, failed);
    if (newest.row) return newest.row.id === messageId && newest.row.sender === 'player';
    failed = newest.turnFailed;
    if (messages.length === 0 || offset + NEWEST_CHECK_PAGE_SIZE >= total) return false;
  }
}
