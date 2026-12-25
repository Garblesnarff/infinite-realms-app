/**
 * #2291: what a resolved healing spell of a story turn does to the DM's request and reply. No
 * database here: the generate route loads this module, and story-healing.ts only when it is needed.
 */
export type StoryHealing =
  /** The engine healed. The DM reads the line as a fact. */
  | { kind: 'healed'; line: string }
  /** Nothing was spent. The player reads the line, and the DM is not asked. */
  | { kind: 'asks'; line: string };

/** The fact for the DM, in the block shape of the other actions that the engine resolved. */
export function storyHealingDirective(line: string): string {
  return `<healing_spell>The player cast a healing spell. The engine has already resolved it: ${line} Do NOT request a roll for it. Do NOT invent a different amount of healing. Narrate the healing truthfully as part of the turn.</healing_spell>`;
}

/** Drops a roll that the DM still asks for: the engine rolled the healing already. */
export function dropHealingRolls(envelope: Record<string, unknown>): void {
  if (!Array.isArray(envelope.roll_requests)) return;
  envelope.roll_requests = envelope.roll_requests.filter(
    (request: { type?: unknown; purpose?: unknown } | null) =>
      !(request?.type === 'damage' && /heal|cure/i.test(String(request.purpose ?? ''))),
  );
}
