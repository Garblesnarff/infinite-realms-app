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

// #1973 item 2: a long DM line and the combat summary card use the parchment width
// (at least 75% of the story box) instead of about 29% of the window.
for (const { width, height } of [
  { width: 1920, height: 960 },
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
]) {
  test(`the story text uses the parchment width at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await stubSession(page);
    await page.goto(new URL('/e2e/issue-1973-layout.html', layoutUrl).toString());
    await expect(page.getByText('The ledge comes into view.')).toBeVisible();
    const bubble = page.locator('.dm-bubble').first();
    await bubble.evaluate((element, text) => {
      const line = element.querySelector('div, p') ?? element;
      line.textContent = text.repeat(3);
    }, LONG_LINE);
    const story = (await page.getByTestId('story-box').boundingBox())!;
    const bubbleBox = (await bubble.boundingBox())!;
    const card = (await page.locator('.ir-combat-summary').first().boundingBox())!;
    // #1973: the DM bubble is at least the smaller of 60% of the story box and 95% of the 85ch reading cap (5% tolerance for sub-pixel layout).
    const ch = await bubble.evaluate((element) => {
      const style = getComputedStyle(element);
      const context = document.createElement('canvas').getContext('2d')!;
      context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      return context.measureText('0').width;
    });
    expect(bubbleBox.width).toBeGreaterThanOrEqual(Math.min(story.width * 0.6, 85 * ch * 0.95));
    expect(card.width).toBeGreaterThanOrEqual(story.width * 0.75);
    await page.screenshot({ path: test.info().outputPath('story.png'), animations: 'disabled' });
  });
}
