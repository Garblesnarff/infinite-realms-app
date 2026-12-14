import { expect, test } from '@playwright/test';

import config from '../playwright.config';

import type { Page } from '@playwright/test';

const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

test.beforeEach(() => {
  test.setTimeout(180_000);
});

async function stubSession(page: Page): Promise<void> {
  await page.route('**/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/messages'))
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: '{"messages":[],"total":0}',
      });
    if (path.endsWith('/tactical-map'))
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"map":null}' });
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
  });
}

const LONG_LINE =
  'The rope groans under the weight, and the wet stone shifts as you lean toward the ledge, weighing each handhold before you commit your full strength to the climb. ';

// #1973 (reading cap): in the table look the DM text is capped at about 85 characters a line
// inside the full-width story box. The cap is measured in the bubble's own `ch` unit, so the
// test does not depend on the font. On main the bubble is 66ch (too narrow); on the #1992
// full-width change alone it is 100% of the box (too wide). Only 85ch passes.
for (const { width, height } of [
  { width: 1920, height: 960 },
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
]) {
  test(`the DM text reads at about 85 characters a line at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await stubSession(page);
    await page.goto(new URL('/e2e/issue-1973-layout.html', layoutUrl).toString());
    await expect(page.getByText('The ledge comes into view.')).toBeVisible();
    // Cold Vite starts can reload the page once; wait for it to settle before measuring.
    await page.waitForTimeout(4000);
    const bubble = page.locator('.dm-bubble').first();
    await bubble.evaluate((element, text) => {
      const line = element.querySelector('div, p') ?? element;
      line.textContent = text.repeat(3);
    }, LONG_LINE);
    const { ch, lineWidth, available } = await bubble.evaluate((element) => {
      const style = getComputedStyle(element);
      const context = document.createElement('canvas').getContext('2d')!;
      context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const line = element.querySelector('div, p') ?? element;
      const row = element.parentElement ?? element;
      return {
        ch: context.measureText('0').width,
        lineWidth: line.getBoundingClientRect().width,
        available: row.getBoundingClientRect().width,
      };
    });
    // The line is the smaller of 85ch and the room the story box leaves (narrow windows have less room).
    const expected = Math.min(85 * ch, available);
    expect(lineWidth, 'DM line is at least 95% of min(85ch, room)').toBeGreaterThanOrEqual(
      expected * 0.95,
    );
    expect(lineWidth, 'DM line is at most 102% of min(85ch, room)').toBeLessThanOrEqual(
      expected * 1.02,
    );
    await page.screenshot({
      path: test.info().outputPath('reading-cap.png'),
      animations: 'disabled',
    });
  });
}
