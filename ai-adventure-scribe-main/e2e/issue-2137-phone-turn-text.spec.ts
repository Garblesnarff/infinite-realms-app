import { expect, test } from '@playwright/test';

import config from '../playwright.config';
import { stubFight } from './issue-1973-fight-wire';

/**
 * #2137 (phone walk for the beta gate): the turn order is text that the player must read, and a
 * phone drew it at 12 px. The smallest such text is 14 px. The bar must not grow so much that the
 * chat box leaves the screen (issue-1973-fight-phone.spec.ts holds that).
 */
const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

for (const { width, height, size } of [
  { width: 390, height: 844, size: 14 },
  { width: 360, height: 740, size: 14 },
  // From 700 px up the bar keeps its 12 px.
  { width: 1280, height: 800, size: 12 },
]) {
  test(`the turn order is drawn at ${size} px and stays in its tokens at ${width}x${height}`, async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height });
    await stubFight(page);
    await page.goto(new URL('/e2e/issue-1973-fight-layout.html', layoutUrl).toString());
    await expect(page.getByTestId('combat-turn-pip').first()).toBeVisible({ timeout: 120_000 });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    const seen = await page.evaluate(() => {
      const px = (el: Element) => parseFloat(getComputedStyle(el).fontSize);
      return {
        sub: px(document.querySelector('[data-testid="combat-turn-sub"]')!),
        next: px(document.querySelector('[data-testid="combat-turn-next"]')!),
        tokens: [...document.querySelectorAll('[data-testid="combat-turn-pip"]')].map((token) => {
          const box = token.getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(token);
          const words = text.getBoundingClientRect();
          return {
            name: token.textContent,
            size: px(token.querySelector('span') ?? token),
            fits:
              words.left >= box.left &&
              words.right <= box.right &&
              words.top >= box.top &&
              words.bottom <= box.bottom,
          };
        }),
      };
    });
    const text = JSON.stringify(seen);
    expect(seen.sub, text).toBe(size);
    expect(seen.next, text).toBe(size);
    expect(seen.tokens, text).toHaveLength(3);
    for (const token of seen.tokens) {
      expect(token.size, text).toBe(size);
      expect(token.fits, text).toBe(true);
    }
  });
}
