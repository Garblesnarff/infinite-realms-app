/**
 * Extract the spell_id from the sheet Cast button's `[spell_id=<id>, ...]` tag (#709).
 *
 * Pure, no DB imports — safe to unit-test in the vitest job.
 *
 * @module server/services/combat/spell-cast-tag
 */

/**
 * The player's words without the sheet's tag. Its comma would split the player's one clause in two,
 * and neither half reads as a spell (#2415). The client drops the same tag from the bubble.
 */
export const withoutSpellCastTag = (input: string): string =>
  input.replace(/\s*\[spell_id=[^\]]*\]/g, '');

/**
 * Extract the spell_id from a `[spell_id=<id>, ...]` tag, if present. An id can be a stored name
 * with spaces ("Create or Destroy Water"), so it ends at the comma or the bracket (#2291).
 */
export function extractSpellIdFromPrompt(prompt: string): string | null {
  const match = prompt.match(/\[spell_id=([^\],]+)/);
  return match?.[1]?.trim() || null;
}
