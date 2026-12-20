import { expect, test } from '@playwright/test';

import config from '../playwright.config';
import { stubFight } from './issue-1973-fight-wire';

/**
 * #1974 (strategist follow-up on #2058, 12-16): the open Journal sheet covers the roll column.
 * When a roll is actually waiting there, the sheet must not hide that: it says a roll is waiting
 * and gives the roll back. With no roll waiting, the sheet shows no such note.
 *
 * The fixture is the #1973 fight (`issue-1973-fight-layout`); `?roll=attack` opens the player's
 * attack roll.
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

test('the open Journal says a roll is waiting and gives it back at 1920x959', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 959 });
  await stubFight(page);
  await page.goto(new URL('/e2e/issue-1973-fight-layout.html?roll=attack', layoutUrl).toString());
  const request = page.getByTestId('dice-roll-request');
  await expect(request).toBeVisible({ timeout: 120_000 });
  await page.getByRole('button', { name: 'Journal' }).first().click();
  await expect(page.getByRole('tabpanel', { name: 'Journal' })).toBeVisible();

  const note = page.getByText('A roll is waiting.');
  await expect(note).toBeVisible();
  // The note is a status, so a screen reader hears that a roll is waiting.
  await expect(page.getByRole('status').filter({ hasText: 'A roll is waiting.' })).toBeVisible();
  const show = page.getByRole('button', { name: 'Show the roll' });
  await expect(show).toBeVisible();
  // A full-size target, its words whole, and on top where the player sees it.
  const box = (await show.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.y + box.height).toBeLessThanOrEqual(959);
  expect(
    await show.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
    ),
  ).toBe(true);
  expect(
    await show.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }),
  ).toBe(true);

  await page.screenshot({
    path: test.info().outputPath('journal-roll-waiting-1920x959.jpg'),
    type: 'jpeg',
    quality: 55,
  });

  await show.click();
  await expect(page.getByRole('tabpanel', { name: 'Journal' })).toHaveCount(0);
  const roll = request.getByRole('button').first();
  await expect(roll).toBeVisible();
  await roll.click({ trial: true });
  // Focus follows the roll: the drawer closed under the player's focus, so it must not fall to
  // the page. It lands inside the roll card for a keyboard or screen-reader player.
  expect(
    await page.evaluate(() => {
      const card = document.querySelector("[data-testid='dice-roll-request']");
      return !!card && card.contains(document.activeElement);
    }),
    'keyboard focus is inside the roll card after "Show the roll"',
  ).toBe(true);
});

test('the open Journal shows no roll note when no roll waits at 1920x959', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 959 });
  await stubFight(page);
  await page.goto(new URL('/e2e/issue-1973-fight-layout.html', layoutUrl).toString());
  await expect(page.getByTestId('table-map-tile')).toBeVisible({ timeout: 120_000 });
  await page.getByRole('button', { name: 'Journal' }).first().click();
  await expect(page.getByRole('tabpanel', { name: 'Journal' })).toBeVisible();
  await expect(page.getByTestId('dice-roll-request')).toHaveCount(0);
  await expect(page.getByText('A roll is waiting.')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Show the roll' })).toBeHidden();
});
