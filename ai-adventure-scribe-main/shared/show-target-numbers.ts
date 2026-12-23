/**
 * Whether a surface words a roll against its target number ("vs AC 15", "vs DC 13")
 * when the player has not chosen the setting themselves.
 *
 * Easy and any difficulty with "medium" in its name show a target's AC and a save's DC;
 * Hard and Deadly do not (#2393, Rob 2026-10-01). A difficulty that is none of these
 * shows them.
 *
 * One function for every surface: the client's "Show target numbers" default and the
 * server narration that hands the same numbers to the DM. The server cannot see the
 * player's local toggle, so the server follows the campaign's saved choice, then difficulty.
 */
export function showTargetNumbersByDefault(difficulty: string | null | undefined): boolean {
  const name = difficulty?.trim().toLowerCase() ?? '';
  if (name.includes('medium')) return true;
  return !name.includes('hard') && !name.includes('deadly');
}

/**
 * One rule for target numbers across client and server (#157). The player's local
 * choice wins on the client, but when it is absent (or on the server, which cannot
 * see it) the campaign's `rules_config.show_target_numbers` wins when it is a
 * boolean, and otherwise the difficulty default applies. A non-object or
 * non-boolean `rules_config` falls back to the difficulty default.
 */
export function showTargetNumbersFor(
  rulesConfig: unknown,
  difficulty: string | null | undefined,
): boolean {
  if (rulesConfig !== null && typeof rulesConfig === 'object' && !Array.isArray(rulesConfig)) {
    const flag = (rulesConfig as { show_target_numbers?: unknown }).show_target_numbers;
    if (typeof flag === 'boolean') return flag;
  }
  return showTargetNumbersByDefault(difficulty);
}

/** "vs DC 15", "vs AC 12 (+2 half cover = 14)", "vs passive Perception 13", "against DC 13". */
const TARGET_CLAUSE = String.raw`(?:vs (?:your )?(?:DC|AC|passive Perception)|against DC) \d+(?: \([^)]*\))?`;

/**
 * Engine text with the target number taken out, for when target numbers are off (#157). Nothing
 * is replaced with a placeholder, and text with no such clause comes back unchanged. The client's
 * display calls this for the player's copy; client and server call it for the facts and history
 * that go to the DM.
 */
export function hideCheckTargetNumbers(line: string): string {
  if (!new RegExp(TARGET_CLAUSE).test(line)) return line;
  return (
    line
      // A clause that is a whole sentence ("vs DC 13. PASS") goes with its period.
      .replace(new RegExp(String.raw`(^|[.!?]\s+)${TARGET_CLAUSE}\.\s*`, 'g'), '$1')
      // Before punctuation the clause takes its space, so the sentence keeps its period.
      .replace(new RegExp(String.raw`\s+${TARGET_CLAUSE}(?=[,.;:!?)])`, 'g'), '')
      .replace(new RegExp(String.raw`(^|\s)${TARGET_CLAUSE}`, 'g'), '$1')
      .replace(/ {2,}/g, ' ')
      .trim()
  );
}
