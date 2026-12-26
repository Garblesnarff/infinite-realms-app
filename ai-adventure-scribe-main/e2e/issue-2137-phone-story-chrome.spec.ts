import { expect, test } from '@playwright/test';

import config from '../playwright.config';
import { stubFight } from './issue-1973-fight-wire';

import type { Page } from '@playwright/test';

/**
 * #2137 (phone walk for the beta gate): on a phone the place name in the header read "O…", and
 * the timeline's dots were 44 px discs over the date line and "Illustrate this scene".
 */
const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

// A phone's pointer: the 44 px tap box around a dot exists only there (ir-overhaul.css).
test.use({ hasTouch: true, isMobile: true });

async function openStory(
  page: Page,
  fight: boolean,
  query = '?place=Old+Toll+Bridge',
): Promise<void> {
  if (fight) await stubFight(page);
  else
    await page.route('**/v1/**', (route) =>
      route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }),
    );
  await page.goto(new URL(`/e2e/issue-1973-fight-layout.html${query}`, layoutUrl).toString());
  await expect(page.locator('.timeline-dot').first()).toBeAttached({ timeout: 120_000 });
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

for (const { width, height } of [
  { width: 390, height: 844 },
  { width: 360, height: 740 },
]) {
  for (const { fight, name } of [
    { fight: false, name: 'Old Toll Bridge' },
    { fight: true, name: 'The Pact-Bound' },
  ]) {
    test(`the plaque shows the whole name "${name}" at ${width}x${height}`, async ({ page }) => {
      test.setTimeout(180_000);
      await page.setViewportSize({ width, height });
      await openStory(page, fight);
      const place = page.locator('.ir-ts-place');
      await expect(place).toHaveText(name);
      const seen = await place.evaluate((el) => {
        const text = document.createRange();
        text.selectNodeContents(el);
        const words = text.getBoundingClientRect();
        const panel = el.parentElement!.getBoundingClientRect();
        return {
          textWidth: el.scrollWidth,
          boxWidth: el.clientWidth,
          textHeight: el.scrollHeight,
          boxHeight: el.clientHeight,
          inPanel:
            words.left >= panel.left &&
            words.right <= panel.right &&
            words.top >= panel.top &&
            words.bottom <= panel.bottom + 1,
        };
      });
      const text = JSON.stringify(seen);
      expect(seen.textWidth, text).toBeLessThanOrEqual(seen.boxWidth);
      expect(seen.textHeight, text).toBeLessThanOrEqual(seen.boxHeight + 1);
      expect(seen.inPanel, text).toBe(true);
    });
  }

  // #2357: the name comes a moment after the page. Its row is there before it, so nothing jumps.
  // A name of two lines still needs one more line: that room is not kept under every short name.
  test(`the story keeps its place when the place name arrives at ${width}x${height}`, async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height });
    const storyTop = () =>
      page.getByTestId('story-box').evaluate((el) => el.getBoundingClientRect().top);
    await openStory(page, false, '');
    await expect(page.locator('.ir-ts-place')).toHaveCount(0);
    const before = await storyTop();
    await openStory(page, false, '?place=Hodinov');
    await expect(page.locator('.ir-ts-place')).toHaveText('Hodinov');
    // Main moved it by 13 px. The fixture has no map button, so its plaque ends 3 px lower.
    expect(Math.abs((await storyTop()) - before)).toBeLessThan(4);
  });

  test(`the timeline dots cover no text and no control of the story at ${width}x${height}`, async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height });
    await openStory(page, false);
    const seen = await page.evaluate(() => {
      const rect = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, width: r.width, height: r.height };
      };
      const page_ = document.querySelector('.chat-scroll')!;
      // Every line of text and every control of the messages, scrolled away or not: the dots
      // stay in place while the messages scroll under them, so only the sides count.
      const words = document.createTreeWalker(page_, NodeFilter.SHOW_TEXT);
      let textRight = 0;
      while (words.nextNode()) {
        const node = words.currentNode;
        if (!node.textContent?.trim() || node.parentElement?.closest('.timeline-rail, .sr-only'))
          continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        textRight = Math.max(textRight, range.getBoundingClientRect().right);
      }
      const controls = [...page_.querySelectorAll('button')].filter(
        (button) => !button.closest('.timeline-rail'),
      );
      const tapBox = (dot: Element) => {
        const box = getComputedStyle(dot, '::before');
        return { width: parseFloat(box.width), height: parseFloat(box.height) };
      };
      return {
        dots: [...document.querySelectorAll('.timeline-dot')].map((dot) => ({
          ...rect(dot),
          tap: tapBox(dot),
        })),
        textRight,
        controlRight: Math.max(...controls.map((button) => rect(button).right)),
        illustrate: controls.filter((b) => /Illustrate this scene/.test(b.textContent ?? ''))
          .length,
        pageRight: rect(page_).right,
      };
    });
    const text = JSON.stringify(seen);
    expect(seen.dots.length, text).toBeGreaterThan(0);
    expect(seen.illustrate, text).toBeGreaterThan(0);
    for (const dot of seen.dots) {
      expect(dot.width, text).toBeLessThan(20);
      expect(dot.tap.width, text).toBeGreaterThanOrEqual(44);
      expect(dot.tap.height, text).toBeGreaterThanOrEqual(44);
      const centre = (dot.left + dot.right) / 2;
      expect(dot.left, text).toBeGreaterThanOrEqual(seen.textRight);
      // Not the tap box either: a tap on Illustrate never lands on a dot.
      expect(centre - dot.tap.width / 2, text).toBeGreaterThanOrEqual(seen.controlRight);
      expect(centre + dot.tap.width / 2, text).toBeLessThanOrEqual(seen.pageRight);
    }
  });
}
