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

// #1973 item 3: the typed text starts clear of the composer's left border. Before the fix the
// textarea had no left padding, so the first letter sat on the border and was clipped.
for (const { width, height } of [
  { width: 1920, height: 960 },
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
]) {
  test(`the composer keeps typed text clear of its left edge at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await stubSession(page);
    await page.goto(new URL('/e2e/issue-1973-layout.html', layoutUrl).toString());
    await expect(page.getByTestId('story-box')).toBeVisible();
    const composer = page.locator('.chat-composer textarea').first();
    await composer.fill('I attack the goblin with my quarterstaff');
    const padding = await composer.evaluate((element) =>
      parseFloat(getComputedStyle(element).paddingLeft),
    );
    expect(padding, 'left padding of the composer textarea').toBeGreaterThanOrEqual(8);
    await page.screenshot({ path: test.info().outputPath('composer.png'), animations: 'disabled' });
  });
}
