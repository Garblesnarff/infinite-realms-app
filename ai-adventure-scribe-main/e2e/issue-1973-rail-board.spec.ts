import { expect, test } from '@playwright/test';

import config from '../playwright.config';
import { stubFight } from './issue-1973-fight-wire';

/**
 * #1973 item 4c: in a fight at 1920x959 the map tile in the left rail had about 84 px of height
 * for the board (after #2044 gave the character card its full height), so a 12x8 board drew
 * squares of about 9 px: no readable grid, no readable tokens. Where the rail cannot draw squares
 * of at least 18 px, it shows a clear "Open the board" button in place of the tiny map. Where it
 * can, it keeps the board.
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

test('a rail too short for a readable board offers "Open the board" at 1920x959', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 959 });
  await stubFight(page);
  await page.goto(new URL('/e2e/issue-1973-fight-layout.html', layoutUrl).toString());
  const tile = page.getByTestId('table-map-tile');
  const open = tile.getByRole('button', { name: 'Open the board' });
  await expect(open).toBeVisible({ timeout: 120_000 });
  // No tiny map beside it.
  await expect(tile.locator('canvas')).toHaveCount(0);
  // A clear control: a full-size target, its words whole on its face.
  const box = (await open.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(
    await open.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
    ),
  ).toBe(true);

  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Tactical map' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('canvas')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close full map' }).click();
  await expect(open).toBeVisible();
  // Focus goes back to the control that opened the board, also after Escape.
  await expect(open).toBeFocused();
  await open.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();

  await page.screenshot({
    path: test.info().outputPath('rail-board-1920x959.jpg'),
    type: 'jpeg',
    quality: 55,
  });
});

test('a rail tall enough keeps the board, with readable squares, at 1920x1600', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1600 });
  await stubFight(page);
  await page.goto(new URL('/e2e/issue-1973-fight-layout.html', layoutUrl).toString());
  const tile = page.getByTestId('table-map-tile');
  const canvas = tile.locator('canvas');
  await expect(canvas).toBeVisible({ timeout: 120_000 });
  await expect(tile.getByRole('button', { name: 'Open the board' })).toHaveCount(0);
  await expect(tile.getByRole('button', { name: 'Open full map →' })).toBeVisible();
  // The fight fixture's board is 12x8: the squares the canvas can draw are at least 18 px.
  const square = await canvas.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return Math.min(r.width / 12, r.height / 8);
  });
  expect(square).toBeGreaterThanOrEqual(18);

  // After the board's own Collapse and Expand, the new canvas is measured again: the rail still
  // draws a board with readable squares, or offers "Open the board".
  await tile.getByRole('button', { name: 'Collapse tactical map' }).click();
  await expect(canvas).toHaveCount(0);
  await tile.getByRole('button', { name: 'Expand tactical map' }).click();
  await expect(canvas).toBeVisible();
  const after = await canvas.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return Math.min(r.width / 12, r.height / 8);
  });
  expect(after).toBeGreaterThanOrEqual(18);
  // Focus goes back to the rail's open control after Close.
  const openFull = tile.getByRole('button', { name: 'Open full map →' });
  await openFull.click();
  await page
    .getByRole('dialog', { name: 'Tactical map' })
    .getByRole('button', { name: 'Close full map' })
    .click();
  await expect(openFull).toBeFocused();
});

test('a rail too short at 1280x720 offers "Open the board" and the full board reads', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await stubFight(page);
  await page.goto(new URL('/e2e/issue-1973-fight-layout.html', layoutUrl).toString());
  const tile = page.getByTestId('table-map-tile');
  const open = tile.getByRole('button', { name: 'Open the board' });
  await expect(open).toBeVisible({ timeout: 120_000 });
  // No tiny map beside it, and a full-size target with its words whole.
  await expect(tile.locator('canvas')).toHaveCount(0);
  const box = (await open.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(
    await open.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
    ),
  ).toBe(true);

  // At this height the rail column scrolls, so the button can sit below the fold. A player gets
  // to it by scrolling or by keyboard, and it ends up fully inside the window.
  await open.focus();
  await expect(open).toBeFocused();
  const placed = (await open.boundingBox())!;
  expect(placed.y).toBeGreaterThanOrEqual(0);
  expect(placed.y + placed.height).toBeLessThanOrEqual(720);

  // The full board has the whole window and reads: squares of at least 18 px.
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Tactical map' });
  await expect(dialog).toBeVisible();
  const canvas = dialog.locator('canvas');
  await expect(canvas).toBeVisible();
  const square = await canvas.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return Math.min(r.width / 12, r.height / 8);
  });
  expect(square).toBeGreaterThanOrEqual(18);
  const dialogBox = (await dialog.boundingBox())!;
  expect(dialogBox.y).toBeGreaterThanOrEqual(0);
  expect(dialogBox.y + dialogBox.height).toBeLessThanOrEqual(720);
  await dialog.getByRole('button', { name: 'Close full map' }).click();
  await expect(open).toBeFocused();
});

test('a rail that grows without a window resize measures again at 1920x959', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 959 });
  await stubFight(page);
  await page.goto(new URL('/e2e/issue-1973-fight-layout.html', layoutUrl).toString());
  const tile = page.getByTestId('table-map-tile');
  const open = tile.getByRole('button', { name: 'Open the board' });
  await expect(open).toBeVisible({ timeout: 120_000 });
  await expect(tile.locator('canvas')).toHaveCount(0);

  // The window stays 1920x959. The left rail gets 420 px of width and its tile 420 px of height,
  // as when a panel beside it closes: it grows for a reason other than a window resize. The
  // button must not stay: the rail now has room for a readable board.
  await page.addStyleTag({
    content: `
      .ir-ts-game-grid { grid-template-columns: 420px minmax(0, 1fr) 342px !important; }
      [data-testid='table-map-tile'] { min-height: 420px !important; }
    `,
  });
  const canvas = tile.locator('canvas');
  await expect(canvas).toBeVisible();
  await expect(open).toHaveCount(0);
  // The canvas fits itself to its box after it mounts, so read the squares once it has settled.
  await expect
    .poll(
      () =>
        canvas.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return Math.min(r.width / 12, r.height / 8);
        }),
      { timeout: 10_000 },
    )
    .toBeGreaterThanOrEqual(18);
  await expect(open).toHaveCount(0);
});
