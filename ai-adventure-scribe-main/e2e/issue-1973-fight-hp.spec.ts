import { expect, test } from '@playwright/test';

import config from '../playwright.config';
import { stubFight } from './issue-1973-fight-wire';

/**
 * #1973 (Hark, retest W, 1920x959, Table look, in a fight): "'Hit points 4/10' is cut under the
 * MAP panel; the bottom of the roll panel is cut."
 *
 * The left column held the character card and the rail map. The card's wrapper could shrink
 * (`min-h-0`) and the map could not, so in a fight the card ran out of its box and the map tile,
 * later in the column, painted over its lower lines. The roll column is a scroll box: the attack
 * roll card ran past its bottom edge.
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
]) {
  test(`the character card and the attack roll are whole in a fight at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await stubFight(page);
    await page.goto(new URL('/e2e/issue-1973-fight-layout.html?roll=attack', layoutUrl).toString());
    // Measure in the app's own web fonts (the fixture page links them as index.html does).
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await expect(page.getByText('Hit points · 4 / 10')).toBeVisible({ timeout: 120_000 });
    const roll = page.getByTestId('dice-roll-request');
    await expect(roll).toBeVisible();
    // The tray opens with a 320 ms unfold; measure the settled layout.
    await page.waitForTimeout(800);

    const card = await page.evaluate(() => {
      const box = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
      };
      const cardEl = document.querySelector('.ir-ts-char')!;
      const column = cardEl.closest('.overflow-y-auto')!;
      // Every line the player reads on the card: name, class line, AC/INIT/SPEED, hit points,
      // hearts, weapons and the full-sheet link.
      const lines = [...cardEl.querySelectorAll('h2, p, dt, dd, a')].filter(
        (el) => el.getBoundingClientRect().height > 0,
      );
      return {
        card: box(cardEl),
        column: box(column),
        map: box(document.querySelector('[data-testid="table-map-tile"]')!),
        lines: lines.map((el) => {
          const r = el.getBoundingClientRect();
          const x = r.left + Math.min(12, r.width / 2);
          const y = r.top + r.height / 2;
          const hit = document.elementFromPoint(x, y);
          return {
            text: (el.textContent ?? '').trim().slice(0, 40),
            ...box(el),
            onTop: !!hit && cardEl.contains(hit),
            hit: hit ? `${hit.tagName.toLowerCase()}.${String(hit.className).slice(0, 40)}` : null,
          };
        }),
      };
    });
    expect(card.lines.map((line) => line.text)).toEqual(
      expect.arrayContaining(['Hit points · 4 / 10', 'Open full sheet']),
    );
    for (const line of card.lines) {
      // Nothing is painted over the line: the point on it belongs to the card.
      expect(line.onTop, JSON.stringify(line)).toBe(true);
      // The line is inside the card (the card is turned 1.6°, so allow a few pixels).
      expect(line.top, JSON.stringify(line)).toBeGreaterThanOrEqual(card.card.top - 4);
      expect(line.bottom, JSON.stringify(line)).toBeLessThanOrEqual(card.card.bottom + 4);
    }
    // The column does not cut the card.
    expect(card.card.top, JSON.stringify(card)).toBeGreaterThanOrEqual(card.column.top - 8);
    expect(card.card.bottom, JSON.stringify(card)).toBeLessThanOrEqual(card.column.bottom + 8);
    // The map gives way instead: at Hark's 1920x959 it shrinks and stays whole under the card.
    // At 1280x720 the card alone takes most of the column, so the column scrolls to the map.
    expect(card.map.top, JSON.stringify(card)).toBeGreaterThanOrEqual(card.card.bottom - 8);
    if (height >= 900) {
      expect(card.map.bottom, JSON.stringify(card)).toBeLessThanOrEqual(card.column.bottom + 1);
      // ...and it takes the room the card leaves: no empty strip under a shrunken board.
      expect(card.map.bottom, JSON.stringify(card)).toBeGreaterThanOrEqual(card.column.bottom - 16);
    }

    const tray = await page.evaluate(() => {
      const box = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom };
      };
      const rollEl = document.querySelector('[data-testid="dice-roll-request"]')!;
      const column = document.querySelector('[data-testid="table-roll-column"]')!;
      const cancel = [...rollEl.querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === 'Cancel',
      )!;
      const c = cancel.getBoundingClientRect();
      const top = document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2);
      return {
        roll: box(rollEl),
        tray: box(document.querySelector('[data-testid="table-roll-slot"]')!),
        column: box(column),
        viewport: window.innerHeight,
        cancelOnTop: !!top && cancel.contains(top),
      };
    });
    // The whole roll card and the tray around it are inside the roll column's visible box and
    // inside the window.
    expect(tray.tray.bottom, JSON.stringify(tray)).toBeLessThanOrEqual(tray.column.bottom);
    expect(tray.roll.top, JSON.stringify(tray)).toBeGreaterThanOrEqual(tray.column.top);
    expect(tray.roll.bottom, JSON.stringify(tray)).toBeLessThanOrEqual(tray.column.bottom);
    expect(tray.roll.bottom, JSON.stringify(tray)).toBeLessThanOrEqual(tray.viewport);
    // Its last row takes a click.
    expect(tray.cancelOnTop, JSON.stringify(tray)).toBe(true);

    await page.screenshot({ path: test.info().outputPath(`fight-hp-${width}x${height}.png`) });
  });
}
