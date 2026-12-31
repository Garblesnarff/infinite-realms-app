/**
 * A signal that aborts when either signal does. `AbortSignal.any` came with Safari 17.4, and
 * without it no line could be read aloud on an older iPhone (#1941).
 */
export function joinSignals(first: AbortSignal | undefined, second: AbortSignal): AbortSignal {
  if (!first) return second;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([first, second]);
  const joined = new AbortController();
  for (const signal of [first, second]) {
    const stop = () => joined.abort(signal.reason);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  }
  return joined.signal;
}
