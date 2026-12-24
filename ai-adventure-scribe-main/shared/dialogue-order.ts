/**
 * The order of a session's rows (#2234). A story can be saved after a newer engine line, so it does
 * not stand by its own number but directly after the last row that it tells. The key is
 * `(tellsThroughSequence or the row's own number; a normal row before a story; the own number)`.
 * A story that is on time stands where it is saved: `placeOfStory` moves it past the lines of its own
 * turn, and only a newer turn stops it.
 * `rowPlace` in `session-message-service.ts` is the same key in SQL, for saved rows.
 */
export interface DialogueRow {
  id?: string;
  sequenceNumber?: number;
  sender?: string | null;
  context?: {
    tellsThroughRowId?: unknown;
    tellsThroughSequence?: unknown;
    storyReplyId?: unknown;
    combatEncounterId?: unknown;
    actionId?: unknown;
    kind?: unknown;
    engineCards?: unknown;
  } | null;
}

/** The mark of the line that seats a fight, which the server writes. */
export const COMBAT_SEATING_CONTEXT = { kind: 'combat_seating' } as const;

/**
 * Whether a row begins something that the story before it does not tell: the player speaks, a fight
 * is seated, or a combatant acts (`storeEngineRow` is the only writer that puts both ids on a row).
 * Every other line (an equip, a price, XP, a slot, a notice) belongs to the turn that runs.
 */
export function beginsNewerTurn({ sender, context }: DialogueRow): boolean {
  if (sender === 'player') return true;
  if (sender !== 'system' || !context) return false;
  // This tab's own copy of the seating line has the initiative card in place of the mark.
  const cards = context.engineCards as Array<{ kind?: unknown } | null> | undefined;
  return (
    Boolean(context.combatEncounterId && context.actionId) ||
    context.kind === COMBAT_SEATING_CONTEXT.kind ||
    (Array.isArray(cards) && cards[0]?.kind === 'initiative')
  );
}

/**
 * The place of a story that names a row at `anchor`. `between` holds the normal rows after that row
 * and before the story, in order. With no newer turn among them, it is the place of the last one:
 * the story stands where it was saved.
 */
export function placeOfStory(
  anchor: number,
  between: ReadonlyArray<{ row: DialogueRow; place: number }>,
): number {
  const stop = between.findIndex(({ row }) => beginsNewerTurn(row));
  return between.slice(0, stop < 0 ? undefined : stop).at(-1)?.place ?? anchor;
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
  const anchorOf = ({ context }: DialogueRow): unknown =>
    context?.tellsThroughRowId ? placeOfId.get(context.tellsThroughRowId) : undefined;
  const normalRows = rows
    .map((row, index) => ({ row, place: ownPlaces[index] }))
    .filter(({ row }) => (row.context?.tellsThroughSequence ?? anchorOf(row)) === undefined)
    .sort((a, b) => a.place - b.place);
  const toldPlaces = rows.map((row, index): unknown => {
    const saved = row.context?.tellsThroughSequence;
    const anchor = anchorOf(row);
    if (saved !== undefined || typeof anchor !== 'number') return saved;
    return placeOfStory(
      anchor,
      normalRows.filter(({ place }) => place > anchor && place < ownPlaces[index]),
    );
  });
  const placeOfReply = new Map<unknown, unknown>(
    rows.map(({ id }, index) => [id, toldPlaces[index]]),
  );
  return rows
    .map((row, index) => {
      const own = ownPlaces[index];
      // An engine line of a reply (a paid or a refused price) moves up with the reply.
      const reply = row.context?.storyReplyId && placeOfReply.get(row.context.storyReplyId);
      const told = toldPlaces[index] ?? (typeof reply === 'number' && own > reply ? reply : null);
      return typeof told === 'number'
        ? { row, index, place: told, story: 1, own }
        : { row, index, place: own, story: 0, own };
    })
    .sort((a, b) => a.place - b.place || a.story - b.story || a.own - b.own || a.index - b.index)
    .map(({ row }) => row);
}
