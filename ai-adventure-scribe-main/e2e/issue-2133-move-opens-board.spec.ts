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

for (const [width, height] of [
  [1920, 959],
  [1920, 1600],
  [700, 900],
  [390, 844],
]) {
  test(`Move shows the board with its squares lit and says what to do at ${width}x${height}`, async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height });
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

    // The longest legend (every kind of mark) and the toolbar's button both fit.
    await page.evaluate(() => {
      const send = (detail: unknown) =>
        window.dispatchEvent(new CustomEvent('tactical-map-delta', { detail }));
      send({ type: 'cell_updated', x: 5, y: 5, changes: { decoration: 'table' } });
      send({
        type: 'entity_placed',
        entity: {
          id: 'guide',
          name: 'The Guide',
          x: 1,
          y: 6,
          size: 'medium',
          type: 'npc',
          speedFeet: 30,
          movementRemaining: 30,
        },
      });
    });
    const legend = board.getByRole('list', { name: 'Board legend' });
    await expect(legend.getByRole('listitem')).toHaveCount(4);
    const collapse = board.getByRole('button', { name: 'Collapse tactical map' });
    const boxOf = async (target: typeof legend) => (await target.boundingBox())!;
    const expectInsideBoard = async (targets: Array<typeof legend>): Promise<void> => {
      const frame = await boxOf(board);
      expect(frame.x + frame.width).toBeLessThanOrEqual(width);
      for (const target of targets) {
        const box = await boxOf(target);
        expect(box.x).toBeGreaterThanOrEqual(frame.x);
        expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width);
      }
    };
    await expectInsideBoard([...(await legend.getByRole('listitem').all()), collapse]);
    // Side by side, so the legend takes no height from the board.
    expect((await boxOf(legend)).y).toBeLessThan(
      (await boxOf(collapse)).y + (await boxOf(collapse)).height,
    );
    await expect(board.locator('canvas')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`move-${width}x${height}.png`) });

    // An area spell adds the widest button.
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent('tactical-map-delta', {
          detail: {
            type: 'aoe_preview',
            state: 'player-pending',
            actorId: 'hero',
            spellId: 'thunderwave',
            slotLevel: 1,
            geometry: {
              shape: 'cube',
              sizeFeet: 5,
              origin: { x: 6, y: 4 },
              direction: null,
              cells: [{ x: 6, y: 4 }],
            },
          },
        }),
      ),
    );
    const confirm = board.getByRole('button', { name: 'Confirm spell area' });
    await expect(confirm).toBeVisible();
    await expectInsideBoard([...(await legend.getByRole('listitem').all()), collapse, confirm]);
  });
}
