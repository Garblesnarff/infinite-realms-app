import { expect, test } from '@playwright/test';

import config from '../playwright.config';
import { stubFight } from './issue-1973-fight-wire';

import type { Locator, Page } from '@playwright/test';

/** #2337 (phone audit): the hero wizard, the AI-voice note, the fight map and small text. */
const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

const open = async (page: Page, path: string): Promise<void> => {
  await page.goto(new URL(`/e2e/${path}`, layoutUrl).toString());
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
};
const noServer = (page: Page): Promise<void> =>
  page.route('**/v1/**', (route) =>
    route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }),
  );

/** The words of each tab, and whether two of them lie on top of each other. */
const tabTextOverlaps = (list: Locator) =>
  list.evaluate((el) => {
    const boxes = [...el.querySelectorAll('[role="tab"]')].flatMap((tab) => {
      const walker = document.createTreeWalker(tab, NodeFilter.SHOW_TEXT);
      const found: Array<{ text: string; r: DOMRect }> = [];
      while (walker.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(walker.currentNode);
        const r = range.getBoundingClientRect();
        if (r.width > 0) found.push({ text: walker.currentNode.textContent ?? '', r });
      }
      return found;
    });
    const list = el.getBoundingClientRect();
    return boxes.flatMap((a, i) => [
      ...(a.r.left < list.left || a.r.right > list.right ? [`${a.text} is out of the list`] : []),
      ...boxes
        .slice(i + 1)
        .filter(
          (b) =>
            Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > 1 &&
            Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 1,
        )
        .map((b) => `${a.text} on ${b.text}`),
    ]);
  });

/** WCAG contrast of an element's text on one colour. */
const contrast = (el: Locator, background: [number, number, number]) =>
  el.evaluate((node, back) => {
    const light = (rgb: number[]): number => {
      const [r, g, b] = rgb.map((v) => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const text = getComputedStyle(node)
      .color.match(/[\d.]+/g)!
      .slice(0, 3)
      .map(Number);
    const [a, b] = [light(text), light(back)].sort((x, y) => y - x);
    return (a + 0.05) / (b + 0.05);
  }, background);

const note = 'These voices are AI.';

const SPELL_STEPS: Array<[number, string]> = [
  [11, 'Spells'],
  [12, 'Advanced Spellcasting'],
];
const FINAL_STEP = 15;
const openStep = async (page: Page, step: number): Promise<string> => {
  await open(page, `table-phone-screens-2337.html?step=${step}`);
  await expect(
    page
      .getByTestId('step-navigation')
      .getByRole('button', { name: step === FINAL_STEP ? 'Complete Character' : 'Continue' }),
  ).toBeVisible({ timeout: 120_000 });
  return (await page.getByText('Currently:').innerText()).trim();
};

for (const { width, height } of [
  { width: 390, height: 844 },
  { width: 360, height: 740 },
]) {
  test.describe(`at ${width}x${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true });

    test('each wizard step is as wide as the phone and Continue is whole', async ({ page }) => {
      test.setTimeout(240_000);
      await noServer(page);
      const cut: string[] = [];
      for (let step = 0; step <= FINAL_STEP; step += 1) {
        const label = await openStep(page, step);
        // A page that is too wide also widens window.innerWidth on a phone, so measure by the screen.
        const wide = await page
          .getByTestId('step-navigation')
          .getByRole('button')
          .evaluateAll(
            (buttons, screen) =>
              buttons
                .map((button) => ({
                  name: button.textContent,
                  box: button.getBoundingClientRect(),
                }))
                .filter(({ box }) => box.left < 0 || box.right > screen)
                .map(({ name, box }) => `${name} ${Math.round(box.left)}-${Math.round(box.right)}`),
            width,
          );
        const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        if (pageWidth > width) wide.push(`the page is ${pageWidth} wide`);
        cut.push(...wide.map((what) => `${label}: ${what}`));
      }
      expect(cut).toEqual([]);
    });

    test('the tabs of the wizard spell steps do not lie on each other', async ({ page }) => {
      test.setTimeout(180_000);
      await noServer(page);
      for (const [step, name] of SPELL_STEPS) {
        expect(await openStep(page, step)).toBe(`Currently: ${name}`);
        const list = page.getByRole('tablist').first();
        await expect(list).toBeVisible();
        expect(await tabTextOverlaps(list), name).toEqual([]);
      }
    });

    test('the wizard summary of a new hero prints no bare zero', async ({ page }) => {
      test.setTimeout(180_000);
      await noServer(page);
      await openStep(page, 0);
      await expect(page.getByText('Combat Stats')).toBeVisible();
      const zeros = await page.evaluate(() => {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        const found: string[] = [];
        while (walker.nextNode()) {
          const { textContent, parentElement } = walker.currentNode;
          // A counter's zero is alone in its own element; the stray one stands between blocks.
          if (textContent === '0' && parentElement!.childElementCount > 0)
            found.push(parentElement!.className);
        }
        return found;
      });
      expect(zeros).toEqual([]);
    });

    test('the wizard step marks stand on a dark card', async ({ page }) => {
      test.setTimeout(180_000);
      await noServer(page);
      await open(page, 'table-phone-screens-2337.html?step=3');
      const marks = page.locator('.overflow-x-auto:has(svg.lucide-circle)').first();
      await expect(marks).toBeVisible({ timeout: 120_000 });
      const card = await marks.evaluate((el) => {
        const style = getComputedStyle(el.parentElement!);
        return { image: style.backgroundImage, colour: style.backgroundColor };
      });
      expect(card.image, JSON.stringify(card)).toBe('none');
      expect(await marks.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      // The row of dots below shows the steps to come, not only the steps that are done.
      const dots = await page
        .locator('.h-2.w-2.rounded-full')
        .evaluateAll((els) => els.map((el) => getComputedStyle(el).backgroundColor));
      expect(dots).toHaveLength(FINAL_STEP + 1);
      expect(dots.filter((colour) => colour === 'rgba(0, 0, 0, 0)')).toEqual([]);
    });

    test('Forge New Hero can be read', async ({ page }) => {
      test.setTimeout(180_000);
      await noServer(page);
      await open(page, 'table-phone-screens-2337.html?view=heroes');
      const button = page.getByRole('button', { name: 'Forge New Hero' });
      await expect(button).toBeVisible({ timeout: 120_000 });
      // amber-50, the light end of the button.
      expect(await contrast(button, [255, 251, 235])).toBeGreaterThanOrEqual(4.5);
    });

    test('the spell tabs of the sheet do not lie on each other', async ({ page }) => {
      test.setTimeout(180_000);
      await open(page, 'issue-2137-phone-fields.html');
      await page.getByRole('tab', { name: 'Spells' }).click({ timeout: 120_000 });
      const list = page.getByRole('tablist').filter({ hasText: 'Cantrips' });
      await expect(list).toBeVisible();
      expect(await tabTextOverlaps(list)).toEqual([]);
    });

    test('Close map and the legend of the fight map stand apart', async ({ page }) => {
      test.setTimeout(180_000);
      await stubFight(page);
      await open(page, 'issue-1973-fight-layout.html');
      await page
        .getByTestId('combat-turn-bar')
        .getByRole('button', { name: 'Map', exact: true })
        .click({ timeout: 120_000 });
      const sheet = page.locator('#tactical-map-sheet');
      const close = (await sheet.getByRole('button', { name: 'Close map' }).boundingBox())!;
      const legend = (await sheet.getByRole('list', { name: 'Board legend' }).boundingBox())!;
      const seen = JSON.stringify({ close, legend });
      expect(legend.x, seen).toBeGreaterThanOrEqual(close.x + close.width);
      expect(legend.x + legend.width, seen).toBeLessThanOrEqual(width);
    });

    test('the AI-voice note does not come by itself, in a fight or after it', async ({ page }) => {
      test.setTimeout(180_000);
      await stubFight(page);
      await open(page, 'issue-1973-fight-layout.html?note=true');
      await expect(page.getByTestId('combat-turn-bar')).toBeVisible({ timeout: 120_000 });
      await expect(
        page.getByRole('button', { name: 'Listen to this message' }).last(),
      ).toBeVisible();
      await expect(page.getByText(note)).toHaveCount(0);
      await page.evaluate(() => window.dispatchEvent(new Event('fixture-fight-over')));
      await expect(page.getByTestId('combat-turn-bar')).toHaveCount(0);
      await expect(page.getByText(note)).toHaveCount(0);
    });

    test('Listen in a fight shows the AI-voice note before any voice', async ({ page }) => {
      test.setTimeout(180_000);
      await stubFight(page);
      await open(page, 'issue-1973-fight-layout.html?note=true');
      await expect(page.getByTestId('combat-turn-bar')).toBeVisible({ timeout: 120_000 });
      await expect(page.getByText(note)).toHaveCount(0);
      // The note is the player's consent to the download.
      await page.getByRole('button', { name: 'Listen to this message' }).last().click();
      await expect(page.getByText(note)).toBeVisible();
    });

    test('the AI-voice note does not cover the opening', async ({ page }) => {
      test.setTimeout(180_000);
      await noServer(page);
      await open(page, 'issue-1973-fight-layout.html?mode=explore&opening=true&note=true');
      await expect(page.locator('.chat-composer')).toBeVisible({ timeout: 120_000 });
      await expect(page.getByTestId('story-box')).toBeVisible();
      await expect(page.getByText(note)).toHaveCount(0);
    });

    test('out of a fight the AI-voice note is short and inside the screen', async ({ page }) => {
      test.setTimeout(180_000);
      await noServer(page);
      await open(page, 'issue-1973-fight-layout.html?mode=explore&note=true');
      await page
        .getByRole('button', { name: 'Listen to this message' })
        .last()
        .click({ timeout: 120_000 });
      const alert = page.getByRole('alert').filter({ hasText: note });
      await expect(alert).toBeVisible({ timeout: 120_000 });
      await expect(alert).toContainText('downloads about 90 MB. It stays on this device.');
      const box = (await alert.boundingBox())!;
      expect(box.x + box.width, JSON.stringify(box)).toBeLessThanOrEqual(width);
      expect(box.height, JSON.stringify(box)).toBeLessThanOrEqual(110);
      for (const name of ['OK', 'Not now']) {
        const button = (await alert.getByRole('button', { name, exact: true }).boundingBox())!;
        // The browser gives 43.99998 for a box of 44 px that starts between two pixels.
        expect(Math.round(button.height * 100) / 100).toBeGreaterThanOrEqual(44);
      }
      await alert.getByRole('button', { name: 'OK', exact: true }).tap();
      await expect(alert).toHaveCount(0);
    });
  });
}
