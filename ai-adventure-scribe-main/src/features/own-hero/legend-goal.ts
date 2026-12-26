import { safeReturnTo } from '@/features/auth/components/safe-return-to';

/**
 * #2344: what the player wanted when he pressed "See the Legend plan" or "Upgrade to Legend". It is
 * kept in the tab over the account page and the payment, so that the way back can be offered.
 */
const KEY = 'ir-legend-goal';
const MAX_AGE_MS = 2 * 60 * 60 * 1000;

export function keepLegendGoal(path: string): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ path, at: Date.now() }));
  } catch {
    // Storage unavailable: the account page then offers only the running story.
  }
}

export function readLegendGoal(): { path: string; label: string } | null {
  let kept: { path?: unknown; at?: unknown } | null = null;
  try {
    kept = JSON.parse(sessionStorage.getItem(KEY) ?? 'null');
  } catch {
    return null;
  }
  if (typeof kept?.at !== 'number' || Date.now() - kept.at > MAX_AGE_MS) return null;
  const path = safeReturnTo(typeof kept.path === 'string' ? kept.path : null);
  if (!path) return null;
  if (path.startsWith('/explore/')) return { path, label: 'Play with your own hero' };
  if (path.startsWith('/app/characters/create')) return { path, label: 'Make your hero' };
  if (/^\/app\/game\//.test(path)) {
    // `new=true` starts a new story each time. This way back opens the one that is there.
    const url = new URL(path, window.location.origin);
    url.searchParams.delete('new');
    return {
      path: `${url.pathname}${url.search}${url.hash}`,
      label: 'Go back to the adventure',
    };
  }
  return { path, label: 'Go back to where you were' };
}
