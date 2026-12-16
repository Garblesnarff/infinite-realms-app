import { expect, test } from '@playwright/test';

import config from '../playwright.config';
import { stubFight } from './issue-1973-fight-wire';

/**
 * #1974 (strategist, 12-15): "Journal Objective is cut and cannot be scrolled. '…The players must
 * uncove…' and the roll tray covers the rest." In a fight with a roll open, the Journal sheet must
 * let the player read the whole Objective: it scrolls inside the sheet, and no tray covers it.
 *
 * The fixture is the #1973 fight (`issue-1973-fight-layout`), with a starter copy's ~500-character
 * story as the Objective (`?objective=long`) and the attack roll open (`?roll=attack`).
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
  test(`the Journal Objective is readable in full with a roll open at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await stubFight(page);
    await page.goto(
      new URL('/e2e/issue-1973-fight-layout.html?roll=attack&objective=long', layoutUrl).toString(),
    );
    await expect(page.getByTestId('dice-roll-request')).toBeVisible({ timeout: 120_000 });
    await page.getByRole('button', { name: 'Journal' }).first().click();
    const objective = page.getByLabel('Objective').locator('p');
    // The whole text is there, to its last word.
    await expect(objective).toContainText('END-OF-OBJECTIVE');

    // Bring the paragraph into view the way a player does: by scrolling the sheet.
    await objective.scrollIntoViewIfNeeded();
    const measure = () =>
      objective.evaluate((el) => {
        const r = el.getBoundingClientRect();
        let scroller: HTMLElement | null = el.parentElement;
        while (scroller) {
          const style = getComputedStyle(scroller);
          if (
            /(auto|scroll|hidden)/.test(style.overflowY) &&
            scroller.clientHeight < scroller.scrollHeight
          )
            break;
          scroller = scroller.parentElement;
        }
        const s = scroller?.getBoundingClientRect();
        // Sample the paragraph's middle every 10px from top to bottom: each point must be the
        // paragraph itself, not the roll tray or anything else drawn over it.
        const covered: string[] = [];
        for (let y = r.top + 3; y < r.bottom - 1; y += 10) {
          const hit = document.elementFromPoint(r.left + r.width / 2, y);
          if (!hit || !el.contains(hit))
            covered.push(
              `${Math.round(y)}:${hit ? (hit.closest('[data-testid]')?.getAttribute('data-testid') ?? hit.tagName) : 'none'}`,
            );
        }
        return {
          paragraph: { top: r.top, bottom: r.bottom, height: r.height },
          scroller: s
            ? {
                top: s.top,
                bottom: s.bottom,
                overflowY: getComputedStyle(scroller!).overflowY,
                scrollHeight: scroller!.scrollHeight,
                clientHeight: scroller!.clientHeight,
              }
            : null,
          viewport: window.innerHeight,
          covered,
        };
      });
    await expect.poll(async () => (await measure()).covered.length).toBe(0);
    const m = await measure();
    // The sheet scrolls (it does not clip a taller panel), and the whole paragraph sits inside its
    // visible box, inside the window.
    expect(m.scroller, JSON.stringify(m)).not.toBeNull();
    expect(m.scroller!.overflowY, JSON.stringify(m)).not.toBe('hidden');
    expect(m.paragraph.top, JSON.stringify(m)).toBeGreaterThanOrEqual(m.scroller!.top - 0.5);
    expect(m.paragraph.bottom, JSON.stringify(m)).toBeLessThanOrEqual(m.scroller!.bottom + 0.5);
    expect(m.scroller!.bottom, JSON.stringify(m)).toBeLessThanOrEqual(m.viewport + 0.5);

    // The Journal is a sheet the player opened over the roll column: closing it gives the roll
    // back, on top and clickable.
    await page.getByRole('button', { name: 'Close Panel' }).click();
    await expect(page.getByRole('tabpanel', { name: 'Journal' })).toHaveCount(0);
    const roll = page.getByTestId('dice-roll-request').getByRole('button').first();
    await expect(roll).toBeVisible();
    await roll.click({ trial: true });

    await page.screenshot({
      path: test.info().outputPath(`journal-objective-${width}x${height}.jpg`),
      type: 'jpeg',
      quality: 55,
    });
  });
}
