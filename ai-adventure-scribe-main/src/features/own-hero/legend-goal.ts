import { safeReturnTo } from '@/features/auth/components/safe-return-to';

/**
 * #2344, #2393: what the player wanted when he went to the plan page, and the page he came from. It
 * is kept in the tab over the account page and the payment. After the payment the wish is the way
 * on; without a payment the page is the way back.
 */
const KEY = 'ir-legend-goal';
const MAX_AGE_MS = 2 * 60 * 60 * 1000;
const GAME_PAGE = /^\/app\/game\//;
const PLAN_PAGE = /^(\/app)?\/account(?![^/?#])/;

/** The hash that opens the chronicle on the end screen of a story. */
export const END_CHRONICLE_HASH = '#chronicle';
/** The search parameter that opens a session's chronicle in the Sessions tab. */
export const CHRONICLE_PARAM = 'chronicle';

interface Kept {
  at: number;
  /** Whose wish it is. Another player can sign in to the same tab. */
  userId: string;
  /** The way on with Legend. Null: he pressed "Upgrade" in the menu, with no wish. */
  path: string | null;
  heroName: string | null;
  back: string | null;
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function readKept(userId: string | undefined): Kept | null {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Record<string, unknown>;
    if (typeof kept?.at !== 'number' || Date.now() - kept.at > MAX_AGE_MS) return null;
    if (!userId || kept.userId !== userId) return null;
    return {
      at: kept.at,
      userId,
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
  /** The signed-in player. Nothing is kept without him. */
  userId: string | undefined;
  back: string;
  path?: string | null;
  heroName?: string | null;
}): void {
  if (!goal.userId) return;
  const earlier = readKept(goal.userId);
  const wish = goal.path ? { path: goal.path, heroName: goal.heroName ?? null } : earlier;
  write({
    userId: goal.userId,
    path: wish?.path ?? null,
    heroName: wish?.heroName ?? null,
    // "Upgrade" in the menu of the plan page itself leads nowhere, so there is no way back to it.
    back: PLAN_PAGE.test(goal.back) ? (earlier?.back ?? null) : goal.back,
  });
}

/** `new=true` starts a new story each time. A way back opens the one that is there. */
function sameStory(path: string): string {
  if (!GAME_PAGE.test(path)) return path;
  const url = new URL(path, window.location.origin);
  url.searchParams.delete('new');
  return `${url.pathname}${url.search}${url.hash}`;
}

const isChronicle = (path: string): boolean =>
  path.endsWith(END_CHRONICLE_HASH) || new RegExp(`[?&]${CHRONICLE_PARAM}=`).test(path);

/** What he wanted, in words: the button after the payment, and the sentence before it. */
function wishWords(path: string, heroName: string | null): { label: string; wish: string } {
  if (isChronicle(path)) {
    return {
      label: 'Go to your chronicle',
      wish: 'With Legend you get the full chronicle of your story.',
    };
  }
  if (/^\/explore(\?|$)/.test(path)) {
    const hero = heroName ?? 'your hero';
    return {
      label: `Take ${hero} into a new adventure`,
      wish: `With Legend you can take ${hero} into a new adventure.`,
    };
  }
  if (path.startsWith('/app/characters/create')) {
    return { label: 'Make your hero', wish: 'With Legend you can make your own hero.' };
  }
  const wish = 'With Legend you can take your heroes into every adventure.';
  if (path.startsWith('/explore/')) return { label: 'Play with your own hero', wish };
  if (GAME_PAGE.test(path)) return { label: 'Go back to the adventure', wish };
  return { label: 'Go back to where you were', wish };
}

/** The way on after the payment. */
export function readLegendGoal(userId: string | undefined): { path: string; label: string } | null {
  const kept = readKept(userId);
  if (!kept?.path) return null;
  const path = sameStory(kept.path);
  return { path, label: wishWords(path, kept.heroName).label };
}

/** The sentence on the plan page before the payment. */
export function readLegendWish(userId: string | undefined): string | null {
  const kept = readKept(userId);
  return kept?.path ? wishWords(kept.path, kept.heroName).wish : null;
}

/** The page that he came from. There is always one, so "not now" is always possible. */
export function readWayBack(userId: string | undefined): { path: string; label: string } {
  const kept = readKept(userId);
  const back = kept?.back ? sameStory(kept.back) : null;
  if (!back || back === '/app') return { path: '/app', label: 'Back to your adventures' };
  if (isChronicle(back)) return { path: back, label: 'Back to your chronicle' };
  if (GAME_PAGE.test(back)) return { path: back, label: 'Back to your story' };
  if (back.startsWith('/explore/')) return { path: back, label: 'Back to the adventure' };
  return { path: back, label: 'Back to where you were' };
}
