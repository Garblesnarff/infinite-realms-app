/**
 * #1872: the context of a story cast's engine line ("Burning Hands: 1st-level slot spent,
 * 1 of 2 left."). The server writes it on the system row; the client reads its intent to keep
 * the row out of the DM's conversation history (the DM already knows it cast the spell).
 */
export const STORY_CAST_LINE_CONTEXT = { intent: 'story_cast', origin: 'story' } as const;

export function isStoryCastLine(context: unknown): boolean {
  return (
    (context as { intent?: unknown } | null | undefined)?.intent === STORY_CAST_LINE_CONTEXT.intent
  );
}
