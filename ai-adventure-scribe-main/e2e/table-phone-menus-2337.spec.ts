import { expect, test } from '@playwright/test';

import config from '../playwright.config';
import { stubFight } from './issue-1973-fight-wire';

import type { Locator, Page } from '@playwright/test';

/**
 * #2337 (phone audit): the first rows of a long fight menu were above the screen with no way to
 * them, Send was below the edge with the keyboard open, and an empty bar was as gold as a full one.
 */
const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

const SPELLS = ['Eldritch Blast', 'Hex', 'Cure Wounds', 'Healing Word', 'Witch Bolt', 'Bane'];
/** A caster's list: one row for each spell and target, as the server sends it. */
const longList = [
  ...Array.from({ length: 24 }, (_, index) => ({
    type: 'attack',
    label: `Attack with weapon ${index + 1}`,
    weaponId: `weapon-${index + 1}`,
    targetIds: ['gaunt-1'],
  })),
  ...SPELLS.flatMap((name) =>
    ['gaunt-1', 'gaunt-2', 'hero'].map((target) => ({
      type: 'spell',
      label: `Cast ${name}`,
      spellId: name.toLowerCase().replace(/ /g, '-'),
      slotLevel: 1,
      targetIds: [target],
    })),
  ),
  ...Array.from({ length: 24 }, (_, index) => ({
    type: 'use_item',
    label: `Drink potion ${index + 1}`,
    itemId: `potion-${index + 1}`,
  })),
  { type: 'end_turn', label: 'End turn' },
];
const shortList = [
  { type: 'attack', label: 'Attack with Dagger', weaponId: 'dagger', targetIds: ['gaunt-1'] },
  { type: 'spell', label: 'Cast Hex', spellId: 'hex', slotLevel: 1, targetIds: ['gaunt-1'] },
  { type: 'dodge', label: 'Dodge' },
  { type: 'end_turn', label: 'End turn' },
];

async function openFight(page: Page, actions: unknown[]): Promise<void> {
  await stubFight(page);
  await page.route('**/v1/combat/*/legal-actions**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ actorId: 'hero', actions }),
    }),
  );
  await page.goto(new URL('/e2e/issue-1973-fight-layout.html?spells=true', layoutUrl).toString());
  await expect(page.getByRole('button', { name: 'Cast', exact: true })).toBeEnabled({
    timeout: 120_000,
  });
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

/** Whole on the screen, and what a finger touches in its middle. */
const reachable = (row: Locator) =>
  row.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return r.top >= 0 && r.bottom <= window.innerHeight && !!hit && el.contains(hit);
  });

for (const { width, height } of [
  { width: 390, height: 844 },
  { width: 360, height: 740 },
]) {
  test.describe(`at ${width}x${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true });

    for (const button of ['Cast', 'Other weapons and targets', 'More']) {
      test(`every row of a long "${button}" menu can be reached`, async ({ page }) => {
        test.setTimeout(180_000);
        await openFight(page, longList);
        await page.getByRole('button', { name: button, exact: true }).tap();
        const menu = page.getByRole('menu');
        const rows = menu.getByRole('menuitem');
        await expect(menu).toBeVisible();
        const [first, last] = [rows.first(), rows.last()];
        const box = (await menu.boundingBox())!;
        expect(box.y, JSON.stringify(box)).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height, JSON.stringify(box)).toBeLessThanOrEqual(height);

        // By finger, in both directions.
        const cdp = await page.context().newCDPSession(page);
        const x = box.x + box.width / 2;
        const middle = box.y + box.height / 2;
        const swipe = async (distance: number): Promise<void> => {
          await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchStart',
            touchPoints: [{ x, y: middle - distance / 2 }],
          });
          for (let step = 1; step <= 10; step += 1)
            await cdp.send('Input.dispatchTouchEvent', {
              type: 'touchMove',
              touchPoints: [{ x, y: middle - distance / 2 + (distance * step) / 10 }],
            });
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        };
        await expect
          .poll(async () => {
            await swipe(-300);
            return reachable(last);
          })
          .toBe(true);
        await expect
          .poll(async () => {
            await swipe(300);
            return reachable(first);
          })
          .toBe(true);

        // By wheel.
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.wheel(0, 3000);
        await expect.poll(() => reachable(last)).toBe(true);

        // By keys: Home and the arrows bring the row with the focus into view.
        await page.keyboard.press('Home');
        await expect(first).toBeFocused();
        await expect.poll(() => reachable(first)).toBe(true);
        for (let step = 0; step < 12; step += 1) await page.keyboard.press('ArrowDown');
        await expect.poll(() => reachable(page.locator('[role="menuitem"]:focus'))).toBe(true);

        const sideways = await menu.evaluate((el) => el.scrollWidth - el.clientWidth);
        expect(sideways).toBeLessThanOrEqual(0);
      });
    }

    test('a menu that fits does not scroll', async ({ page }) => {
      test.setTimeout(180_000);
      await openFight(page, shortList);
      await page.getByRole('button', { name: 'Cast', exact: true }).tap();
      const menu = page.getByRole('menu');
      await expect(menu).toBeVisible();
      expect(await menu.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);
    });

    test('an empty part of a bar is not the colour of a full one', async ({ page }) => {
      test.setTimeout(180_000);
      await page.goto(new URL('/e2e/issue-2137-phone-fields.html', layoutUrl).toString());
      const colours = (bar: Locator) =>
        bar.evaluate((el) => {
          const alpha = (colour: string) => Number(/, ([\d.]+)\)$/.exec(colour)?.[1] ?? 1);
          const track = getComputedStyle(el).backgroundColor;
          return {
            track,
            trackAlpha: track.startsWith('rgba') ? alpha(track) : 1,
            fill: getComputedStyle(el.firstElementChild!).backgroundColor,
          };
        });
      const hp = page.getByRole('progressbar', { name: /Hit Points/ });
      await expect(hp).toBeVisible({ timeout: 120_000 });
      const hpColours = await colours(hp);
      expect(hpColours.trackAlpha, JSON.stringify(hpColours)).toBeLessThan(0.3);
      // 7 of 10: the hit point bar keeps its own green.
      expect(hpColours.fill).toBe('rgb(34, 197, 94)');
      await page.getByRole('tab', { name: 'Equipment' }).click();
      const weight = await colours(page.getByRole('progressbar').first());
      expect(weight.trackAlpha, JSON.stringify(weight)).toBeLessThan(0.3);
    });
  });
}

// The room that an open keyboard leaves on the two phones.
for (const { width, height } of [
  { width: 390, height: 450 },
  { width: 360, height: 400 },
]) {
  for (const query of ['?spells=true', '?mode=explore']) {
    test(`the text and Send stay above the keyboard at ${width}x${height} (${query})`, async ({
      page,
    }) => {
      test.setTimeout(180_000);
      await page.setViewportSize({ width, height });
      if (query === '?mode=explore')
        await page.route('**/v1/**', (route) =>
          route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }),
        );
      else {
        await stubFight(page);
        await page.route('**/v1/combat/*/legal-actions**', (route) =>
          route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ actorId: 'hero', actions: longList }),
          }),
        );
      }
      await page.goto(new URL(`/e2e/issue-1973-fight-layout.html${query}`, layoutUrl).toString());
      const text = page.locator('.chat-composer textarea');
      await expect(text).toBeVisible({ timeout: 120_000 });
      if (query !== '?mode=explore')
        await expect(page.getByRole('button', { name: 'Cast', exact: true })).toBeEnabled();
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      // Longer than the box: it scrolls inside and does not push Send away.
      await text.fill('I keep my back to the wall and I wait for the next step. '.repeat(6));
      const send = page.getByRole('button', { name: 'Send message' });
      await expect(send).toBeEnabled();
      for (const control of [text, send])
        expect(await reachable(control), JSON.stringify(await control.boundingBox())).toBe(true);
      const box = (await send.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
      // Some of the story stays, and in a fight every action does.
      expect((await page.getByTestId('story-box').boundingBox())!.height).toBeGreaterThanOrEqual(
        48,
      );
      if (query !== '?mode=explore')
        for (const action of await page.getByTestId('combat-action-bar').getByRole('button').all())
          expect(await reachable(action), (await action.innerText()) || 'arrow').toBe(true);
    });
  }
}
