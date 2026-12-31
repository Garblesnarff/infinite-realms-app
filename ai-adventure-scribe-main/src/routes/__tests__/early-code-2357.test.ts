import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CHUNK_RELOAD_BUILD_KEY,
  CHUNK_RELOAD_FLAG,
  installChunkReloadListener,
  loadChunkQuietly,
  setChunkReloadForTests,
  uninstallChunkReloadListenerForTests,
} from '../chunk-reload';
import { fetchWhenIdle } from '../early-code';
import { trackPageChunk } from '../route-chunk-progress';

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('code that comes early never reloads the page (#2357)', () => {
  const reload = vi.fn();
  const missing = (): Promise<never> => {
    // Vite: the event first, then the rejection when nobody prevents it.
    const event = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(event);
    return Promise.reject(new Error('Failed to fetch dynamically imported module: /assets/x.js'));
  };

  beforeEach(() => {
    sessionStorage.removeItem(CHUNK_RELOAD_FLAG);
    sessionStorage.removeItem(CHUNK_RELOAD_BUILD_KEY);
    reload.mockClear();
    setChunkReloadForTests(reload);
    installChunkReloadListener();
  });
  afterEach(() => {
    uninstallChunkReloadListenerForTests();
    setChunkReloadForTests(undefined);
  });

  it('after a deploy, a missing early chunk leaves the page alone', async () => {
    await expect(loadChunkQuietly(missing)).rejects.toThrow('Failed to fetch');
    expect(reload).not.toHaveBeenCalled();
  });

  it('the same chunk reloads the page once when the player asks for it', async () => {
    await loadChunkQuietly(missing).catch(() => undefined);
    await trackPageChunk(missing).catch(() => undefined);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a page that he asked for reloads while an early chunk is still on its way', async () => {
    let arrive: () => void = () => undefined;
    const early = loadChunkQuietly(() => new Promise<void>((resolve) => (arrive = resolve)));
    await trackPageChunk(missing).catch(() => undefined);
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
    arrive();
    await early;
  });

  describe('a style file of early code', () => {
    const styles = (): HTMLLinkElement[] => [
      ...document.head.querySelectorAll<HTMLLinkElement>('link[href="/assets/game.css"]'),
    ];
    /** What Vite does: it asks for each style file once in the life of the page. */
    const askOnce = (): Promise<string> => {
      if (styles().length > 0) return Promise.resolve('game');
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = '/assets/game.css';
      document.head.appendChild(link);
      return new Promise((resolve, reject) => {
        link.addEventListener('load', () => resolve('game'));
        link.addEventListener('error', () => reject(new Error('Unable to preload CSS')));
      });
    };
    const failEarly = async (): Promise<void> => {
      const early = loadChunkQuietly(askOnce);
      styles()[0].dispatchEvent(new Event('error'));
      await early.catch(() => undefined);
    };
    afterEach(() => styles().forEach((link) => link.remove()));

    it('that failed comes before the page that needs it opens', async () => {
      await failEarly();
      const [failed] = styles();
      const load = vi.fn(askOnce);
      const page = trackPageChunk(load);
      await flush();
      expect(load).not.toHaveBeenCalled();
      expect(styles()).toHaveLength(1);
      expect(styles()[0]).not.toBe(failed);

      styles()[0].dispatchEvent(new Event('load'));
      await expect(page).resolves.toBe('game');
      expect(reload).not.toHaveBeenCalled();

      // It is here now: the next page does not ask for it.
      const [here] = styles();
      await trackPageChunk(askOnce);
      expect(styles()[0]).toBe(here);
    });

    it('is waited for while it is still on its way', async () => {
      const early = loadChunkQuietly(askOnce);
      const load = vi.fn(askOnce);
      const page = trackPageChunk(load);
      await flush();
      expect(load).not.toHaveBeenCalled();

      // It fails after he pressed Play: the page asks again and opens with it.
      const [first] = styles();
      first.dispatchEvent(new Event('error'));
      await early.catch(() => undefined);
      await flush();
      expect(load).not.toHaveBeenCalled();
      expect(styles()[0]).not.toBe(first);
      styles()[0].dispatchEvent(new Event('load'));
      await expect(page).resolves.toBe('game');
      expect(reload).not.toHaveBeenCalled();
    });

    it('of another host is neither waited for nor asked for again', async () => {
      const font = document.createElement('link');
      font.rel = 'stylesheet';
      font.href = 'https://fonts.example.test/css2';
      document.head.appendChild(font);
      let arrive: () => void = () => undefined;
      const early = loadChunkQuietly(() => new Promise<void>((resolve) => (arrive = resolve)));
      font.dispatchEvent(new Event('error'));

      await expect(trackPageChunk(() => Promise.resolve('page'))).resolves.toBe('page');
      expect(font.isConnected).toBe(true);
      arrive();
      await early;
      font.remove();
    });

    it('reloads the page once when it fails again for a page', async () => {
      await failEarly();
      void trackPageChunk(askOnce).catch(() => undefined);
      await flush();
      styles()[0].dispatchEvent(new Event('error'));
      await flush();
      expect(reload).toHaveBeenCalledTimes(1);

      // Leave nothing for the next test.
      const page = trackPageChunk(askOnce);
      await flush();
      styles()[0].dispatchEvent(new Event('load'));
      await page;
    });
  });
});

describe('fetchWhenIdle (#2357)', () => {
  const images = (complete: boolean, loading = 'eager'): void => {
    vi.spyOn(document, 'images', 'get').mockReturnValue([
      { complete, loading },
    ] as unknown as HTMLCollectionOf<HTMLImageElement>);
  };
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('waits for the pictures of the page, but not for ever', () => {
    images(false);
    const load = vi.fn(() => Promise.resolve());
    fetchWhenIdle(load);
    vi.advanceTimersByTime(9_000);
    expect(load).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2_000);
    expect(load).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('does not wait for a picture that loads only when the player scrolls to it', () => {
    images(false, 'lazy');
    const load = vi.fn(() => Promise.resolve());
    fetchWhenIdle(load);
    vi.advanceTimersByTime(500);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('does nothing with "save data", and nothing after it is cancelled', () => {
    images(true);
    const load = vi.fn(() => Promise.resolve());
    fetchWhenIdle(load)();
    vi.stubGlobal('navigator', { connection: { saveData: true } });
    fetchWhenIdle(load);
    vi.advanceTimersByTime(60_000);
    expect(load).not.toHaveBeenCalled();
  });

  it('waits for the idle browser where the browser can say so', () => {
    images(true);
    let idle: () => void = () => undefined;
    vi.stubGlobal('requestIdleCallback', (run: () => void) => {
      idle = run;
      return 7;
    });
    const load = vi.fn(() => Promise.resolve());
    fetchWhenIdle(load);
    vi.advanceTimersByTime(500);
    expect(load).not.toHaveBeenCalled();
    idle();
    expect(load).toHaveBeenCalledTimes(1);
  });
});
