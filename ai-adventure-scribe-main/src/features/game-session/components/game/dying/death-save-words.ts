import type { DeathSaveOutcome } from '@/services/combat/death-save-turn';

/**
 * What the last death save did, in plain words: "Last roll: 7. Failed. 2 of 3." (#2402).
 * Null when there was none, or when the count now is not the one that this save left.
 */
export function lastDeathSaveWords(
  last: DeathSaveOutcome | undefined,
  now: { successes: number; failures: number },
): string | null {
  if (!last || last.roll === 20 || last.successes !== now.successes || last.failures > now.failures)
    return null;
  const said = last.saved
    ? `Saved. ${last.successes} of 3.`
    : last.roll === 1
      ? `Failed. A 1 counts as two. ${last.failures} of 3.`
      : `Failed. ${last.failures} of 3.`;
  // A hit on a hero who is down is a failure too, and no die of his.
  const hit = now.failures > last.failures ? ` A hit since then: ${now.failures} of 3 failed.` : '';
  return `Last roll: ${last.roll}. ${said}${hit}`;
}
