import { expect, test } from '@playwright/test';

import config from '../playwright.config';

/**
 * #1973 (phone walk for the beta gate): the character sheet's tab names did not wrap, so on a
 * phone they lay on top of each other ("Abilities & Skills" over "Advancement").
 */
const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

for (const { width, height } of [
  { width: 390, height: 844 },
  { width: 360, height: 740 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
]) {
  test(`every character sheet tab name is inside its own tab at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.route('**/v1/**', (route) =>
      route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }),
    );
    await page.goto(new URL('/e2e/character-sheet-tabs.html', layoutUrl).toString());
    const list = page.getByRole('tablist', { name: 'Character sheet sections' });
    await expect(list).toBeVisible();
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    const tabs = await list.getByRole('tab').evaluateAll((elements) =>
      elements.map((tab) => {
        // The words themselves, not their box: text that does not wrap runs out of its box.
        const words = document.createRange();
        words.selectNodeContents(tab.querySelector('span')!);
        const t = words.getBoundingClientRect();
        const b = tab.getBoundingClientRect();
        return {
          name: tab.textContent ?? '',
          text: { left: t.left, right: t.right, top: t.top, bottom: t.bottom },
          tab: { left: b.left, right: b.right, top: b.top, bottom: b.bottom },
          height: b.height,
          fontSize: parseFloat(getComputedStyle(tab.querySelector('span')!).fontSize),
          padding: [getComputedStyle(tab).paddingLeft, getComputedStyle(tab).paddingRight],
        };
      }),
    );
    expect(tabs.map((tab) => tab.name)).toEqual([
      'Main',
      'Abilities & Skills',
      'Advancement',
      'Spells',
      'Equipment',
      'Features & Traits',
      'Notes & Backstory',
      'Gallery',
    ]);
    for (const { text, tab, height: tabHeight, fontSize, padding, name } of tabs) {
      const seen = JSON.stringify({ name, text, tab, fontSize });
      expect(text.left, seen).toBeGreaterThanOrEqual(tab.left);
      expect(text.right, seen).toBeLessThanOrEqual(tab.right);
      expect(text.top, seen).toBeGreaterThanOrEqual(tab.top);
      expect(text.bottom, seen).toBeLessThanOrEqual(tab.bottom);
      expect(tab.left, seen).toBeGreaterThanOrEqual(0);
      expect(tab.right, seen).toBeLessThanOrEqual(width);
      expect(tabHeight, seen).toBeGreaterThanOrEqual(44);
      // #2137: a tab name is text that the player must read, so a phone draws it at 14 px or more.
      if (width <= 699) expect(fontSize, seen).toBeGreaterThanOrEqual(14);
      else expect(fontSize, seen).toBe(12);
      // The phone rules stop before desktop: 12 px of padding and one line, as before #1973.
      if (width >= 1024) {
        expect(padding, seen).toEqual(['12px', '12px']);
        expect(text.bottom - text.top, seen).toBeLessThan(20);
      }
    }
    await list.screenshot({ path: test.info().outputPath(`sheet-tabs-${width}.png`) });
  });
}
