import { expect, test } from '@playwright/test';

import config from '../playwright.config';
import { STORY_MAP_CAMPAIGN, stubFight } from './issue-1973-fight-wire';
import { FIXTURE_STORY_MAP } from '../src/features/game-session/components/story-map/__tests__/fixture-graph';
import { payloadFromGraph } from '../src/features/game-session/components/story-map/__tests__/story-map-response';

import type { Locator, Page } from '@playwright/test';

/**
 * #2137 (phone walk for the beta gate): the fight board, the region map and the Journal open
 * inside the story box, so on a phone they were strips of 150 to 250 px. While one is open the
 * fixed rows around the story step aside; the turn bar, the actions and the chat box stay.
 */
const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

/** The warlock's bar with every slot filled, as in issue-1973-fight-phone.spec.ts. */
const legalActions = {
  actions: [
    {
      type: 'attack',
      label: 'Attack with Light crossbow',
      weaponId: 'crossbow-light',
      targetIds: ['foe-1', 'foe-2'],
    },
    { type: 'dodge', label: 'Dodge' },
    { type: 'dash', label: 'Dash' },
    { type: 'end_turn', label: 'End turn' },
  ],
};

const phones = [
  { width: 390, height: 844 },
  { width: 360, height: 740 },
];

async function openGame(page: Page, query: string, fight: boolean): Promise<void> {
  if (fight) await stubFight(page);
  else
    await page.route('**/v1/**', (route) =>
      route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }),
    );
  // The server's answer for a starter campaign's map, from the client's own shape of it.
  await page.route('**/v1/story-map/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(payloadFromGraph(FIXTURE_STORY_MAP, STORY_MAP_CAMPAIGN)),
    }),
  );
  if (fight)
    await page.route('**/v1/combat/*/legal-actions**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(legalActions),
      }),
    );
  await page.goto(new URL(`/e2e/issue-1973-fight-layout.html${query}`, layoutUrl).toString());
  await expect(page.getByTestId('story-box')).toBeVisible({ timeout: 120_000 });
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

/** The box, and whether the panel is what a finger touches in its middle. */
const boxOf = (panel: Locator) =>
  panel.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { top: r.top, bottom: r.bottom, height: r.height, onTop: !!hit && el.contains(hit) };
  });

/** The panels open with a short animation; measure them after it, with no pointer on the card. */
const settle = async (page: Page): Promise<void> => {
  await page.mouse.move(0, 0);
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime))
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
};

const chatBox = (page: Page) => boxOf(page.locator('.chat-composer'));

for (const { width, height } of phones) {
  test(`the fight board takes the free height of the screen at ${width}x${height}`, async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height });
    await openGame(page, '', true);
    await expect(page.getByRole('button', { name: 'More' })).toBeVisible();
    const bar = page.getByTestId('combat-turn-bar');
    await bar.getByRole('button', { name: 'Map', exact: true }).click({ timeout: 120_000 });
    const sheet = page.locator('#tactical-map-sheet');
    await expect(sheet.locator('canvas').first()).toBeVisible();
    await expect.poll(async () => (await boxOf(sheet)).height).toBeGreaterThan(200);
    await settle(page);
    const [panel, board, turn, chat] = [
      await boxOf(sheet),
      await boxOf(sheet.locator('canvas').first()),
      await boxOf(bar),
      await chatBox(page),
    ];
    const seen = JSON.stringify({ panel, board, turn, chat });
    // From the turn bar down to the actions, with nothing between.
    expect(panel.top - turn.bottom, seen).toBeLessThanOrEqual(16);
    const actions = await boxOf(page.getByTestId('combat-action-bar'));
    expect(actions.top - panel.bottom, seen + JSON.stringify(actions)).toBeLessThanOrEqual(16);
    expect(panel.onTop, seen).toBe(true);
    // The board itself is whole inside the panel.
    expect(board.height, seen).toBeGreaterThanOrEqual(height === 844 ? 250 : 180);
    expect(board.top, seen).toBeGreaterThanOrEqual(panel.top);
    expect(board.bottom, seen).toBeLessThanOrEqual(panel.bottom);
    // "Close map" shares a row with the board's own control: both are whole and on top.
    for (const name of ['Close map', 'Collapse tactical map']) {
      const control = await boxOf(sheet.getByRole('button', { name }));
      expect(control.onTop, name).toBe(true);
      expect(control.bottom, name).toBeLessThanOrEqual(board.top);
    }
    // The chat box stays in reach (#2281).
    expect(chat.onTop, seen).toBe(true);
    expect(panel.bottom, seen).toBeLessThanOrEqual(chat.top);
    expect(chat.bottom, seen).toBeLessThanOrEqual(height);

    await page.screenshot({ path: test.info().outputPath(`map-${width}x${height}.png`) });

    // Closed, the rows come back.
    await sheet.getByRole('button', { name: 'Close map' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.locator('.ir-ts-char')).toBeVisible();
    await expect(page.locator('.ir-ts-screen')).toBeVisible();
  });

  test(`the Journal is at least half the screen high at ${width}x${height}`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height });
    await openGame(page, '?mode=explore', false);
    await page.getByRole('button', { name: 'Journal', exact: true }).first().click();
    const journal = page.getByTestId('rail-over-story');
    await expect(journal).toBeVisible();
    await settle(page);
    const [panel, chat] = [await boxOf(journal), await chatBox(page)];
    const seen = JSON.stringify({ panel, chat });
    expect(panel.height, seen).toBeGreaterThanOrEqual(height / 2);
    expect(panel.onTop, seen).toBe(true);
    expect(chat.onTop, seen).toBe(true);
    expect(panel.bottom, seen).toBeLessThanOrEqual(chat.top + 1);
    // Some of the newest story still shows above it (#2418).
    const story = await boxOf(page.getByTestId('story-box'));
    expect(panel.top - story.top, seen + JSON.stringify(story)).toBeGreaterThanOrEqual(80);
  });

  test(`the region map is whole above the chat box, with 12 px names, at ${width}x${height}`, async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height });
    await openGame(page, '?mode=explore&map=region', false);
    const plaque = page.getByTestId('place-plaque');
    await plaque.click({ timeout: 120_000 });
    const sheet = page.locator('#story-map-sheet');
    const drawing = sheet.getByRole('img', { name: /^Region map/ });
    await expect(drawing).toBeVisible();
    await expect.poll(async () => (await boxOf(sheet)).height).toBeGreaterThanOrEqual(height / 2);
    await settle(page);
    const [panel, map, chat] = [await boxOf(sheet), await boxOf(drawing), await chatBox(page)];
    const seen = JSON.stringify({ panel, map, chat });
    expect(map.bottom, seen).toBeLessThanOrEqual(panel.bottom);
    expect(panel.bottom, seen).toBeLessThanOrEqual(chat.top + 1);
    expect(chat.onTop, seen).toBe(true);
    const names = await drawing.evaluate((el) => {
      const svg = el.closest('svg') ?? el.querySelector('svg')!;
      const scale = svg.getScreenCTM()!.a;
      return [...svg.querySelectorAll('text')]
        .filter((text) => text.textContent!.trim().length > 1)
        .map((text) => ({
          name: text.textContent,
          px: scale * parseFloat(getComputedStyle(text).fontSize),
        }));
    });
    // Every name that the map shows at its usual size is still there.
    expect(names.map(({ name }) => name).sort()).toEqual([
      'Greywood',
      'Hollow Hills',
      'Old Toll Bridge',
      'Reedhaven',
      'The Lowmarsh',
    ]);
    for (const { px } of names) expect(px, JSON.stringify(names)).toBeGreaterThanOrEqual(12);

    // Escape closes the map and gives focus back to the plaque, which was hidden meanwhile (§9).
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(plaque).toBeFocused();
  });

  test(`the open character card leaves room for the story at ${width}x${height}`, async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height });
    await openGame(page, '?mode=explore', false);
    const toggle = page.locator('.ir-ts-char [aria-expanded]');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await settle(page);
    const story = await boxOf(page.getByTestId('story-box'));
    expect(story.height, JSON.stringify(story)).toBeGreaterThanOrEqual(height * 0.22);
    // The way to the region map stays.
    expect((await boxOf(page.locator('.ir-ts-panel--center'))).onTop).toBe(true);
    await toggle.click();
    await expect(page.locator('.ir-ts-panel--right')).toBeVisible();
  });
}

test('a desktop keeps every row while the Journal is open at 1280x800', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openGame(page, '?mode=explore', false);
  await expect(page.locator('.ir-ts-screen')).toBeVisible();
  await expect(page.locator('.ir-ts-char')).toBeVisible();
  await expect(page.getByTestId('rail-over-story')).toHaveCount(0);
});
