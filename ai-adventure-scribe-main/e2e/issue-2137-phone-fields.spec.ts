import { expect, test } from '@playwright/test';

import config from '../playwright.config';

/**
 * #2137 (phone walk for the beta gate): at 360 px "Upgrade to Legend" was wider than its card,
 * and the Healing field and its button ran out of the hit point card.
 */
const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

for (const { width, height } of [
  { width: 390, height: 844 },
  { width: 360, height: 740 },
  { width: 1280, height: 800 },
]) {
  test(`the upgrade button and the hit point controls are whole at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.route('**/v1/**', (route) =>
      route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }),
    );
    await page.goto(new URL('/e2e/issue-2137-phone-fields.html', layoutUrl).toString());
    const upgrade = page.getByRole('button', { name: /^Upgrade to Legend/ });
    await expect(upgrade).toBeVisible();
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    const controls = [
      upgrade,
      page.getByPlaceholder('Damage', { exact: true }),
      page.getByRole('button', { name: 'Apply Damage' }),
      page.getByPlaceholder('Healing', { exact: true }),
      page.getByRole('button', { name: 'Apply Healing' }),
    ];
    for (const control of controls) {
      const seen = await control.evaluate((el) => {
        const box = el.getBoundingClientRect();
        // The nearest padded box around the row: the card's own content area.
        let card = el.parentElement!;
        while (parseFloat(getComputedStyle(card).paddingLeft) < 16) card = card.parentElement!;
        const area = card.getBoundingClientRect();
        const style = getComputedStyle(card);
        const text = document.createRange();
        text.selectNodeContents(el);
        const words = text.getBoundingClientRect();
        return {
          name: el.textContent || el.getAttribute('placeholder'),
          left: box.left,
          right: box.right,
          height: box.height,
          areaLeft: area.left + parseFloat(style.paddingLeft),
          areaRight: area.right - parseFloat(style.paddingRight),
          textFits:
            el.tagName === 'INPUT' ||
            (words.left >= box.left && words.right <= box.right && words.bottom <= box.bottom),
        };
      });
      const text = JSON.stringify(seen);
      expect(seen.left, text).toBeGreaterThanOrEqual(seen.areaLeft - 1);
      expect(seen.right, text).toBeLessThanOrEqual(seen.areaRight + 1);
      expect(seen.textFits, text).toBe(true);
    }
    const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(pageWidth).toBeLessThanOrEqual(width);
  });
}
