/**
 * Vite asks for a style file once in the life of a page. When code that comes early (#2357) asked
 * for one, the page that needs it does not wait for it, also when it is still on its way or failed.
 * So the next load waits here for the running ones and asks for the failed ones again.
 */

/** Our own built files. A font sheet of another host can be blocked, and is not ours to wait for. */
const BUILT_STYLES = 'link[rel="stylesheet"][href*="/assets/"]';

const lost = new Set<HTMLLinkElement>();
let earlyLoads = 0;

function onError(event: Event): void {
  const link = event.target;
  if (link instanceof HTMLLinkElement && link.matches(BUILT_STYLES)) lost.add(link);
}

/** Notes the style files that fail while `load` runs. */
export async function noteLostStyles<T>(load: () => Promise<T>): Promise<T> {
  // The event does not bubble; the capture phase sees it.
  document.addEventListener('error', onError, true);
  earlyLoads += 1;
  try {
    return await load();
  } finally {
    earlyLoads -= 1;
    if (earlyLoads === 0) document.removeEventListener('error', onError, true);
  }
}

function askAgain(old: HTMLLinkElement): Promise<void> {
  lost.delete(old);
  // The copy stands in the same place: the order of the style files matters.
  const link = old.cloneNode() as HTMLLinkElement;
  return new Promise((resolve, reject) => {
    link.addEventListener('load', () => resolve());
    link.addEventListener('error', () => {
      lost.add(link);
      reject(new Error(`Unable to preload CSS for ${link.href}`));
    });
    old.replaceWith(link);
  });
}

/** The style files that an early load asked for and that are still on their way. */
function onTheirWay(): HTMLLinkElement[] {
  if (earlyLoads === 0) return [];
  const links = document.querySelectorAll<HTMLLinkElement>(BUILT_STYLES);
  return [...links].filter((link) => link.sheet === null && !lost.has(link));
}

function settled(link: HTMLLinkElement): Promise<void> {
  return new Promise((resolve) => {
    link.addEventListener('load', () => resolve());
    link.addEventListener('error', () => resolve());
  });
}

/** Runs `load` when the style files of early code are here. Without any, `load` runs at once. */
export function withLostStyles<T>(load: () => Promise<T>): Promise<T> {
  const running = onTheirWay();
  if (running.length === 0 && lost.size === 0) return load();
  return Promise.all(running.map(settled))
    .then(() => Promise.all([...lost].map(askAgain)))
    .catch((error: unknown) => {
      // As Vite does: a listener that reloads the page prevents the event.
      const event = new Event('vite:preloadError', { cancelable: true });
      window.dispatchEvent(event);
      if (!event.defaultPrevented) throw error;
    })
    .then(load);
}
