import { expect, test } from '@playwright/test';

import config from '../playwright.config';

const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

test.beforeEach(() => {
  test.setTimeout(180_000);
});

// #1973 (fight entry over the Journal sheet): while the fight entry card is open, the table is
// dimmed and the card sits above the Journal sheet. On main the Journal sheet is the element a
// click lands on above the card, so the card reads as one panel among others.
test('the fight entry card dims the table and sits above the Journal sheet at 1920x959', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 959 });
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
  await page.goto(
    new URL('/e2e/issue-1973-layout.html?combat=true&entry=true', layoutUrl).toString(),
  );
  await expect(page.getByText('The ledge comes into view.')).toBeVisible();
  await page.waitForTimeout(4000);
  await page.getByRole('button', { name: 'Journal' }).first().click();
  const card = page.getByTestId('combat-entry-confirmation-overlay');
  await expect(card).toBeVisible();
  await page.waitForTimeout(800);

  const style = await page.evaluate(() => {
    const app = document.querySelector('.ir-ts-game-grid') as HTMLElement | null;
    const before = app ? getComputedStyle(app, '::before') : null;
    const overlay = document.querySelector('[data-testid="combat-entry-confirmation-overlay"]');
    const slot = overlay?.closest('[data-testid="table-roll-slot"]') as HTMLElement | null;
    return {
      backdropPosition: before?.position ?? 'none',
      backdropColor: before?.backgroundColor ?? 'none',
      slotZ: slot ? getComputedStyle(slot).zIndex : 'none',
      backdropZ: before?.zIndex ?? 'none',
    };
  });
  await page.screenshot({
    path: test.info().outputPath('entry-over-journal.png'),
    animations: 'disabled',
  });

  expect(style.backdropPosition, 'the table is dimmed behind the card').toBe('fixed');
  expect(style.backdropColor).not.toBe('rgba(0, 0, 0, 0)');
  expect(Number(style.slotZ), 'the card is lifted above the dim and the sheet').toBeGreaterThan(
    Number(style.backdropZ),
  );
});
