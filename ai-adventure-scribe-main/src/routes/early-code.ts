/**
 * Code that is fetched before the player needs it (#2357). It must never cost him anything: it
 * waits for the page he is reading, it respects "save data", and a failure does not reload the
 * page (loadChunkQuietly).
 */
import { loadChunkQuietly } from './chunk-reload';

const CHECK_MS = 500;
/** A page whose pictures never finish does not hold the code back for longer than this. */
const PICTURES_MAX_MS = 10_000;

/** The game screen. The route and the adventure page load it through this one import. */
export const loadGamePage = () =>
  import('@/features/game-session/components/game/GameContentWithErrorBoundary');

function savesData(): boolean {
  return Boolean((navigator as { connection?: { saveData?: boolean } }).connection?.saveData);
}

function picturesLoaded(): boolean {
  return [...document.images].every((image) => image.complete || image.loading === 'lazy');
}

/** Runs `load` once: the pictures are there and the browser is idle. Returns the cancel function. */
export function fetchWhenIdle(load: () => Promise<unknown>): () => void {
  if (savesData()) return () => undefined;
  let idle: number | undefined;
  const run = (): void => {
    loadChunkQuietly(load).catch(() => undefined);
  };
  const started = Date.now();
  const timer = window.setInterval(() => {
    if (!picturesLoaded() && Date.now() - started < PICTURES_MAX_MS) return;
    window.clearInterval(timer);
    // Safari has no requestIdleCallback.
    if (typeof window.requestIdleCallback === 'function') idle = window.requestIdleCallback(run);
    else run();
  }, CHECK_MS);
  return () => {
    window.clearInterval(timer);
    if (idle !== undefined) window.cancelIdleCallback(idle);
  };
}
