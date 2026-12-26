import { readFileSync } from 'node:fs';

import { expect, test } from '@playwright/test';

import config from '../playwright.config';
import { stubFight } from './issue-1973-fight-wire';

import type { Locator, Page } from '@playwright/test';

/** #2337 rows 10 and 13 to 16, the voice note, and the campaign card of #2344, on a phone. */
const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

const SCREENS = 'table-phone-screens-2337.html';
const GAME = 'issue-1973-fight-layout.html';
const open = async (page: Page, path: string): Promise<void> => {
  await page.goto(new URL(`/e2e/${path}`, layoutUrl).toString());
  await page.addStyleTag({ content: 'html, .chat-scroll { scroll-behavior: auto !important; }' });
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
};
const noServer = (page: Page): Promise<void> =>
  page.route('**/v1/**', (route) =>
    route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }),
  );

/** Whole on the screen, and a finger on its middle or near a corner touches it. */
const isWhole = (control: Locator): Promise<boolean> =>
  control.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const spots = [
      [r.left + r.width / 2, r.top + r.height / 2],
      [r.left + 6, r.top + 6],
      [r.right - 6, r.bottom - 6],
    ];
    return spots.every(([x, y]) => el.contains(document.elementFromPoint(x, y)));
  });

/** The class of the box round every page of the app (its scrolling decides what can stick). */
const APP_BOX = /className="(ir-app [^"]+)"/.exec(
  readFileSync('src/routes/ProtectedAppRoutes.tsx', 'utf8'),
)![1];
const continueButton = (page: Page): Locator => page.getByRole('button', { name: 'Continue' });
const openStep = async (page: Page, step: number): Promise<void> => {
  await noServer(page);
  await open(page, `${SCREENS}?step=${step}`);
  await expect(continueButton(page)).toBeVisible({ timeout: 120_000 });
  await page.evaluate((box) => {
    document.querySelector('main')!.className = box;
  }, APP_BOX);
};

for (const { width, height } of [
  { width: 390, height: 844 },
  { width: 360, height: 740 },
]) {
  test.describe(`at ${width}x${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true });

    test('the head of the Characters page: no black bar, and the text is under the picture', async ({
      page,
    }) => {
      test.setTimeout(180_000);
      await noServer(page);
      await open(page, `${SCREENS}?view=heroes`);
      const words = page.getByText('Select a character to embark');
      await expect(words).toBeVisible({ timeout: 120_000 });
      const pictures = await page.evaluate(() =>
        [...document.querySelectorAll('div')]
          .filter((el) => getComputedStyle(el).backgroundImage.includes('hero_header'))
          .map((el) => el.getBoundingClientRect())
          .filter((r) => r.height > 0)
          .map((r) => ({ top: r.top, bottom: r.bottom, width: r.width, height: r.height })),
      );
      expect(pictures).toHaveLength(1);
      const [picture] = pictures;
      const seen = JSON.stringify(picture);
      expect(picture.top, seen).toBe(0);
      expect(picture.width, seen).toBe(width);
      // The picture is a square with a black bar above and below; what is painted is 386 of 1024 high.
      expect(picture.height, seen).toBeLessThanOrEqual((width * 386) / 1024);
      expect((await words.boundingBox())!.y, seen).toBeGreaterThanOrEqual(picture.bottom);
    });

    test('Continue stays in view on the long wizard steps', async ({ page }) => {
      test.setTimeout(240_000);
      for (const step of [1, 3, 6]) {
        await openStep(page, step);
        for (const top of [0, 700, 1600]) {
          await page.evaluate((y) => window.scrollTo(0, y), top);
          expect(await isWhole(continueButton(page)), `step ${step} at ${top}`).toBe(true);
        }
        // At the end it stands in its own place, and nothing lies under it.
        await page.getByRole('button', { name: 'Previous' }).scrollIntoViewIfNeeded();
        expect(await isWhole(page.getByRole('button', { name: 'Previous' }))).toBe(true);
        expect(await isWhole(page.getByRole('button', { name: 'Cancel' }))).toBe(true);
      }
    });

    test('Continue stays in view after a tap on a choice', async ({ page }) => {
      test.setTimeout(240_000);
      // A finger leaves the hover on, so nothing round the row may move with it.
      for (const { step, choice } of [
        { step: 7, choice: 'Noble' },
        { step: 11, choice: 'Mage Hand' },
      ]) {
        await openStep(page, step);
        await page.getByText(choice, { exact: true }).first().tap();
        for (const part of [0, 0.4, 0.8]) {
          await page.evaluate((y) => window.scrollTo(0, y * document.body.scrollHeight), part);
          await expect
            .poll(() => isWhole(continueButton(page)), { message: `${choice} at ${part}` })
            .toBe(true);
          const row = (await page.locator('[data-continue-row]').boundingBox())!;
          expect(row.y + row.height, `${choice} at ${part}`).toBeCloseTo(height, 0);
        }
      }
    });

    test('the Continue row covers no field, and an open keyboard does not hide it', async ({
      page,
    }) => {
      test.setTimeout(240_000);
      let fields = 0;
      for (const step of [0, 2, 14]) {
        await openStep(page, step);
        const all = page.locator('main').locator('input:not([type=file]), textarea');
        for (const field of await all.all()) {
          if (!(await field.isVisible()) || !(await field.isEnabled())) continue;
          await page.evaluate(() => window.scrollTo(0, 0));
          await field.focus();
          const place = await field.evaluate((el) => {
            const row = document.querySelector('[data-continue-row]')!.getBoundingClientRect();
            return { field: el.getBoundingClientRect().bottom, row: row.top, name: el.id };
          });
          expect(place.field, `step ${step} ${JSON.stringify(place)}`).toBeLessThanOrEqual(
            place.row,
          );
          fields += 1;
        }
      }
      expect(fields).toBeGreaterThan(3);

      // A keyboard makes the visual viewport smaller; the page keeps its height.
      const KEYBOARD = 300;
      await openStep(page, 0);
      const name = page.locator('main input').first();
      await name.focus();
      await page.evaluate((keyboard) => {
        const view = window.visualViewport!;
        Object.defineProperty(view, 'height', { value: window.innerHeight - keyboard });
        view.dispatchEvent(new Event('resize'));
      }, KEYBOARD);
      const bottom = async (el: Locator): Promise<number> => {
        const box = (await el.boundingBox())!;
        return box.y + box.height;
      };
      await expect.poll(() => bottom(continueButton(page))).toBeLessThanOrEqual(height - KEYBOARD);
      const row = (await page.locator('[data-continue-row]').boundingBox())!;
      expect(await bottom(name)).toBeLessThanOrEqual(row.y);
    });

    for (const query of ['?mode=explore', '?spells=true']) {
      test(`"More below" lies on no line, and no line is passed over (${query})`, async ({
        page,
      }) => {
        test.setTimeout(180_000);
        if (query === '?mode=explore') await noServer(page);
        else await stubFight(page);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await open(page, `${GAME}${query}`);
        await expect(page.locator('.chat-composer')).toBeVisible({ timeout: 120_000 });
        const log = page.getByRole('log');
        const more = page.getByRole('button', { name: 'More below ↓' });
        await log.evaluate((el) => el.scrollTo(0, 0));
        await expect(more).toBeVisible();
        /** Each line of the story, and whether all of it can be read now. */
        const lines = () =>
          log.evaluate((el) => {
            const box = el.getBoundingClientRect();
            const mark = [...el.querySelectorAll('button')].find((b) =>
              b.textContent!.includes('More below'),
            );
            const pill = mark?.parentElement!.getBoundingClientRect();
            const edge = box.top + el.clientTop + el.clientHeight;
            const end = pill ? pill.top : edge;
            const found: Array<{ key: string; whole: boolean; above: boolean }> = [];
            for (const [index, p] of [...el.querySelectorAll('p')].entries()) {
              const range = document.createRange();
              range.selectNodeContents(p);
              for (const [line, r] of [...range.getClientRects()].entries())
                // The big first letter is as high as three lines.
                if (r.height < 40)
                  found.push({
                    key: `${index}:${line} ${p.textContent!.slice(0, 30)}`,
                    whole: r.top >= box.top - 1 && r.bottom <= end + 1,
                    above: r.top < box.top - 1,
                  });
            }
            return {
              found,
              gap: pill ? edge - pill.bottom : 0,
              side: pill ? el.clientWidth - pill.width : 0,
            };
          });
        const first = await lines();
        // A strip at the very edge: no story shows under it or beside it.
        expect(Math.abs(first.gap)).toBeLessThanOrEqual(2);
        expect(first.side).toBeLessThanOrEqual(2);
        // Page by page down the older story, the strip hides no line that the next page then skips.
        const read = new Set<string>();
        for (let step = 0; step < 6; step += 1) {
          const { found } = await lines();
          for (const { key, whole } of found) if (whole) read.add(key);
          const passed = found
            .filter(({ above, key }) => above && !read.has(key))
            .map(({ key }) => key);
          expect(passed, `page ${step}`).toEqual([]);
          if ((await more.count()) === 0) break;
          // Not `click()`: it scrolls the strip to the middle first.
          await more.evaluate((el: HTMLElement) => el.click());
          await page.waitForTimeout(100);
        }
        expect(read.size).toBeGreaterThan(2);
      });
    }

    test('nothing can push the game screen up', async ({ page }) => {
      test.setTimeout(180_000);
      await noServer(page);
      await open(page, `${GAME}?mode=explore`);
      await expect(page.locator('.chat-composer')).toBeVisible({ timeout: 120_000 });
      const pushed = await page.getByTestId('build-session-status').evaluate((el) => {
        const moved: string[] = [];
        // What the browser does when it brings a control into view, but as far as it goes.
        for (let box = el.parentElement; box; box = box.parentElement) {
          box.scrollTop = 1000;
          if (box.scrollTop > 0) moved.push(`${box.className.slice(0, 60)} ${box.scrollTop}`);
        }
        return moved;
      });
      expect(pushed).toEqual([]);
    });

    test('the page for an unknown address is dark and leads back', async ({ page }) => {
      test.setTimeout(180_000);
      await noServer(page);
      await open(page, `${SCREENS}?view=lost`);
      await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible({
        timeout: 120_000,
      });
      const ground = await page
        .getByRole('heading', { name: 'Page not found' })
        .evaluate((heading) => {
          const box = heading.closest('.ir-app');
          return box ? getComputedStyle(box).backgroundColor : 'no .ir-app';
        });
      const [r, g, b] = (/\d+, \d+, \d+/.exec(ground)?.[0] ?? '255, 255, 255')
        .split(', ')
        .map(Number);
      expect(Math.max(r, g, b), ground).toBeLessThan(60);
      for (const [name, href] of [
        ['Home', '/'],
        ['Adventures', '/explore'],
        ['Characters', '/app/characters'],
      ]) {
        const link = page.getByRole('link', { name, exact: true });
        await expect(link).toHaveAttribute('href', href);
        expect(await isWhole(link)).toBe(true);
        expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
    });

    test('a device that has the voice, but no OK: the note shows in a fight, and OK is whole', async ({
      page,
    }) => {
      test.setTimeout(180_000);
      await stubFight(page);
      await page.addInitScript(() =>
        localStorage.setItem('progressive-voice-standard-engine', '"kokoro"'),
      );
      await open(page, `${GAME}?note=true&spells=true`);
      await expect(page.getByTestId('combat-turn-bar')).toBeVisible({ timeout: 120_000 });
      const note = page.getByRole('alert').filter({ hasText: 'These voices are AI.' });
      await expect(note).toBeVisible();
      for (const name of ['OK', 'Not now']) {
        const button = note.getByRole('button', { name, exact: true });
        expect(await isWhole(button), JSON.stringify(await button.boundingBox())).toBe(true);
      }
      await note.getByRole('button', { name: 'OK', exact: true }).tap();
      await expect(note).toHaveCount(0);
    });
  });

  // Some phones and tablets with a pen, and a narrow window, say that they can hover.
  test.describe(`at ${width}x${height} with a pointer`, () => {
    test.use({ viewport: { width, height } });

    test('the open card of a campaign does not lie on Play and Enter', async ({ page }) => {
      test.setTimeout(180_000);
      await noServer(page);
      await open(page, `${SCREENS}?view=card`);
      const below = page.locator('.campaign-hero > div').last();
      const play = below.getByRole('button', { name: /^Play campaign/ });
      await expect(play).toBeVisible({ timeout: 120_000 });
      await play.focus();
      const popup = page.locator('.hover-popup');
      await expect(popup).toHaveCSS('opacity', '1');
      const card = (await popup.boundingBox())!;
      for (const name of [/^Play campaign/, /^Enter campaign/]) {
        const button = below.getByRole('button', { name });
        const box = (await button.boundingBox())!;
        expect(card.y + card.height, JSON.stringify({ card, box })).toBeLessThanOrEqual(box.y);
        expect(await isWhole(button)).toBe(true);
      }
      const remove = popup.getByRole('button', { name: /^Delete campaign/ });
      await remove.scrollIntoViewIfNeeded();
      expect(await isWhole(remove)).toBe(true);
    });
  });
}
