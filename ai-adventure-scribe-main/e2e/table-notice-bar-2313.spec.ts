import { expect, test } from '@playwright/test';

import config from '../playwright.config';

const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

// #2313: a bar above the game pushed the message box off the screen. `ProtectedRoute` puts the
// height of its bar in `--notice-height`; the game must take that room from the story.
for (const { width, height, bar } of [
  { width: 1440, height: 900, bar: 61 },
  { width: 1280, height: 720, bar: 61 },
  { width: 390, height: 844, bar: 89 },
]) {
  test(`the message box stays on the screen under the bar at ${width}x${height}`, async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height });
    await page.route('**/v1/**', (route) =>
      route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }),
    );
    await page.goto(new URL('/e2e/issue-1973-layout.html', layoutUrl).toString());
    const story = page.getByTestId('story-box');
    const composer = page.locator('.chat-composer').first();
    await expect(story).toBeVisible();
    const storyBefore = (await story.boundingBox())!;
    const composerBefore = (await composer.boundingBox())!;

    await page.evaluate((px) => {
      const element = document.createElement('div');
      element.style.height = `${px}px`;
      document.body.prepend(element);
      document.documentElement.style.setProperty('--notice-height', `${px}px`);
    }, bar);

    // The story gives the room; the message box keeps its place and its size.
    await expect
      .poll(async () => Math.round((await story.boundingBox())!.height))
      .toBe(Math.round(storyBefore.height - bar));
    const composerAfter = (await composer.boundingBox())!;
    expect(Math.abs(composerAfter.y - composerBefore.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(composerAfter.height - composerBefore.height)).toBeLessThanOrEqual(1);
    expect(composerAfter.y + composerAfter.height).toBeLessThanOrEqual(height);
    const scroll = await page.evaluate(() => document.documentElement.scrollHeight);
    expect(scroll).toBeLessThanOrEqual(height);
  });
}
