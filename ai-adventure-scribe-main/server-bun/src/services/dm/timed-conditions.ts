/**
 * #2336: a condition the story gives for some minutes runs on the real clock
 * (`story-conditions.ts`), and it ended without a word. Two ways out, both said in the story:
 * a long rest of 8 hours ends it, or its time runs out, also while the player is away.
 *
 * Database imports stay inside the functions, as in story-rest.ts, which imports this module.
 */

/** 2014 SRD 5.1: a long rest is at least 8 hours. */
const LONG_REST_MINUTES = 8 * 60;

/** "Poisoned ended", "Poisoned and Prone ended". */
export function endedText(names: string[]): string {
  return `${new Intl.ListFormat('en', { type: 'conjunction' }).format(names)} ended`;
}

/** Ends the hero's timed conditions that an 8-hour rest outlasts. Returns the names that were on. */
export async function endConditionsOnLongRest(characterId: string): Promise<string[]> {
  const { db } = await import('../../../../db/client');
  const { and, eq, inArray, lte } = await import('drizzle-orm');
  const { characterConditions, conditionsLibrary } = await import('../../../../db/schema/index');
  const ended = await db
    .update(characterConditions)
    .set({ isActive: false })
    .where(
      and(
        eq(characterConditions.characterId, characterId),
        eq(characterConditions.isActive, true),
        eq(characterConditions.durationType, 'minutes'),
        lte(characterConditions.durationValue, LONG_REST_MINUTES),
      ),
    )
    .returning({
      conditionId: characterConditions.conditionId,
      expiresAt: characterConditions.expiresAt,
    });
  const on = ended.filter((row) => !row.expiresAt || row.expiresAt > new Date());
  if (on.length === 0) return [];
  const names = await db
    .select({ name: conditionsLibrary.name })
    .from(conditionsLibrary)
    .where(
      inArray(
        conditionsLibrary.id,
        on.map((row) => row.conditionId),
      ),
    );
  return names.map((row) => row.name).sort();
}

/**
 * Posts one line for the conditions of the session's hero whose time ran out since the last turn.
 * The update is the claim: a second call finds no active row. A condition that is on again from a
 * newer row did not end, so its old row closes with no line.
 */
export async function sayConditionsThatRanOut(input: {
  sessionId: string;
  userId: string;
}): Promise<void> {
  const { ownedSessionCharacter } = await import('./dm-feature-gate.js');
  const character = await ownedSessionCharacter(input.sessionId, input.userId);
  if (!character) return;
  const { db } = await import('../../../../db/client');
  const { and, eq, lte } = await import('drizzle-orm');
  const { characterConditions, conditionsLibrary } = await import('../../../../db/schema/index');
  const { getActiveCharacterConditions } = await import('./story-conditions.js');
  const closed = await db
    .update(characterConditions)
    .set({ isActive: false })
    .from(conditionsLibrary)
    .where(
      and(
        eq(characterConditions.conditionId, conditionsLibrary.id),
        eq(characterConditions.characterId, character.id),
        eq(characterConditions.isActive, true),
        lte(characterConditions.expiresAt, new Date()),
      ),
    )
    .returning({ id: characterConditions.id, name: conditionsLibrary.name });
  if (closed.length === 0) return;
  const still = new Set((await getActiveCharacterConditions(character.id)).map((row) => row.name));
  const ended = [...new Set(closed.map((row) => row.name))]
    .filter((name) => !still.has(name))
    .sort();
  if (ended.length === 0) return;
  const { postEngineChatLine } = await import('../engine-chat-line.js');
  await postEngineChatLine({
    ...input,
    idSeed: `conditions-ran-out:${closed
      .map((row) => row.id)
      .sort()
      .join(',')}`,
    text: `⚙️ Engine: ${endedText(ended)}. The time ran out.`,
    context: { intent: 'story_conditions' },
  });
}
