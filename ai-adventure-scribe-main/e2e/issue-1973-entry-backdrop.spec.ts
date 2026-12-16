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

async function stubReads(page: Page): Promise<void> {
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

/** The dim is the game grid's ::before; the lift is the roll slot's z-index. */
async function backdrop(page: Page) {
  return page.evaluate(() => {
    const grid = document.querySelector('.ir-ts-game-grid') as HTMLElement | null;
    const before = grid ? getComputedStyle(grid, '::before') : null;
    const slot = document.querySelector('[data-testid="table-roll-slot"]') as HTMLElement | null;
    return {
      content: before?.content ?? 'none',
      position: before?.position ?? 'none',
      color: before?.backgroundColor ?? 'none',
      z: before?.zIndex ?? 'none',
      slotZ: slot ? getComputedStyle(slot).zIndex : 'none',
    };
  });
}

// #1973 (fight entry over the Journal sheet): while the fight entry card is open, the table is
// dimmed and the card sits above the Journal sheet. On main the Journal sheet is the element a
// click lands on above the card, so the card reads as one panel among others.
test('the fight entry card dims the table and sits above the Journal sheet at 1920x959', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 959 });
  await stubReads(page);
  await page.goto(
    new URL('/e2e/issue-1973-layout.html?combat=true&entry=true', layoutUrl).toString(),
  );
  await expect(page.getByText('The ledge comes into view.')).toBeVisible({ timeout: 120_000 });
  const card = page.getByTestId('combat-entry-confirmation-overlay');
  await expect(card).toBeVisible();
  await page.getByRole('button', { name: 'Journal' }).first().click();
  await expect(page.getByRole('heading', { name: 'Journal' }).first()).toBeVisible();

  await expect.poll(async () => (await backdrop(page)).position).toBe('fixed');
  const style = await backdrop(page);
  expect(style.color).not.toBe('rgba(0, 0, 0, 0)');
  expect(Number(style.slotZ), 'the card is lifted above the dim and the sheet').toBeGreaterThan(
    Number(style.z),
  );
  // The card is what a click at its centre lands on, not the Journal sheet.
  const onTop = await card.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return !!top && el.contains(top);
  });
  expect(onTop, 'the entry card is on top at its centre').toBe(true);

  // The dim is visual only: the Table controls menu still takes a click.
  const controls = page.locator('details[title="Table controls"]');
  await controls.locator('summary').click();
  await expect(controls).toHaveJSProperty('open', true);

  await page.screenshot({
    path: test.info().outputPath('entry-over-journal.png'),
    animations: 'disabled',
  });
});

// A plain roll tray never dims the DM text: the player reads it to know what to roll.
test('a plain roll tray does not dim the DM text at 1920x959', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 959 });
  await stubReads(page);
  await page.goto(
    new URL('/e2e/issue-1973-layout.html?combat=true&roll=true', layoutUrl).toString(),
  );
  await expect(page.getByText('The ledge comes into view.')).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId('roll-tray').first()).toBeVisible();
  await expect(page.getByTestId('combat-entry-confirmation-overlay')).toHaveCount(0);

  const style = await backdrop(page);
  expect(style.content, JSON.stringify(style)).toBe('none');
  expect(style.position, JSON.stringify(style)).not.toBe('fixed');
  // A plain roll tray is not lifted: the slot keeps its own z-50, under the full-size board
  // (z-60) and level with the Journal sheet.
  expect(Number(style.slotZ), JSON.stringify(style)).toBeLessThanOrEqual(50);
});
