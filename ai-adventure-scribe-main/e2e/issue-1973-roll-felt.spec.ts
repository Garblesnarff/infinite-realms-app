import { expect, test } from '@playwright/test';

import config from '../playwright.config';
import { stubFight } from './issue-1973-fight-wire';

/**
 * #1973 (Hark, retest W, 1920x959, Table look, in a fight): "An empty red 'ROLL AT THE TABLE'
 * block shows with nothing in it."
 *
 * The block is the roll slot host (`[data-testid='table-roll-slot']`), painted as the tray's red
 * felt. With no roll pending its only content is the closed lid, which is meant to show; but the
 * felt kept a 150 px minimum height around a 46 px lid, so most of it was bare red felt with
 * nothing in it. The lid stays; no part of the felt may stand empty.
 */
const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

test.beforeEach(() => {
  // The fixture mounts the whole game screen; see table-game-layout.spec.ts for the timeout.
  test.setTimeout(180_000);
});

for (const { width, height } of [
  { width: 1920, height: 959 },
  { width: 1280, height: 720 },
  // #1973 item 4b: the narrowest width with the roll column beside the story (lg).
  { width: 1024, height: 768 },
]) {
  test(`the roll tray holds no empty felt between rolls in a fight at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await stubFight(page);
    await page.goto(new URL('/e2e/issue-1973-fight-layout.html', layoutUrl).toString());
    // Measure in the app's own web fonts (the fixture page links them as index.html does).
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    const lid = page.getByText('It opens when the DM asks for a roll.');
    await expect(lid).toBeVisible({ timeout: 120_000 });
    await expect(page.getByTestId('dice-roll-request')).toHaveCount(0);

    const felt = await page.evaluate(() => {
      const host = document.querySelector('[data-testid="table-roll-slot"]') as HTMLElement;
      const style = getComputedStyle(host);
      const lidEl = host.querySelector('.ir-roll-tray-lid') as HTMLElement;
      const content = [...host.children].filter((child) => {
        const r = child.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const inner =
        host.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      const filled = content.reduce((sum, child) => sum + child.getBoundingClientRect().height, 0);
      const lidBox = lidEl.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(lidEl);
      const textBox = text.getBoundingClientRect();
      return {
        host: { height: host.getBoundingClientRect().height, inner, padding: style.padding },
        filled,
        lid: { top: lidBox.top, bottom: lidBox.bottom, left: lidBox.left, right: lidBox.right },
        text: {
          top: textBox.top,
          bottom: textBox.bottom,
          left: textBox.left,
          right: textBox.right,
        },
      };
    });
    // The felt is there (the closed tray is on purpose) and the lid fills it: no bare felt.
    expect(felt.host.height, JSON.stringify(felt)).toBeGreaterThan(0);
    // Neither bare felt under the lid, nor a lid squeezed past the felt.
    expect(Math.abs(felt.host.inner - felt.filled), JSON.stringify(felt)).toBeLessThanOrEqual(2);
    // The lid's words are inside the lid.
    expect(felt.text.top, JSON.stringify(felt)).toBeGreaterThanOrEqual(felt.lid.top);
    expect(felt.text.bottom, JSON.stringify(felt)).toBeLessThanOrEqual(felt.lid.bottom);
    expect(felt.text.left, JSON.stringify(felt)).toBeGreaterThanOrEqual(felt.lid.left);
    expect(felt.text.right, JSON.stringify(felt)).toBeLessThanOrEqual(felt.lid.right);

    await page.screenshot({ path: test.info().outputPath(`roll-felt-${width}x${height}.png`) });
  });
}
