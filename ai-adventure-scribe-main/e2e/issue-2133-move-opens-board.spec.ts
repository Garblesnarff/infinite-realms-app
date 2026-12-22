import { expect, test } from '@playwright/test';

import config from '../playwright.config';
import { stubFight } from './issue-1973-fight-wire';

/**
 * #2133: on Hark's 1920x959 screen the Move button did nothing. The rail is too short for a
 * readable board there and shows "Open the board" instead (#1973 item 4c), so no board was
 * mounted to take the request.
 */
const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

for (const height of [959, 1600]) {
  test(`Move shows the board with its squares lit and says what to do at 1920x${height}`, async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1920, height });
    await stubFight(page);
    await page.route('**/legal-actions', (route) =>
      route.fulfill({
        json: { actorId: 'hero', actions: [{ type: 'move', maxFeet: 30 }, { type: 'end_turn' }] },
      }),
    );
    await page.route('**/tactical-map/valid-moves/hero', (route) =>
      route.fulfill({
        json: {
          entityId: 'hero',
          moves: [
            { x: 2, y: 3 },
            { x: 3, y: 3 },
            { x: 4, y: 3 },
          ],
        },
      }),
    );
    await page.goto(new URL('/e2e/issue-1973-fight-layout.html', layoutUrl).toString());
    const move = page.getByRole('button', { name: /^Move/ });
    await expect(move).toBeEnabled({ timeout: 120_000 });

    await move.click();

    const board = page.getByRole('region', { name: 'Tactical combat' });
    await expect(board.getByRole('status')).toHaveText(
      'Choose a lit square on the board to move there.',
    );
    // Light text on the dark board, also in the rail, where paragraphs are dark ink on paper.
    await expect(board.getByRole('status')).toHaveCSS('color', 'rgb(255, 255, 255)');
    await expect(board.locator('canvas')).toBeVisible();
    await expect(board.getByRole('list', { name: 'Board legend' })).toHaveText('Your sideFoe');
    await expect(move).toHaveAttribute('aria-pressed', 'true');
    // The hint must not shrink the rail's board until the rail puts it away (#1973 item 4c).
    await page.waitForTimeout(500);
    await expect(board.locator('canvas')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`move-1920x${height}.png`) });
  });
}
