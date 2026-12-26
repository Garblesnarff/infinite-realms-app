import { safeReturnTo } from '@/features/auth/components/safe-return-to';

/**
 * #2344, #2393: what the player wanted when he went to the plan page, and the page he came from. It
 * is kept in the tab over the account page and the payment. After the payment the wish is the way
 * on; without a payment the page is the way back.
 */
const KEY = 'ir-legend-goal';
const MAX_AGE_MS = 2 * 60 * 60 * 1000;
const PLAN_PAGE = /^(\/app)?\/account(?![^/?#])/;

/** The hash that opens the chronicle on the end screen of a story. */
export const END_CHRONICLE_HASH = '#chronicle';
/** The search parameter that opens a session's chronicle in the Sessions tab. */
export const CHRONICLE_PARAM = 'chronicle';

interface Kept {
  at: number;
  /** The way on with Legend. Null: he pressed "Upgrade" in the menu, with no wish. */
  path: string | null;
  heroName: string | null;
  back: string | null;
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function readKept(): Kept | null {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Record<string, unknown>;
    if (typeof kept?.at !== 'number' || Date.now() - kept.at > MAX_AGE_MS) return null;
    return {
      at: kept.at,
      path: safeReturnTo(text(kept.path)),
      heroName: text(kept.heroName),
      back: safeReturnTo(text(kept.back)),
    };
  } catch {
    return null;
  }
}

function write(kept: Omit<Kept, 'at'>): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ ...kept, at: Date.now() }));
  } catch {
    // Storage unavailable: the account page then offers only the running story.
  }
}

/** The player goes to the plan page from `back`. Without a `path` his last wish stays. */
export function keepLegendGoal(goal: {
  back: string;
  path?: string | null;
  heroName?: string | null;
}): void {
  const earlier = readKept();
  const wish = goal.path ? { path: goal.path, heroName: goal.heroName ?? null } : earlier;
  write({
    path: wish?.path ?? null,
    heroName: wish?.heroName ?? null,
    // "Upgrade" in the menu of the plan page itself leads nowhere, so there is no way back to it.
    back: PLAN_PAGE.test(goal.back) ? (earlier?.back ?? null) : goal.back,
  });
}

/** `new=true` starts a new story each time. A way back opens the one that is there. */
function sameStory(path: string): string {
  if (!path.startsWith('/app/game/')) return path;
  const url = new URL(path, window.location.origin);
  url.searchParams.delete('new');
  return `${url.pathname}${url.search}${url.hash}`;
}

const isChronicle = (path: string): boolean =>
  path.endsWith(END_CHRONICLE_HASH) || new RegExp(`[?&]${CHRONICLE_PARAM}=`).test(path);

export interface LegendGoal {
  path: string;
  /** The button after the payment. */
  label: string;
  /** The sentence on the plan page before the payment. */
  wish: string;
}

export function readLegendGoal(): LegendGoal | null {
  const kept = readKept();
  if (!kept?.path) return null;
  const path = sameStory(kept.path);
  if (isChronicle(path)) {
    return {
      path,
      label: 'Go to your chronicle',
      wish: 'With Legend you get the full chronicle of your story.',
    };
  }
  if (/^\/explore(\?|$)/.test(path)) {
    const label = `Take ${kept.heroName ?? 'your hero'} into a new adventure`;
    return { path, label, wish: `With Legend you can ${label[0].toLowerCase()}${label.slice(1)}.` };
  }
  if (path.startsWith('/app/characters/create')) {
    return { path, label: 'Make your hero', wish: 'With Legend you can make your own hero.' };
  }
  const wish = 'With Legend you can take your heroes into every adventure.';
  if (path.startsWith('/explore/')) return { path, label: 'Play with your own hero', wish };
  if (path.startsWith('/app/game/')) return { path, label: 'Go back to the adventure', wish };
  return { path, label: 'Go back to where you were', wish };
}

/** The page that he came from. There is always one, so "not now" is always possible. */
export function readWayBack(): { path: string; label: string } {
  const kept = readKept();
  const back = kept?.back ? sameStory(kept.back) : null;
  if (!back || back === '/app') return { path: '/app', label: 'Back to your adventures' };
  if (isChronicle(back)) return { path: back, label: 'Back to your chronicle' };
  if (back.startsWith('/app/game/')) return { path: back, label: 'Back to your story' };
  if (back.startsWith('/explore/')) return { path: back, label: 'Back to the adventure' };
  return { path: back, label: 'Back to where you were' };
}
