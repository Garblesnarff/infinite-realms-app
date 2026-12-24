/** The part of an engine row that says where it stands (`NpcEngineRow` on the server). */
interface EngineRowEvent {
  id?: string;
  sessionId?: string;
  sequence?: number | null;
  context?: { storyReplyId?: unknown } | null;
}

/**
 * Follows the engine rows that reach this tab while a turn runs, so the story of the turn can name
 * the last row that it tells (#2234). A row that is older than the player's message, or that belongs
 * to one reply (a paid price), can come late from the turn before and is not told here.
 */
export function followEngineRows(
  sessionId: string,
  playerSequence = 0,
): {
  /** Rows that this turn has and that no event brought. */
  note: (rows: readonly EngineRowEvent[] | undefined) => void;
  /** The newest row until now, or `fallbackRowId` when the engine wrote none. */
  lastRowId: (fallbackRowId?: string) => string | undefined;
  stop: () => void;
} {
  let last: { id: string; sequence: number } | null = null;
  // The server answered with rows that it had saved before, and did not say which.
  let unknown = false;
  const note = (rows: readonly EngineRowEvent[] | undefined): void => {
    for (const row of rows ?? []) {
      if (row.sessionId !== sessionId || !row.id || typeof row.sequence !== 'number') continue;
      if (row.sequence <= playerSequence || row.context?.storyReplyId) continue;
      if (!last || row.sequence > last.sequence) last = { id: row.id, sequence: row.sequence };
    }
  };
  const follow = (event: Event): void => note((event as CustomEvent<EngineRowEvent[]>).detail);
  const savedBefore = (): void => {
    unknown = true;
  };
  window.addEventListener('session-engine-rows', follow);
  window.addEventListener('session-engine-rows-saved', savedBefore);
  return {
    note,
    lastRowId: (fallbackRowId) => (unknown ? undefined : (last?.id ?? fallbackRowId)),
    stop: () => {
      window.removeEventListener('session-engine-rows', follow);
      window.removeEventListener('session-engine-rows-saved', savedBefore);
    },
  };
}
