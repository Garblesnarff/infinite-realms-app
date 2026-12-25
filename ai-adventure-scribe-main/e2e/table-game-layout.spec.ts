import { expect, test } from '@playwright/test';

import config from '../playwright.config';

import type { Page } from '@playwright/test';

const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

/**
 * Waits for the app's web-font stylesheet (the fixture links it as index.html does) and for the
 * fonts to load, then FAILS with a clear message if the app font is not active. With no network
 * the fallback font would come back and a header height would be a false number.
 */
async function waitForAppFonts(page: Page): Promise<void> {
  const active = await page.evaluate(async () => {
    const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].filter(
      (link) => link.href.includes('fonts.googleapis.com'),
    );
    await Promise.all(
      links.map(
        (link) =>
          new Promise<void>((resolve) => {
            if (link.sheet) return resolve();
            link.addEventListener('load', () => resolve(), { once: true });
            link.addEventListener('error', () => resolve(), { once: true });
          }),
      ),
    );
    const loaded = await document.fonts.load('16px "DM Sans"');
    await document.fonts.ready;
    return {
      links: links.length,
      loaded: loaded.length,
      ok: document.fonts.check('16px "DM Sans"'),
    };
  });
  expect(
    active.links > 0 && active.loaded > 0 && active.ok,
    `The app font (DM Sans) is not active (${JSON.stringify(active)}): the font stylesheet did not load, so this machine would measure the fallback font. Check the network to fonts.googleapis.com.`,
  ).toBe(true);
}

// The fixture mounts the full game screen; on this VM's load the mount takes
// ~45 s per test, so the config's 60 s test timeout is too tight (two tests
// timed out at 60 s in the baseline run). 180 s lets the mount finish; the
// 10 s expect timeouts are unchanged.
test.beforeEach(() => {
  test.setTimeout(180_000);
});
async function stubSession(page: Page): Promise<void> {
  await page.route('**/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/messages'))
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: '{"messages":[],"total":0}',
      });
    if (path.endsWith('/legal-actions'))
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          actorId: 'hero',
          actions: [
            {
              type: 'attack',
              label: 'Attack with Quarterstaff',
              weaponId: 'quarterstaff',
              targetIds: ['foe'],
            },
            { type: 'dodge', label: 'Dodge' },
            { type: 'end_turn', label: 'End turn' },
          ],
        }),
      });
    if (path.endsWith('/tactical-map'))
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"map":null}' });
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
  });
}

// The story box gets a share of the viewport, and the page never scrolls (the table is 100dvh).
const screens = [
  { width: 1440, height: 900, share: 0.55 },
  { width: 1280, height: 800, share: 0.55 },
  { width: 390, height: 844, share: 0.4 },
];
for (const { width, height, share } of screens) {
  test(`the Table game screen fits ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await stubSession(page);
    await page.goto(new URL('/e2e/table-game-layout.html', layoutUrl).toString());
    await expect(page.getByTestId('story-box')).toBeVisible();
    await expect(page.getByText('The ledge comes into view.')).toBeVisible();
    const story = await page.getByTestId('story-box').boundingBox();
    expect(story!.height).toBeGreaterThanOrEqual(height * share);
    expect(
      await page.evaluate(() => document.scrollingElement!.scrollHeight <= window.innerHeight),
    ).toBe(true);
    const plaque = page.getByTestId('table-screen-header');
    // Heading role skips the hidden non-table header, so this counts what a player sees.
    await expect(plaque.getByRole('heading', { name: /abyssal descent/i })).toHaveCount(1);
    await expect(plaque.getByText(/Chapter 1/)).toHaveCount(0);
    await expect(page.getByText(/coming soon/i)).toHaveCount(0);
    const geometry = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      width: document.documentElement.scrollWidth,
      canvases: document.querySelectorAll('canvas').length,
    }));
    expect(geometry.width).toBeLessThanOrEqual(geometry.viewport);
    expect(geometry.canvases).toBeLessThanOrEqual(1);
    const ratios = await page.evaluate(() => {
      const values = getComputedStyle(document.body);
      const luminance = (hex: string): number => {
        const channels = hex
          .trim()
          .slice(1)
          .match(/../g)!
          .map((part) => parseInt(part, 16) / 255)
          .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
        return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
      };
      const contrast = (light: string, dark: string): number =>
        (luminance(values.getPropertyValue(light)) + 0.05) /
        (luminance(values.getPropertyValue(dark)) + 0.05);
      return {
        parchment: contrast('--ir-parchment-2', '--ir-ink'),
        brass: contrast('--ir-brass-2', '--ir-brass-ink'),
      };
    });
    expect(ratios.parchment).toBeGreaterThanOrEqual(7);
    expect(ratios.brass).toBeGreaterThanOrEqual(7);
    const sceneInfo = await page.getByLabel('Table controls').boundingBox();
    expect(sceneInfo!.width).toBeGreaterThanOrEqual(44);
    expect(sceneInfo!.height).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: test.info().outputPath('screen.png'), animations: 'disabled' });
  });
}

for (const width of [1280, 390]) {
  test(`the Table check card fits ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await stubSession(page);
    await page.goto(new URL('/e2e/table-game-layout.html?roll=true', layoutUrl).toString());
    const card = page.getByTestId('dice-roll-request');
    await expect(card).toBeVisible();
    await expect(card.getByRole('switch', { name: /show target numbers/i })).toBeVisible();
    // The tray opens with a 320 ms ir-tray-open animation that starts at scaleY(0.35). Measure the
    // settled card, not a frame of the animation.
    await page.evaluate(() =>
      Promise.allSettled(
        document
          .getAnimations()
          .filter((animation) => (animation as CSSAnimation).animationName === 'ir-tray-open')
          // A cancelled animation rejects `finished`; a cancelled tray is a settled one.
          .map((animation) => animation.finished.catch(() => undefined)),
      ),
    );
    for (const target of [
      card.getByRole('switch', { name: /show target numbers/i }),
      card.getByRole('button', { name: /roll .* for/i }),
      card.getByRole('button', { name: /enable advantage/i }),
      card.getByRole('button', { name: /enter my own roll/i }),
    ]) {
      const box = await target.boundingBox();
      expect(box!.width).toBeGreaterThanOrEqual(44);
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }
    const bodyInk = await card
      .getByText('Strength (Athletics)')
      .evaluate((element) => getComputedStyle(element).color);
    expect(bodyInk).toBe('rgb(42, 26, 12)');
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
    expect(await page.locator('canvas').count()).toBeLessThanOrEqual(1);
    await page.screenshot({ path: test.info().outputPath('screen.png'), animations: 'disabled' });
  });
}

for (const { width, height } of [
  { width: 390, height: 844 },
  { width: 1280, height: 720 },
]) {
  test(`the Explore board keeps pending roll controls reachable at ${width}×${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await stubSession(page);
    const place = 'The Observatory Beyond the Shattered Bridge of the Northern Reach';
    const url = new URL('/e2e/table-game-layout.html', layoutUrl);
    url.search = new URLSearchParams({ roll: 'true', party: 'true', place }).toString();
    await page.goto(url.toString());

    const card = page.getByTestId('dice-roll-request');
    const roll = card.getByRole('button', { name: /^roll .* for strength \(athletics\)$/i });
    await expect(roll).toBeVisible();
    for (const control of [
      card.getByRole('switch', { name: /^Show target numbers: (On|Off)$/ }),
      card.getByRole('button', { name: /^enable advantage$/i }),
      card.getByRole('button', { name: /^enable disadvantage$/i }),
      card.getByRole('button', {
        name: 'Enter my own roll: roll physical dice and enter result manually',
      }),
      card.getByRole('button', { name: 'Dismiss roll request' }),
      roll,
    ]) {
      await control.click({ trial: true });
    }

    const header = page.getByTestId('table-screen-header');
    await expect(header.getByText('The Scholar', { exact: true })).toBeVisible();
    await expect(header.getByText('Mira Stone', { exact: true })).toBeVisible();
    await expect(header.getByText('Tamsin Reed', { exact: true })).toBeVisible();
    await expect(header.getByText(place, { exact: true })).toBeVisible();
    await expect(page.locator('rect[filter="url(#ir-woodgrain)"]')).toHaveCount(
      width >= 1280 ? 1 : 0,
    );

    if (width === 1280) {
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const story = await page.getByTestId('story-box').evaluate((element) => element.clientHeight);
      expect(story).toBeGreaterThanOrEqual(height * 0.55);
      const plaque = header.getByText(place, { exact: true });
      expect(
        await plaque.evaluate((element) => {
          const text = document.createRange();
          text.selectNodeContents(element);
          const bounds = text.getBoundingClientRect();
          const panel = element.closest('section, button')?.getBoundingClientRect();
          return !!panel && bounds.right <= panel.right && bounds.bottom <= panel.bottom;
        }),
      ).toBe(true);
      expect(
        await header.locator('.ir-ts-panel--right').evaluate((panel) =>
          [...panel.querySelectorAll('.ir-ts-party-member')].every((row) => {
            const bounds = row.getBoundingClientRect();
            const backing = panel.getBoundingClientRect();
            return bounds.top >= backing.top && bounds.bottom <= backing.bottom;
          }),
        ),
      ).toBe(true);
      console.log(`Story height at ${width}×${height}: ${story}px`);
    }
    await page.screenshot({ path: test.info().outputPath('screen.png'), animations: 'disabled' });
  });
}

test('the check card hides the target until the player turns it on', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.addInitScript(() => localStorage.setItem('ui:showTargetNumbers:v1', 'off'));
  await stubSession(page);
  await page.goto(new URL('/e2e/table-game-layout.html?roll=true', layoutUrl).toString());
  const card = page.getByTestId('dice-roll-request');
  await expect(card.getByText('DC hidden · the DM knows the number')).toBeVisible();
  await expect(card.getByText('DC 12')).toHaveCount(0);
  await card.getByRole('switch', { name: /show target numbers/i }).click();
  await expect(card.getByText('DC 12')).toBeVisible();
});

for (const mode of ['explore', 'combat'] as const) {
  for (const width of [1280, 390]) {
    test(`Table shell ${mode} at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await stubSession(page);
      await page.goto(
        new URL(
          `/e2e/table-game-layout.html${mode === 'combat' ? '?combat=true' : ''}`,
          layoutUrl,
        ).toString(),
      );
      const header = page.getByTestId('table-screen-header');
      const character = page.getByRole('region', { name: 'Character summary' });
      const story = page.getByTestId('story-box');
      await expect(header).toBeVisible();
      await expect(character).toBeVisible();
      await expect(story).toBeVisible();
      await expect(page.getByTestId('engine-line').first()).toBeAttached();
      const colors = await page.evaluate(() => {
        const luminance = (color: string): number => {
          const values = (color.match(/\d+(?:\.\d+)?/g) ?? [])
            .slice(0, 3)
            .map((channel) => Number(channel) / 255)
            .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
          return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722;
        };
        const ratio = (foreground: string, background: string): number => {
          const [a, b] = [luminance(foreground), luminance(background)].sort((x, y) => y - x);
          return (a + 0.05) / (b + 0.05);
        };
        const composer = document.querySelector('.chat-composer')!;
        const input = composer.querySelector('textarea')!;
        const ledger = document.querySelector('[data-testid="engine-line"] > button')!;
        const label = ledger.querySelector('span:nth-child(2)')!;
        const seal = ledger.querySelector(
          '[data-testid="engine-roll-seal"], [data-testid="engine-line-pill"]',
        )!;
        const detail = ledger.querySelector('span.text-muted-foreground')!;
        const voice = document.querySelector('.ir-tts')!;
        const system = document.querySelector(
          '[aria-label="System message"] .text-muted-foreground',
        )!;
        const summary = document.querySelector('.ir-combat-summary')!;
        const summaryTitle = Array.from(summary.querySelectorAll('span')).find(
          (element) => element.textContent === 'Combat Summary',
        )!;
        const swatch = document.createElement('div');
        swatch.style.backgroundColor = 'var(--ir-parchment-2)';
        document.body.appendChild(swatch);
        const parchment = getComputedStyle(swatch).backgroundColor;
        swatch.remove();
        // #1937 paints the composer as a parchment gradient from 1280 px (ir-table-screen.css,
        // "6. The composer"), so its background-color is transparent there. Measure the text
        // against every opaque surface: the background colour and each gradient stop.
        const surfaces = (element: Element): string[] => {
          const style = getComputedStyle(element);
          return [
            style.backgroundColor,
            ...(style.backgroundImage.match(/rgba?\([^)]*\)/g) ?? []),
          ].filter((color) => !/^rgba\([^)]*,\s*0\)$/.test(color));
        };
        const composerSurfaces = surfaces(composer);
        // A stop in a colour form the rgb() reader does not parse would be skipped, so fail
        // instead of measuring fewer surfaces.
        const unreadStop = /(oklch|oklab|lch|lab|hsla?|hwb|color|color-mix)\(/.test(
          getComputedStyle(composer).backgroundImage,
        );
        return {
          composer:
            composerSurfaces.length && !unreadStop
              ? Math.min(
                  ...composerSurfaces.map((surface) =>
                    ratio(getComputedStyle(input).color, surface),
                  ),
                )
              : 0,
          ledger: ratio(getComputedStyle(label).color, getComputedStyle(ledger).backgroundColor),
          seal: ratio(getComputedStyle(seal).color, getComputedStyle(seal).backgroundColor),
          detail: ratio(getComputedStyle(detail).color, getComputedStyle(ledger).backgroundColor),
          voice: ratio(getComputedStyle(voice).color, getComputedStyle(voice).backgroundColor),
          system: ratio(getComputedStyle(system).color, parchment),
          summary: ratio(
            getComputedStyle(summaryTitle).color,
            getComputedStyle(summary).backgroundColor,
          ),
        };
      });
      expect(colors.composer).toBeGreaterThanOrEqual(7);
      expect(colors.ledger).toBeGreaterThanOrEqual(7);
      expect(colors.seal).toBeGreaterThanOrEqual(7);
      expect(colors.detail).toBeGreaterThanOrEqual(7);
      expect(colors.voice).toBeGreaterThanOrEqual(7);
      expect(colors.system).toBeGreaterThanOrEqual(7);
      expect(colors.summary).toBeGreaterThanOrEqual(7);
      await expect(page.getByText('The Scholar').first()).toBeVisible();
      await expect(header.locator('section').first().getByRole('heading')).toHaveText(
        /Abyssal Descent/i,
      );
      await expect(page.getByRole('button', { name: 'Hide Campaign' })).not.toBeVisible();
      if (mode === 'combat') {
        await expect(header.getByText('Captain Reeves · wounded')).toBeVisible();
        await expect(header.getByTestId('combat-turn-pip')).toHaveCount(2);
        await expect(header.getByTestId('combat-turn-text')).toHaveText('Your turn');
        await expect(header.getByTestId('combat-turn-sub')).toHaveText('Round 1 · Turn 1 of 2');
        await expect(header.getByTestId('combat-turn-next')).toHaveText('Next: Captain Reeves.');
      } else {
        await expect(header.getByText('Exploring')).toBeVisible();
        await expect(page.getByTestId('table-turn-slot')).toBeEmpty();
      }
      const boxes = await Promise.all([character.boundingBox(), story.boundingBox()]);
      expect(boxes[0]).not.toBeNull();
      expect(boxes[1]).not.toBeNull();
      if (width === 1280) {
        const right = await page.getByTestId('table-roll-column').boundingBox();
        expect(right).not.toBeNull();
        expect(boxes[0]!.x + boxes[0]!.width).toBeLessThanOrEqual(boxes[1]!.x);
        expect(boxes[1]!.x + boxes[1]!.width).toBeLessThanOrEqual(right!.x);
      } else {
        await expect(page.getByTestId('table-phone-tiles')).toBeVisible();
        expect(boxes[0]!.y + boxes[0]!.height).toBeLessThanOrEqual(boxes[1]!.y);
        await expect(character.getByRole('button', { name: /The Scholar/ })).toHaveAttribute(
          'aria-expanded',
          'false',
        );
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      ).toBe(true);
      expect(await page.locator('canvas').count()).toBeLessThanOrEqual(1);
      await page.screenshot({ path: test.info().outputPath('shell.png'), animations: 'disabled' });
      await page.getByLabel('Table controls').click();
      await page.getByRole('button', { name: 'Hide Campaign' }).click();
      await expect(character).not.toBeVisible();
      await page.getByRole('button', { name: 'Show Campaign' }).click();
      await expect(character).toBeVisible();
      await page.getByLabel('Table controls').click();
      await page.getByRole('button', { name: 'Memory', exact: true }).click();
      await expect(page.getByRole('tablist')).toHaveCount(1);
      await expect(page.getByRole('tab', { name: /Memory/i })).toHaveAttribute(
        'data-state',
        'active',
      );
      await page.getByRole('tab', { name: 'Sheet' }).click();
      await expect(page.getByRole('tab', { name: 'Sheet' })).toHaveAttribute(
        'data-state',
        'active',
      );
      await page.getByRole('button', { name: 'Memory', exact: true }).click();
      await expect(page.getByRole('tab', { name: /Memory/i })).toHaveAttribute(
        'data-state',
        'active',
      );
    });
  }
}

test('changing looks keeps the pending roll mounted', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await stubSession(page);
  await page.goto(new URL('/e2e/table-game-layout.html?roll=true', layoutUrl).toString());
  const card = page.getByTestId('dice-roll-request');
  await expect(card).toBeVisible();
  await card.evaluate((element) => {
    (window as unknown as { originalRoll: Element }).originalRoll = element;
  });
  await page.evaluate(() => document.body.classList.remove('ir-table-look'));
  await expect(card).toBeVisible();
  expect(
    await card.evaluate(
      (element) => element === (window as unknown as { originalRoll: Element }).originalRoll,
    ),
  ).toBe(true);
  await page.evaluate(() => document.body.classList.add('ir-table-look'));
  await expect(card).toBeVisible();
  expect(
    await card.evaluate(
      (element) => element === (window as unknown as { originalRoll: Element }).originalRoll,
    ),
  ).toBe(true);
});

test('a large encounter leaves the phone story and composer reachable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await stubSession(page);
  await page.goto(
    new URL('/e2e/table-game-layout.html?combat=true&many=true', layoutUrl).toString(),
  );
  const header = page.getByTestId('table-screen-header');
  await expect(header.getByText('Long-named opponent 12 · wounded')).toBeAttached();
  await waitForAppFonts(page);
  expect((await header.boundingBox())!.height).toBeLessThan(320);
  const story = page.getByTestId('story-box');
  const composer = page.locator('.chat-composer textarea');
  await expect(story).toBeVisible();
  await expect(composer).toBeVisible();
  expect((await story.boundingBox())!.height).toBeGreaterThan(40);
  const inputBox = (await composer.boundingBox())!;
  expect(inputBox.y + inputBox.height).toBeLessThanOrEqual(900);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
});

// The build line's copy button has a 44px hit box (ir-hit-slop, ::before) at its bottom-right
// corner. That box must not cover the composer's Send button, or a tap meant for Send copies the
// build instead.
function rectsIntersect(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

for (const [width, height] of [
  [1280, 800],
  [390, 844],
] as const) {
  test(`the build line hit box does not cover Send at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await stubSession(page);
    await page.goto(new URL('/e2e/table-game-layout.html', layoutUrl).toString());
    await expect(page.getByTestId('story-box')).toBeVisible();
    const composer = page.getByLabel('Describe what your character would like to do');
    // Send is disabled until there is text, and a disabled button takes no pointer events, so type first.
    await composer.fill('I climb carefully.');
    const sendButton = page.getByRole('button', { name: 'Send message' });
    await expect(sendButton).toBeEnabled();
    const build = page.getByTestId('build-session-status');
    const buildBox = await build.boundingBox();
    const sendBox = await sendButton.boundingBox();
    expect(buildBox && sendBox).toBeTruthy();
    const hitBefore = await build.evaluate((el) => getComputedStyle(el, '::before').width);
    expect(hitBefore).toBe('44px');
    const hit = {
      x: buildBox!.x + buildBox!.width - 44,
      y: buildBox!.y + buildBox!.height - 44,
      width: 44,
      height: 44,
    };
    expect(rectsIntersect(hit, sendBox!)).toBe(false);
    const topAtSend = await page.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label'),
      { x: sendBox!.x + sendBox!.width / 2, y: sendBox!.y + sendBox!.height / 2 },
    );
    expect(topAtSend).toBe('Send message');

    await sendButton.click();
    await expect(composer).toHaveValue('');
  });
}

// #2132: the newest DM reply is read from its first line, is never folded or cut, and the panel
// is never blank. `?long=true` gives a reply of about 1,400 characters with four lettered
// options; `window.arriveDmReply()` makes a second one arrive.
for (const size of [
  { width: 1920, height: 959 },
  { width: 1280, height: 720 },
]) {
  test.describe(`story column at ${size.width}x${size.height}`, () => {
    test.use({ viewport: size });

    const replies = (page: Page) => page.getByRole('article', { name: 'Dungeon Master message' });

    async function open(page: Page): Promise<void> {
      await stubSession(page);
      await page.goto(`${layoutUrl}/e2e/table-game-layout.html?long=true`);
      await expect(replies(page).last()).toContainText('FIRSTLINE-ONE', { timeout: 150_000 });
      await waitForAppFonts(page);
    }

    async function arrive(page: Page): Promise<void> {
      await page.evaluate(() =>
        (window as unknown as { arriveDmReply: () => Promise<void> }).arriveDmReply(),
      );
      await expect(replies(page).last()).toContainText('FIRSTLINE-TWO');
    }

    /** Where the newest reply's first line sits against the story log. */
    const firstLine = (page: Page) =>
      replies(page)
        .last()
        .evaluate((article) => {
          const log = article.closest('[role="log"]')!.getBoundingClientRect();
          const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
          let node = walker.nextNode();
          while (node && !node.textContent!.includes('FIRSTLINE')) node = walker.nextNode();
          const range = document.createRange();
          range.selectNodeContents(node!);
          const line = range.getClientRects()[0];
          return { belowTop: line.top - log.top, aboveBottom: log.bottom - line.bottom };
        });

    async function expectFirstLineInView(page: Page): Promise<void> {
      await expect(async () => {
        const line = await firstLine(page);
        expect(
          line.belowTop,
          JSON.stringify(line) +
            (await page
              .getByRole('log')
              .evaluate(
                (l) => ' st=' + l.scrollTop + ' sh=' + l.scrollHeight + ' ch=' + l.clientHeight,
              )),
        ).toBeGreaterThanOrEqual(0);
        expect(line.aboveBottom, JSON.stringify(line)).toBeGreaterThanOrEqual(0);
      }).toPass({ timeout: 10_000 });
    }

    test('a reply lands on its first line, and so does the next one', async ({ page }) => {
      await open(page);
      await expectFirstLineInView(page);
      await arrive(page);
      await expectFirstLineInView(page);
      // Options load late and grow the stream; the view must not move off the first line.
      await expect(page.getByRole('button', { name: /Listen first/ }).last()).toBeVisible({
        timeout: 20_000,
      });
      await expectFirstLineInView(page);
    });

    test('the newest reply is not folded, and the older one is', async ({ page }) => {
      await open(page);
      await expect(replies(page).last().getByRole('button', { name: 'Read more' })).toHaveCount(0);
      await expect(replies(page).last().locator('.clamp-fade')).toHaveCount(0);
      await arrive(page);
      await expect(replies(page).last().getByRole('button', { name: 'Read more' })).toHaveCount(0);
      await expect(replies(page).last().locator('.clamp-fade')).toHaveCount(0);
      await expect(
        replies(page)
          .filter({ hasText: 'FIRSTLINE-ONE' })
          .getByRole('button', { name: 'Read more' }),
      ).toHaveCount(1);
    });

    test('the text is not wiped in, so no line is cut and no page is blank', async ({ page }) => {
      await open(page);
      await arrive(page);
      const narrative = replies(page).last().locator('.dm-narrative');
      expect(await narrative.evaluate((node) => getComputedStyle(node).clipPath)).toBe('none');
    });

    test('one column scrolls, to the end of the reply and each option', async ({ page }) => {
      await open(page);
      await arrive(page);
      const option = page.getByRole('button', { name: /Listen first/ }).last();
      await expect(option).toBeVisible({ timeout: 20_000 });
      const nested = await page
        .getByRole('log')
        .evaluate(
          (log) =>
            [...log.querySelectorAll('*')].filter(
              (node) =>
                ['auto', 'scroll'].includes(getComputedStyle(node).overflowY) &&
                node.scrollHeight > node.clientHeight,
            ).length,
        );
      expect(nested).toBe(0);
      // No scripted scrolling: the player follows the mark down to the end, then wheels back up.
      // Every choice is wholly inside the log at some step (with the voice notice up, the three
      // are taller than the log together).
      const names = [/Open the door/, /Listen first/, /Search the water/];
      const seen = new Set<number>();
      const lookForChoices = async (): Promise<void> => {
        for (const [index, name] of names.entries()) {
          const whole = await page
            .getByRole('button', { name })
            .last()
            .evaluate((node) => {
              const log = node.closest('[role="log"]')!.getBoundingClientRect();
              const box = node.getBoundingClientRect();
              return (
                box.top >= log.top - 1 &&
                box.bottom <= log.bottom + 1 &&
                node.scrollHeight - node.clientHeight < 2
              );
            });
          if (whole) seen.add(index);
        }
      };
      const more = page.getByRole('button', { name: 'More below ↓' });
      await expect(more).toBeVisible();
      for (let step = 0; step < 20 && (await more.isVisible()); step += 1) {
        await more.click();
        await page.waitForTimeout(700);
        await lookForChoices();
      }
      await expect(more).toHaveCount(0);
      await expect(page.getByRole('button', { name: names[2] }).last()).toBeInViewport({
        ratio: 1,
      });
      await page.getByRole('log').hover();
      for (let step = 0; step < 6; step += 1) {
        await page.mouse.wheel(0, -60);
        await page.waitForTimeout(700);
        await lookForChoices();
      }
      expect([...seen].sort()).toEqual([0, 1, 2]);
    });

    // #2132, Hark's retest of 12-24: a reply that comes with another row.
    const row = (id: string, speaker_type: string, message: string, context = {}) => ({
      id,
      speaker_type,
      message,
      timestamp: '2026-11-05T01:00:00.000Z',
      sequence_number: 0,
      context,
    });
    let sequence = 100;
    const arriveRow = async (page: Page, next: ReturnType<typeof row>): Promise<void> => {
      sequence += 1;
      await page.evaluate(
        (rows) =>
          (window as unknown as { arriveRows: (rows: unknown[]) => Promise<void> }).arriveRows(
            rows,
          ),
        [{ ...next, sequence_number: sequence }],
      );
      await page.waitForTimeout(400);
    };
    const LONG =
      `\n\n${'The lantern throws a long yellow light across the flooded hall, and every step sends slow rings over the black water. '.repeat(4)}`.repeat(
        7,
      ) +
      '\n\n' +
      'A. **Open the door**, and keep the lantern high.\nB. **Listen first**, with an ear to the wood.';

    test('a roll reveals its reply on the first line after the player read down', async ({
      page,
    }) => {
      const rollRequests = [{ type: 'check', formula: '1d20+2', purpose: 'Perception', dc: 10 }];
      await open(page);
      await page.getByRole('log').hover();
      await page.mouse.wheel(0, -200);
      await page.waitForTimeout(400);
      await arriveRow(page, row('roll-1', 'dm', `FIRSTLINE-ROLL a key. ${LONG}`, { rollRequests }));
      await arriveRow(
        page,
        row('roll-2', 'player', 'Perception: 16 success', { intent: 'dice_roll' }),
      );
      await expect(replies(page).last()).toContainText('FIRSTLINE-ROLL');
      await expectFirstLineInView(page);
      await expect(page.getByText('New message ↓')).toHaveCount(0);
    });

    test('an engine line saved as a DM row leaves the reply as the newest', async ({ page }) => {
      await open(page);
      await arriveRow(page, row('exam-1', 'dm', `FIRSTLINE-EXAMINE dust. ${LONG}`));
      await arriveRow(
        page,
        row('exam-2', 'dm', '⚙️ Engine: You rolled 14 + 2 = 16 vs DC 12 — SUCCESS.'),
      );
      await expectFirstLineInView(page);
      await expect(replies(page).last().getByRole('button', { name: 'Read more' })).toHaveCount(0);
    });

    test('the drop cap stands clear of the first line', async ({ page }) => {
      await open(page);
      const gap = await replies(page)
        .last()
        .locator('.dm-narrative')
        .evaluate((node) => {
          const text = document.createTreeWalker(node, NodeFilter.SHOW_TEXT).nextNode()!;
          const range = document.createRange();
          range.setStart(text, 1);
          range.setEnd(text, 2);
          const style = getComputedStyle(node, '::first-letter');
          const context = document.createElement('canvas').getContext('2d')!;
          context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          const ink = context.measureText(text.textContent![0]).actualBoundingBoxRight;
          return range.getBoundingClientRect().left - node.getBoundingClientRect().left - ink;
        });
      expect(gap).toBeGreaterThan(2);
    });

    test('an engine line after the reply leaves its first line in view', async ({ page }) => {
      await open(page);
      await arrive(page);
      await expectFirstLineInView(page);
      await page.evaluate(() =>
        (window as unknown as { arriveEngineLine: () => Promise<void> }).arriveEngineLine(),
      );
      await expect(page.getByRole('log')).toContainText('Initiative is rolled');
      await page.waitForTimeout(1_000);
      await expectFirstLineInView(page);
    });
  });
}
