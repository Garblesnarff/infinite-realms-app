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
    void loadChunkQuietly(() => new Promise(() => undefined));
    await trackPageChunk(missing).catch(() => undefined);
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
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
