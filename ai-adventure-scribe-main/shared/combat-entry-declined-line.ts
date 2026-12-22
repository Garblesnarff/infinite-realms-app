/** #1595: the line for a fight the player declined and the DM asked for again. */
export const COMBAT_ENTRY_DECLINED_CONTEXT = { intent: 'combat_entry_declined' } as const;

/**
 * Naming the creature in an attack is what lifts a decline. `target` is null when no attack
 * line the player can type would name it (it is not on the session's roster).
 */
export const combatEntryDeclinedLine = (target: string | null): string =>
  target
    ? `You declined this fight. Type "I attack ${target}" to start it.`
    : 'You declined this fight, so it was not offered again.';

export function isCombatEntryDeclinedLine(context: unknown): boolean {
  return (
    (context as { intent?: unknown } | null | undefined)?.intent ===
    COMBAT_ENTRY_DECLINED_CONTEXT.intent
  );
}
