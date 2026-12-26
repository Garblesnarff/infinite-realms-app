/**
 * Vite asks for a style file once in the life of a page. When code that comes early (#2357) fails
 * on one, the page that needs it would open without it: Vite sees that it asked, and goes on.
 * So the failed ones are kept here, and the next load asks for them again first.
 */

const lost = new Set<HTMLLinkElement>();

function onError(event: Event): void {
  const link = event.target;
  if (link instanceof HTMLLinkElement && link.rel === 'stylesheet') lost.add(link);
}

/** Notes the style files that fail while `load` runs. */
export async function noteLostStyles<T>(load: () => Promise<T>): Promise<T> {
  // The event does not bubble; the capture phase sees it.
  document.addEventListener('error', onError, true);
  try {
    return await load();
  } finally {
    document.removeEventListener('error', onError, true);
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

/** Runs `load` when the lost style files are here. Without any, `load` runs at once. */
export function withLostStyles<T>(load: () => Promise<T>): Promise<T> {
  if (lost.size === 0) return load();
  return Promise.all([...lost].map(askAgain))
    .catch((error: unknown) => {
      // As Vite does: a listener that reloads the page prevents the event.
      const event = new Event('vite:preloadError', { cancelable: true });
      window.dispatchEvent(event);
      if (!event.defaultPrevented) throw error;
    })
    .then(load);
}
