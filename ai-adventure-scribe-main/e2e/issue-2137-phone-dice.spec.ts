import { expect, test } from '@playwright/test';

import config from '../playwright.config';
import { stubFight } from './issue-1973-fight-wire';

/**
 * #2137 (phone walk for the beta gate): after a tap on Roll the dice tray was taller than its
 * box, so the total and the buttons were below the edge, and the Roll button's text was cut.
 */
const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

for (const { width, height } of [
  { width: 390, height: 844 },
  { width: 360, height: 740 },
]) {
  for (const roll of ['attack', 'damage']) {
    test(`the open dice tray shows the total and its buttons with no scroll: ${roll} at ${width}x${height}`, async ({
      page,
    }) => {
      test.setTimeout(180_000);
      await page.setViewportSize({ width, height });
      await stubFight(page);
      await page.goto(
        new URL(`/e2e/issue-1973-fight-layout.html?roll=${roll}`, layoutUrl).toString(),
      );
      const request = page.getByTestId('dice-roll-request');
      await expect(request).toBeVisible({ timeout: 120_000 });
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      const buttons = () =>
        request.evaluate((card) =>
          [...card.querySelectorAll('button')]
            .filter((button) => /^\s*(roll|enter my own|cancel)/i.test(button.innerText))
            .map((button) => {
              const box = button.getBoundingClientRect();
              const text = document.createRange();
              text.selectNodeContents(button);
              const words = text.getBoundingClientRect();
              const style = getComputedStyle(button);
              return {
                name: button.innerText,
                left: box.left,
                right: box.right,
                top: box.top,
                bottom: box.bottom,
                onTop: button.contains(
                  document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2),
                ),
                textFits:
                  words.left >= box.left + parseFloat(style.borderLeftWidth) &&
                  words.right <= box.right - parseFloat(style.borderRightWidth),
              };
            }),
        );
      const before = await buttons();
      expect(before, JSON.stringify(before)).toHaveLength(3);
      for (const button of before) {
        expect(button.textFits, JSON.stringify(before)).toBe(true);
        expect(button.onTop, JSON.stringify(before)).toBe(true);
      }

      await request.getByRole('button', { name: /^Roll \d*d\d+/ }).click();
      const total = request.getByText(/^Total \d+$/);
      await expect(total).toBeVisible({ timeout: 30_000 });
      // The total pops in with a short animation; the layout around it is final at once.
      const host = page.getByTestId('table-roll-slot');
      const tray = await host.evaluate((el) => ({
        scroll: el.scrollHeight - el.clientHeight,
        top: el.getBoundingClientRect().top,
        height: el.getBoundingClientRect().height,
      }));
      const after = await buttons();
      const totalBox = (await total.boundingBox())!;
      const seen = JSON.stringify({ tray, after, totalBox });
      expect(tray.scroll, seen).toBeLessThanOrEqual(0);
      expect(totalBox.y, seen).toBeGreaterThanOrEqual(tray.top);
      expect(totalBox.y + totalBox.height, seen).toBeLessThanOrEqual(height);
      expect(after, seen).toHaveLength(3);
      for (const button of after) {
        expect(button.textFits, seen).toBe(true);
        expect(button.left, seen).toBeGreaterThanOrEqual(0);
        expect(button.right, seen).toBeLessThanOrEqual(width);
        expect(button.bottom, seen).toBeLessThanOrEqual(height);
      }
    });
  }
}
