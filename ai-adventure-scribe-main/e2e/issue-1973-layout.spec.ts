import { expect, test } from '@playwright/test';

import config from '../playwright.config';

import type { Page } from '@playwright/test';

const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

// Same mount budget as table-game-layout.spec.ts: the full game screen takes ~45 s to mount here.
test.beforeEach(() => {
  test.setTimeout(180_000);
});

const SIZES = [
  { width: 1920, height: 960 },
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
];

async function stubSession(page: Page): Promise<void> {
  await page.route('**/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/messages'))
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: '{"messages":[],"total":0}',
      });
    if (path.endsWith('/legal-actions'))
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          actorId: 'hero',
          actions: [
            { type: 'dodge', label: 'Dodge' },
            { type: 'end_turn', label: 'End turn' },
          ],
        }),
      });
    if (path.endsWith('/tactical-map'))
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"map":null}' });
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
  });
}

// #1973 item 1: every control in the Table controls menu is inside the window, and a click
// at its centre reaches it (Settings and Send feedback included), at each size.
for (const { width, height } of SIZES) {
  test(`the Table controls menu is whole and clickable at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await stubSession(page);
    await page.goto(new URL('/e2e/issue-1973-layout.html', layoutUrl).toString());
    await expect(page.getByTestId('story-box')).toBeVisible();
    await page.getByLabel('Table controls').click();
    const menu = page.locator('details[title="Table controls"] > div');
    await expect(menu).toBeVisible();
    const report = await menu.locator('button').evaluateAll((buttons) =>
      buttons.map((button) => {
        const box = button.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return {
          label: (button.textContent ?? '').trim(),
          inWindow: box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
          reachable: !!hit && (button === hit || button.contains(hit)),
        };
      }),
    );
    for (const item of report) {
      expect(item.inWindow, `${item.label || '(icon button)'} is inside the window`).toBe(true);
      expect(item.reachable, `${item.label || '(icon button)'} takes a click`).toBe(true);
    }
    const named = report.map((item) => item.label);
    expect(named).toEqual(expect.arrayContaining(['Chronicle', 'Send feedback', 'Open Tracker']));
    const sideways = await menu.evaluate((panel) => {
      const row = panel.querySelector('.ir-table-menu-row') as HTMLElement | null;
      return row ? row.scrollWidth > row.clientWidth + 1 : true;
    });
    expect(sideways).toBe(false);
    await page.screenshot({ path: test.info().outputPath('menu.png'), animations: 'disabled' });
  });
}
