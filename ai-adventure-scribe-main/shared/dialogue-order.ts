/**
 * The order of a session's rows (#2234). A story can be saved after a newer engine line, so it does
 * not stand by its own number but directly after the last row that it tells. The key is
 * `(tellsThroughSequence or the row's own number; a normal row before a story; the own number)`.
 * `rowPlace` in `session-message-service.ts` is the same key in SQL, for saved rows.
 */
export interface DialogueRow {
  id?: string;
  sequenceNumber?: number;
  context?: {
    tellsThroughRowId?: unknown;
    tellsThroughSequence?: unknown;
    storyReplyId?: unknown;
  } | null;
}

/**
 * The rows in story order. A row that this tab added has no number until the next read. It gets a
 * place directly after the rows that were there when it was added; a story goes after the row that
 * it names.
 */
export function inDialogueOrder<T extends DialogueRow>(rows: readonly T[]): T[] {
  const step = 1 / (rows.length + 1);
  let last = 0;
  const ownPlaces = rows.map(({ sequenceNumber, context }) => {
    // A late story has a high number, but the rows added after it can be older than that number.
    const told = context?.tellsThroughSequence;
    if (typeof told === 'number') return sequenceNumber ?? told;
    // An older page is added behind newer rows, so `last` is the highest place, not the last one.
    const own = sequenceNumber ?? last + step;
    last = Math.max(last, own);
    return own;
  });
  const placeOfId = new Map<unknown, unknown>(
    rows.map(({ id, context }, index) => [id, context?.tellsThroughSequence ?? ownPlaces[index]]),
  );
  const toldPlace = ({ context }: DialogueRow): unknown =>
    context?.tellsThroughSequence ??
    (context?.tellsThroughRowId ? placeOfId.get(context.tellsThroughRowId) : undefined);
  const byId = new Map<unknown, DialogueRow>(rows.map((row) => [row.id, row]));
  return rows
    .map((row, index) => {
      // An engine line of a reply (a paid or a refused price) stands where the reply stands.
      const reply = row.context?.storyReplyId ? byId.get(row.context.storyReplyId) : undefined;
      const told = toldPlace(row) ?? (reply && toldPlace(reply));
      const own = ownPlaces[index];
      return typeof told === 'number'
        ? { row, index, place: told, story: 1, own }
        : { row, index, place: own, story: 0, own };
    })
    .sort((a, b) => a.place - b.place || a.story - b.story || a.own - b.own || a.index - b.index)
    .map(({ row }) => row);
}
