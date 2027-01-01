import { expect, test } from '@playwright/test';

import config from '../playwright.config';
import { STORY_MAP_CAMPAIGN, stubFight } from './issue-1973-fight-wire';
import { FIXTURE_STORY_MAP } from '../src/features/game-session/components/story-map/__tests__/fixture-graph';
import { payloadFromGraph } from '../src/features/game-session/components/story-map/__tests__/story-map-response';

import type { Locator, Page } from '@playwright/test';

/**
 * #2402: a stranger on a phone sees his death saves, and Back brings him to the story.
 * 390x664 and 360x640 are what a phone's browser leaves of the screen beside its own bars.
 */
const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

const at = (path: string): string => new URL(`/e2e/${path}`, layoutUrl).toString();
const GAME = 'issue-1973-fight-layout.html';
const noServer = (page: Page): Promise<void> =>
  page.route('**/v1/**', (route) =>
    route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }),
  );
const open = async (page: Page, query: string): Promise<void> => {
  await page.goto(at(`${GAME}${query}`));
  await expect(page.getByTestId('story-box')).toBeVisible({ timeout: 120_000 });
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
};

/** Every part of it is on the screen, and nothing lies over it. */
const inView = (part: Locator): Promise<boolean> =>
  part.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return [
      [r.left + 2, r.top + 2],
      [r.left + r.width / 2, r.top + r.height / 2],
      [r.right - 2, r.bottom - 2],
    ].every(([x, y]) => {
      const top = document.elementFromPoint(x, y);
      return !!top && (el.contains(top) || top.contains(el));
    });
  });

const channels = (colour: string): number[] => (colour.match(/[\d.]+/g) ?? []).map(Number);
const light = (rgb: number[]): number => {
  const [r, g, b] = rgb
    .slice(0, 3)
    .map((value) => value / 255)
    .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

for (const { width, height } of [
  { width: 390, height: 664 },
  { width: 390, height: 844 },
  { width: 360, height: 640 },
]) {
  test.describe(`at ${width}x${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true });

    test('a dying hero sees Saved and Failed while the die waits', async ({ page }) => {
      test.setTimeout(180_000);
      await stubFight(page, { dying: true });
      await open(page, '');
      const tray = page.getByTestId('dice-roll-request');
      await expect(tray).toBeVisible();
      const count = tray.getByRole('img', { name: '0 of 3 successes, 1 of 3 failures' });
      for (const part of [
        count,
        tray.getByText('Saved', { exact: true }),
        tray.getByText('Failed', { exact: true }),
        tray.getByText('10 or higher saves.'),
        tray.getByRole('button', { name: /^Roll/ }),
      ])
        expect(await inView(part), await part.innerText()).toBe(true);
    });

    test('the AI-voice note takes no room before a press on Listen', async ({ page }) => {
      test.setTimeout(180_000);
      await noServer(page);
      await open(page, '?mode=explore&note=true');
      const listen = page.getByRole('button', { name: 'Listen to this message' }).last();
      await expect(listen).toContainText('AI voice');
      // In the pill's own pale ink: the story page paints every other word dark.
      const [words, pill] = await listen
        .getByText('AI voice')
        .evaluate((el) => [el, el.parentElement!].map((part) => getComputedStyle(part).color));
      expect(words).toBe(pill);
      const note = page.getByText('These voices are AI.');
      await expect(note).toHaveCount(0);
      // The story starts where its box starts.
      const [box, log] = [
        (await page.getByTestId('story-box').boundingBox())!,
        (await page.getByRole('log').boundingBox())!,
      ];
      expect(log.y - box.y).toBeLessThanOrEqual(2);
      // The first press tells it, before any sound.
      await listen.click();
      await expect(note).toBeVisible();
    });

    test('Back closes the map or the Journal, and the typed words stay', async ({ page }) => {
      test.setTimeout(180_000);
      await noServer(page);
      await page.route('**/v1/story-map/**', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(payloadFromGraph(FIXTURE_STORY_MAP, STORY_MAP_CAMPAIGN)),
        }),
      );
      // A page to go back to.
      await page.goto(at('table-roll-seal.html'));
      await open(page, '?mode=explore&map=region');
      const box = page.locator('.chat-composer textarea');
      await box.fill('I ask the boy about the bell.');
      const map = page.locator('#story-map-sheet');
      const journal = page.getByTestId('rail-over-story');
      for (const [button, panel] of [
        ['Open region map', map],
        ['Journal', journal],
      ] as const) {
        await page.getByRole('button', { name: button }).first().click();
        await expect(panel).toBeVisible();
        await page.goBack();
        await expect(panel).toHaveCount(0);
        expect(page.url()).toContain(GAME);
        await expect(box).toHaveValue('I ask the boy about the bell.');
      }
      // Closed by its own button: Back then leaves with one press, as before.
      await page.getByRole('button', { name: 'Open region map' }).first().click();
      await map.getByRole('button', { name: 'Close map' }).click();
      await expect(map).toHaveCount(0);
      await expect
        .poll(() => page.evaluate(() => window.history.state?.irPanelOpen ?? false))
        .toBe(false);
      await page.goBack();
      expect(page.url()).toContain('table-roll-seal.html');
    });

    test('the message box has 16 px letters, and the waiting line can be read', async ({
      page,
    }) => {
      test.setTimeout(180_000);
      await noServer(page);
      // The turn starts with a read of the session. No answer comes, so the line stays.
      await page.route(/\/v1\/sessions\/[^/]+$/, () => undefined);
      await open(page, '?mode=explore&map=region');
      const box = page.locator('.chat-composer textarea');
      // Safari zooms the page into a field with smaller letters.
      const letters = await box.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
      expect(letters).toBeGreaterThanOrEqual(16);
      await box.fill('I look at the bell.');
      await page.getByRole('button', { name: 'Send message' }).click();
      const line = page.getByTestId('attack-wait-status');
      await expect(line).toBeVisible();
      const [ink, paper] = await line.evaluate((el) => [
        getComputedStyle(el).color,
        getComputedStyle(el.closest('.chat-composer')!).backgroundColor,
      ]);
      expect(channels(ink)[3] ?? 1, ink).toBe(1);
      const [dark, pale] = [light(channels(ink)), light(channels(paper))].sort((a, b) => a - b);
      expect((pale + 0.05) / (dark + 0.05), `${ink} on ${paper}`).toBeGreaterThanOrEqual(4.5);
    });

    test('the title of a result card is not one word on each line', async ({ page }) => {
      test.setTimeout(180_000);
      await page.goto(at('table-roll-seal.html'));
      const card = page.getByLabel('Attack result').getByTestId('engine-result-card');
      await expect(card).toBeVisible({ timeout: 120_000 });
      // The width of the card in the story, beside the portrait.
      await card.evaluate((el) => {
        el.style.width = '256px';
      });
      const seen = await card.evaluate((el) => {
        const title = el.querySelector('.engine-card-head > p')!;
        const range = document.createRange();
        range.selectNodeContents(title);
        const lines = [...range.getClientRects()].map((r) => Math.round(r.top));
        const seal = el.parentElement!.querySelector('[data-testid=engine-roll-seal]')!;
        const s = seal.getBoundingClientRect();
        return {
          words: title.textContent!.trim().split(/\s+/).length,
          lines: new Set(lines).size,
          under: [...range.getClientRects()].some(
            (r) => r.right > s.left + 1 && r.top < s.bottom && r.bottom > s.top,
          ),
        };
      });
      expect(seen.lines, JSON.stringify(seen)).toBeLessThanOrEqual(Math.ceil(seen.words / 2));
      expect(seen.under, 'the seal lies on the title').toBe(false);
    });
  });
}
