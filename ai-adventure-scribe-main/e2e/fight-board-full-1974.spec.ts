import { expect, test } from '@playwright/test';

import config from '../playwright.config';
import {
  DYING_SCHOLAR_ENCOUNTER,
  DYING_SCHOLAR_PARTICIPANT,
} from '../shared/test-fixtures/dying-participant-wire';

import type { Page } from '@playwright/test';

/**
 * #1974 item 3: "Open full map" in a fight must show the whole board at full size: the grid and
 * the tokens, centred, with no empty panel beside it. Hark's retest at 1920×959 saw a small
 * squeezed strip with a grey empty panel on the left and no grid or tokens.
 *
 * The harness mounts the real game screen (`table-game-layout`), with the active-combat read and
 * the tactical-map read stubbed, so the full map is the one the player opens.
 */
const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

const SESSION = 'layout-session';

const standing = {
  ...DYING_SCHOLAR_PARTICIPANT.status,
  currentHp: 7,
  isConscious: true,
  deathSavesFailures: 0,
};
const participant = (
  id: string,
  name: string,
  participantType: 'player' | 'monster',
  initiative: number,
  x: number,
  y: number,
) => ({
  ...DYING_SCHOLAR_PARTICIPANT,
  id,
  name,
  participantType,
  characterId: participantType === 'player' ? 'fixture-hero' : null,
  initiative,
  turnOrder: participantType === 'player' ? 0 : initiative,
  isActive: participantType === 'player',
  position: { ...DYING_SCHOLAR_PARTICIPANT.position, x, y },
  status: { ...standing, participantId: id },
  vitalState: 'standing',
});
const combat = {
  encounter: { ...DYING_SCHOLAR_ENCOUNTER, sessionId: SESSION, currentRound: 1 },
  participants: [
    participant('hero', 'The Scholar', 'player', 15, 2, 3),
    participant('g1', 'Goblin 1', 'monster', 10, 8, 2),
    participant('g2', 'Goblin 2', 'monster', 8, 8, 5),
  ],
};

const floor = () => ({
  terrain: 'floor',
  blocksMovement: false,
  blocksSight: false,
  cover: 0,
  elevation: 0,
});
const entity = (id: string, name: string, type: 'pc' | 'monster', x: number, y: number) => ({
  id,
  name,
  x,
  y,
  size: 'medium',
  type,
  speedFeet: 30,
  movementRemaining: 30,
});
const map = {
  id: 'board',
  sessionId: SESSION,
  width: 12,
  height: 8,
  round: 1,
  sceneDescription: 'The hall',
  cells: Array.from({ length: 8 }, () => Array.from({ length: 12 }, floor)),
  entities: [
    entity('hero', 'The Scholar', 'pc', 2, 3),
    entity('g1', 'Goblin 1', 'monster', 8, 2),
    entity('g2', 'Goblin 2', 'monster', 8, 5),
  ],
};

async function stubFight(page: Page): Promise<void> {
  await page.route('**/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.endsWith(`/combat/sessions/${SESSION}/active`)) return json({ combat });
    if (path.endsWith('/tactical-map')) return json({ map });
    if (path.endsWith('/messages')) return json({ messages: [], total: 0 });
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
  });
}

test.beforeEach(() => {
  // The fixture mounts the whole game screen; see table-game-layout.spec.ts for the timeout.
  test.setTimeout(180_000);
});

test('the full-size fight board shows the grid and the tokens, centred, at 1920x959', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 959 });
  await stubFight(page);
  await page.goto(new URL('/e2e/table-game-layout.html', layoutUrl).toString());

  // At 1920x959 the rail is too short for readable squares, so it offers "Open the board"
  // instead of a tiny map (#1973 item 4c).
  await page.getByRole('button', { name: 'Open the board' }).click({ timeout: 120_000 });
  const dialog = page.getByRole('dialog', { name: 'Tactical map' });
  await expect(dialog).toBeVisible();
  const canvas = dialog.locator('canvas').first();
  await expect(canvas).toBeVisible();
  await page.waitForTimeout(500);

  const geometry = await page.evaluate(() => {
    const box = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right };
    };
    const tile = document.querySelector('[role="dialog"][aria-label="Tactical map"]')!;
    const canvasEl = tile.querySelector('canvas') as HTMLCanvasElement;
    const { width, height } = canvasEl;
    const data = canvasEl.getContext('2d')!.getImageData(0, 0, width, height).data;
    // The board is drawn on the canvas: find the box of pixels that differ from the corner
    // (the letterbox colour), and count the token colours (hero teal, enemy red).
    const at = (x: number, y: number) => {
      const i = (y * width + x) * 4;
      return [data[i], data[i + 1], data[i + 2]];
    };
    const [r0, g0, b0] = at(0, 0);
    let left = width;
    let right = -1;
    let top = height;
    let bottom = -1;
    let teal = 0;
    let red = 0;
    for (let y = 0; y < height; y += 2) {
      for (let x = 0; x < width; x += 2) {
        const [r, g, b] = at(x, y);
        if (Math.abs(r - r0) + Math.abs(g - g0) + Math.abs(b - b0) > 12) {
          left = Math.min(left, x);
          right = Math.max(right, x);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
        }
        if (b > 150 && g > 150 && r < 120) teal += 1;
        if (r > 170 && g < 110 && b < 110) red += 1;
      }
    }
    const scale = canvasEl.getBoundingClientRect().width / width;
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      tile: box(tile),
      canvas: box(canvasEl),
      grid: {
        x: canvasEl.getBoundingClientRect().x + left * scale,
        right: canvasEl.getBoundingClientRect().x + (right + 2) * scale,
        height: (bottom - top + 2) * scale,
      },
      teal,
      red,
    };
  });

  const { viewport, tile, canvas: board, grid } = geometry;
  // The full map takes the window, less its 16px inset: not a strip in the rail.
  expect(tile.width, JSON.stringify(geometry)).toBeGreaterThan(viewport.width - 40);
  expect(tile.height, JSON.stringify(geometry)).toBeGreaterThan(viewport.height - 40);
  // The board fills most of the full map's height.
  expect(board.height).toBeGreaterThan(tile.height * 0.6);
  expect(grid.height).toBeGreaterThan(board.height * 0.9);
  // #1974 (12-15): the board takes the dialog's height, less one toolbar row (title, Close and
  // the collapse control share it): the grid is at least 85% of the dialog's height.
  expect(grid.height, JSON.stringify(geometry)).toBeGreaterThan(tile.height * 0.85);
  // Centred: the empty space left of the grid matches the space on its right.
  const leftGap = grid.x - tile.x;
  const rightGap = tile.right - grid.right;
  expect(Math.abs(leftGap - rightGap), JSON.stringify(geometry)).toBeLessThanOrEqual(8);
  // The tokens are drawn: the hero's teal diamond and the two red goblins.
  expect(geometry.teal).toBeGreaterThan(50);
  expect(geometry.red).toBeGreaterThan(100);

  // The roll tray sits in the column under the open map's right edge. The full map is on top:
  // the point at the tray's centre belongs to the map, not to the tray.
  const tray = await page.evaluate(() => {
    const trayEl = document.querySelector('[data-testid="table-roll-slot"]')!;
    const dialogEl = document.querySelector('[role="dialog"][aria-label="Tactical map"]')!;
    const r = trayEl.getBoundingClientRect();
    const d = dialogEl.getBoundingClientRect();
    const x = r.x + r.width / 2;
    const y = r.y + r.height / 2;
    const top = document.elementFromPoint(x, y);
    return {
      tray: { x: r.x, y: r.y, width: r.width, height: r.height },
      point: { x, y },
      insideDialog: x > d.left && x < d.right && y > d.top && y < d.bottom,
      topIsMap: !!top && dialogEl.contains(top),
      topIsTray: !!top && trayEl.contains(top),
      top: top ? `${top.tagName.toLowerCase()}.${top.className}` : null,
    };
  });
  // The tray is really there, under the map, so the check below means something.
  expect(tray.tray.width * tray.tray.height, JSON.stringify(tray)).toBeGreaterThan(0);
  expect(tray.insideDialog, JSON.stringify(tray)).toBe(true);
  expect(tray.topIsTray, JSON.stringify(tray)).toBe(false);
  expect(tray.topIsMap, JSON.stringify(tray)).toBe(true);

  await page.screenshot({ path: 'e2e/screenshots/1974-fight-board-full-1920x959.png' });
});

// #2029 review: with a roll tray open, the full-size board still sits above the roll slot.
test('the full-size fight board stays above an open roll tray at 1920x959', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 959 });
  await stubFight(page);
  await page.goto(new URL('/e2e/table-game-layout.html?roll=true', layoutUrl).toString());
  await expect(page.getByTestId('roll-tray').first()).toBeVisible({ timeout: 120_000 });

  await page
    .getByRole('button', { name: /^Open (the board|full map)/ })
    .click({ timeout: 120_000 });
  await expect(page.getByRole('dialog', { name: 'Tactical map' })).toBeVisible();

  const tray = await page.evaluate(() => {
    const trayEl = document.querySelector('[data-testid="roll-tray"]')!;
    const dialogEl = document.querySelector('[role="dialog"][aria-label="Tactical map"]')!;
    const r = trayEl.getBoundingClientRect();
    const x = r.x + r.width / 2;
    const y = r.y + r.height / 2;
    const top = document.elementFromPoint(x, y);
    return {
      tray: { x: r.x, y: r.y, width: r.width, height: r.height },
      topIsMap: !!top && dialogEl.contains(top),
      topIsTray: !!top && trayEl.contains(top),
      top: top ? `${top.tagName.toLowerCase()}.${top.className}` : null,
    };
  });
  expect(tray.tray.width * tray.tray.height, JSON.stringify(tray)).toBeGreaterThan(0);
  expect(tray.topIsTray, JSON.stringify(tray)).toBe(false);
  expect(tray.topIsMap, JSON.stringify(tray)).toBe(true);
});

// #2029 review: the fight entry card lifts the roll slot above the Journal sheet, but never above
// the full-size board (wide) and never over the map sheet (narrow, where the slot is fixed).
for (const { width, height } of [
  { width: 1920, height: 959 },
  { width: 1000, height: 800 },
]) {
  test(`the fight map stays above the fight entry card at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await stubFight(page);
    await page.goto(
      new URL('/e2e/issue-1973-layout.html?combat=true&entry=true', layoutUrl).toString(),
    );
    const card = page.getByTestId('combat-entry-confirmation-overlay');
    await expect(card).toBeVisible({ timeout: 120_000 });

    // The rail offers "Open full map →", or "Open the board" when it is too short for a readable
    // board (#1973 item 4c); below 1024 px the story's map button reads "Open full map".
    await page
      .getByRole('button', { name: /^Open (the board|full map)/ })
      .click({ timeout: 120_000 });
    await expect(page.getByRole('dialog', { name: 'Tactical map' })).toBeVisible();

    const result = await card.evaluate((cardEl) => {
      const dialogEl = document.querySelector('[role="dialog"][aria-label="Tactical map"]')!;
      const slot = cardEl.closest('[data-testid="table-roll-slot"]') as HTMLElement;
      const r = cardEl.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return {
        card: { x: r.x, y: r.y, width: r.width, height: r.height },
        slotZ: Number(getComputedStyle(slot).zIndex),
        boardZ: Number(getComputedStyle(dialogEl).zIndex),
        topIsMap: !!top && dialogEl.contains(top),
        top: top ? `${top.tagName.toLowerCase()}.${top.className}` : null,
        sheet: (() => {
          const d = dialogEl.getBoundingClientRect();
          return { top: d.top, bottom: d.bottom, id: dialogEl.id };
        })(),
      };
    });
    expect(result.card.width * result.card.height, JSON.stringify(result)).toBeGreaterThan(0);
    // Never above the full-size board's z-60, at any width.
    expect(result.slotZ, JSON.stringify(result)).toBeLessThan(60);
    if (width >= 1024) {
      // The full-size board (GameLeftPanel, fixed z-60) covers the card.
      expect(result.slotZ, JSON.stringify(result)).toBeLessThan(result.boardZ);
      expect(result.topIsMap, JSON.stringify(result)).toBe(true);
    } else {
      // Below 1024 px the map opens as the story's map sheet (GameMainContent), which ends above
      // the docked card: the card never hides part of the map.
      expect(result.topIsMap || result.sheet.bottom <= result.card.y, JSON.stringify(result)).toBe(
        true,
      );
    }
  });
}
