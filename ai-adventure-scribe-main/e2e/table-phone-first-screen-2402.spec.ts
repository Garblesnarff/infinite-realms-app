import { expect, test } from '@playwright/test';

import config from '../playwright.config';
import { STORY_MAP_CAMPAIGN } from './issue-1973-fight-wire';
import { FIXTURE_STORY_MAP } from '../src/features/game-session/components/story-map/__tests__/fixture-graph';
import { payloadFromGraph } from '../src/features/game-session/components/story-map/__tests__/story-map-response';

/**
 * #2402: the first screen of a new game on a phone is the story. 390x664 and 360x640 are what a
 * phone's browser leaves of the screen beside its own bars.
 */
const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

for (const { width, height } of [
  { width: 390, height: 664 },
  { width: 360, height: 640 },
  { width: 390, height: 844 },
]) {
  for (const adventure of ['The Somnolent Oracle: Twelve Bells', "The Gardener's Heir"]) {
    test(`four lines of the opening are in view at ${width}x${height} in ${adventure}`, async ({
      browser,
    }) => {
      test.setTimeout(180_000);
      const context = await browser.newContext({
        viewport: { width, height },
        hasTouch: true,
        isMobile: true,
      });
      const page = await context.newPage();
      await page.route('**/v1/**', (route) =>
        route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }),
      );
      await page.route('**/v1/story-map/**', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(payloadFromGraph(FIXTURE_STORY_MAP, STORY_MAP_CAMPAIGN)),
        }),
      );
      const query = new URLSearchParams({
        mode: 'explore',
        map: 'region',
        story: 'first',
        adventure,
      });
      await page.goto(
        new URL(`/e2e/issue-1973-fight-layout.html?${query.toString()}`, layoutUrl).toString(),
      );
      const map = page.getByRole('button', { name: 'Open region map' }).last();
      await expect(map).toBeVisible({ timeout: 120_000 });
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      const seen = await page.evaluate(() => {
        const log = document.querySelector('[role=log]')!;
        const box = log.getBoundingClientRect();
        const text = [...log.querySelectorAll('p')].find((p) =>
          p.textContent!.includes('he stair ends at a ledge'),
        )!;
        const range = document.createRange();
        range.selectNodeContents(text);
        const lines = new Set<number>();
        for (const r of range.getClientRects())
          // The big first letter is as high as three lines.
          if (r.height < 40 && r.top >= box.top && r.bottom <= box.bottom)
            lines.add(Math.round(r.top));
        const row = document.querySelector('[data-testid=table-phone-tiles]')!;
        const offer = row.querySelector('[data-testid=region-map-offer]')!;
        return {
          lines: lines.size,
          story: box.height,
          row: row.getBoundingClientRect().height,
          rowFits: row.scrollWidth <= row.clientWidth,
          offerRight: offer.getBoundingClientRect().right,
          words: row.textContent,
          page: document.documentElement.scrollWidth,
        };
      });
      const all = JSON.stringify(seen);
      expect(seen.lines, all).toBeGreaterThanOrEqual(4);
      // The map and the place on one line, and nothing wider than the window.
      expect(seen.row, all).toBeLessThanOrEqual(56);
      expect(seen.rowFits, all).toBe(true);
      expect(seen.offerRight, all).toBeLessThanOrEqual(width);
      expect(seen.page, all).toBeLessThanOrEqual(width);
      // The header has the adventure's name already.
      expect(seen.words, all).not.toContain('Scene');
      expect((await map.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await context.close();
    });
  }
}
