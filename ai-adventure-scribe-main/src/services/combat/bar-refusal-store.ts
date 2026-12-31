/**
 * The words of the last refused press in a fight. They live outside the action bar, because the bar
 * leaves the page while the player rolls a die: a refusal that came after the die was written to a bar
 * that was gone, and the player saw nothing (#2396).
 */
let refusal: { encounterId: string; turn: string; text: string } | null = null;
let actionsRunning = 0;
const listeners = new Set<() => void>();

/** `turn` is the round and the creature whose turn it was at the press. */
export function showBarRefusal(encounterId: string, turn: string, text: string): void {
  refusal = { encounterId, turn, text };
  listeners.forEach((listener) => listener());
}

export function clearBarRefusal(): void {
  if (!refusal) return;
  refusal = null;
  listeners.forEach((listener) => listener());
}

export const readBarRefusal = (): typeof refusal => refusal;

/** An action that runs can still be refused, so its words outlive the bar. */
export function beginBarAction(): void {
  actionsRunning += 1;
}

export function endBarAction(): void {
  actionsRunning -= 1;
}

export function subscribeBarRefusal(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    // Words that were on the page do not come back with the next bar.
    if (!listeners.size && !actionsRunning) refusal = null;
  };
}
