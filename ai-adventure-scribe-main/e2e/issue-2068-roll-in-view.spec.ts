import { expect, test } from '@playwright/test';

import config from '../playwright.config';
import { stubFight } from './issue-1973-fight-wire';

/**
 * #2068 item 4 (Hark, retest Z2, 1920x959): the expanded roll request was below the fold.
 * A pending roll request is in view, whole, with the roll column unscrolled, at every desktop
 * height: the scene note must not sit above it and push it down.
 */
const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

test.beforeEach(() => {
  test.setTimeout(180_000);
});

for (const { width, height } of [
  { width: 1920, height: 959 },
  { width: 1280, height: 720 },
  // 1024-1279 wide, taller than 780: the order rule has no width gate, so the roll comes first here too.
  { width: 1100, height: 900 },
]) {
  test(`a pending roll request is fully in view with no scrolling at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await stubFight(page);
    await page.goto(new URL('/e2e/issue-1973-fight-layout.html?roll=attack', layoutUrl).toString());
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    // The fixture's scene note is 78 px, which leaves the request in view by luck. A real scene note
    // runs to several lines: give it 400 px, as a long scene note with its lines of clues is.
    await page.addStyleTag({ content: '.ir-ts-scene-wrap { min-height: 400px !important; }' });
    const request = page.getByTestId('dice-roll-request');
    await expect(request).toBeVisible({ timeout: 120_000 });
    // The tray opens with a 320 ms animation; measure the settled request.
    await page.evaluate(() =>
      Promise.all(
        document
          .getAnimations()
          .filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime))
          .map((animation) => animation.finished.catch(() => undefined)),
      ),
    );
    const seen = await page.evaluate(() => {
      const card = document.querySelector('[data-testid="dice-roll-request"]') as HTMLElement;
      const column = document.querySelector('[data-testid="table-roll-column"]') as HTMLElement;
      const box = card.getBoundingClientRect();
      const head = document.querySelector('.ir-ts-tray-head') as HTMLElement;
      const slot = document.querySelector('[data-testid="table-roll-slot"]') as HTMLElement;
      return {
        headBottom: head.getBoundingClientRect().bottom,
        slotTop: slot.getBoundingClientRect().top,
        top: box.top,
        bottom: box.bottom,
        scrollTop: column.scrollTop,
        windowHeight: window.innerHeight,
      };
    });
    // margin-top: 0 on the tray head is intended while a roll waits: the head sits on the tray
    // (12 px overlap by design), not floated to the bottom of the column by `margin-top: auto`.
    expect(Math.abs(seen.slotTop - seen.headBottom), JSON.stringify(seen)).toBeLessThanOrEqual(14);
    expect(seen.scrollTop, JSON.stringify(seen)).toBe(0);
    expect(seen.top, JSON.stringify(seen)).toBeGreaterThanOrEqual(0);
    expect(seen.bottom, JSON.stringify(seen)).toBeLessThanOrEqual(seen.windowHeight);
  });
}
