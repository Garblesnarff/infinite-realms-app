/**
 * #2057: a long session (over 50 rows) whose newest turn is a player message with no reply, and
 * a model of how `GET /v1/sessions/:id/messages` pages it.
 *
 * The server half (`newest-message-2057.real-db.test.ts`) seeds these rows, checks that the real
 * route returns exactly `routePage(...)` for each read the check makes, and runs the shared check
 * against the real route. The client half (`held-entry-recovery.test.tsx`) feeds `routePage` to
 * the client.
 */

export interface LongSessionRow {
  id: string;
  speaker_type: 'player' | 'dm' | 'system';
  message: string;
  timestamp: string;
  context: Record<string, unknown> | null;
}

/** 30 answered turns (60 rows), then the player's unanswered message, then the failed turn's notice. */
export const LONG_SESSION_TURNS = 30;
export const LONG_SESSION_ROW_COUNT = LONG_SESSION_TURNS * 2 + 2;

const rowId = (index: number): string =>
  `00000000-0000-4000-8000-${String(2057_0000 + index).padStart(12, '0')}`;

/** The unanswered player message: the newest turn. */
export const ORPHANED_PLAYER_ROW_ID = rowId(LONG_SESSION_TURNS * 2);
export const ORPHANED_PLAYER_TEXT = 'I knock twice on the chapel door and wait.';

/** The session's rows, oldest first, one minute apart. */
export function longSessionRows(): LongSessionRow[] {
  const start = Date.parse('2026-10-14T19:00:00.000Z');
  const at = (index: number): string => new Date(start + index * 60_000).toISOString();
  const rows: LongSessionRow[] = [];
  for (let turn = 0; turn < LONG_SESSION_TURNS; turn += 1) {
    rows.push({
      id: rowId(turn * 2),
      speaker_type: 'player',
      message: `I search the cellar, step ${turn + 1}.`,
      timestamp: at(turn * 2),
      context: null,
    });
    rows.push({
      id: rowId(turn * 2 + 1),
      speaker_type: 'dm',
      message: `Dust and old barrels, step ${turn + 1}.`,
      timestamp: at(turn * 2 + 1),
      context: null,
    });
  }
  rows.push({
    id: ORPHANED_PLAYER_ROW_ID,
    speaker_type: 'player',
    message: ORPHANED_PLAYER_TEXT,
    timestamp: at(LONG_SESSION_TURNS * 2),
    context: null,
  });
  rows.push({
    id: rowId(LONG_SESSION_TURNS * 2 + 1),
    speaker_type: 'system',
    message: 'Something went wrong while processing your turn.',
    timestamp: at(LONG_SESSION_TURNS * 2 + 1),
    context: { intent: 'error_recovery' },
  });
  return rows;
}

/**
 * The page the route returns for `offset` and `limit`: offset counts from the newest row, the page
 * comes back oldest-first, and a page past the end has total 0.
 */
export function routePage<Row>(
  rows: readonly Row[],
  offset: number,
  limit: number,
): { messages: Row[]; total: number } {
  const newestFirst = [...rows].reverse();
  const messages = newestFirst.slice(offset, offset + limit).reverse();
  // The route reads `total` from count(*) OVER() on the page's rows: a page past the end has none.
  return { messages, total: messages.length > 0 ? rows.length : 0 };
}
