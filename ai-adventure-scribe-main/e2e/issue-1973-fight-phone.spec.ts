import { expect, test } from '@playwright/test';

import config from '../playwright.config';
import { combat, FIGHT_SESSION, stubFight } from './issue-1973-fight-wire';

/**
 * #1973 (phone walk for the beta gate): in a fight on a phone the fixed rows of the game screen
 * were taller than the screen. The DM's words had no room, End turn was cut at 360 px, and the
 * chat box and Send were below the edge. 390x500 is the room that an open keyboard leaves.
 */
const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

/** What a level-1 warlock's bar offers: every slot of the bar is filled. */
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

for (const { width, height } of [
  { width: 390, height: 844 },
  { width: 360, height: 740 },
  { width: 390, height: 500 },
]) {
  test(`the story, the actions and Send are all on the screen in a fight at ${width}x${height}`, async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height });
    await stubFight(page);
    await page.route(`**/v1/combat/*/legal-actions**`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(legalActions),
      }),
    );
    await page.goto(new URL('/e2e/issue-1973-fight-layout.html', layoutUrl).toString());
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await expect(page.getByTestId('combat-turn-bar')).toBeVisible({ timeout: 120_000 });
    await expect(page.getByRole('button', { name: 'End turn' })).toBeVisible();
    // Send takes no pointer until there is text. Two lines of it: the taller, usual chat box.
    await page
      .locator('.chat-composer textarea')
      .fill('I keep my back to the wall and shoot the nearer figure before it can reach me.');
    await expect(page.getByRole('button', { name: 'Send message' })).toBeEnabled();

    const boxes = await page.evaluate(() => {
      const box = (el: Element) => {
        const r = el.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return {
          name: el.getAttribute('aria-label') ?? (el as HTMLElement).innerText.slice(0, 40),
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          width: r.width,
          height: r.height,
          onTop: !!top && el.contains(top),
          textFits: el.scrollWidth <= el.clientWidth,
        };
      };
      return {
        story: box(document.querySelector('[data-testid="story-box"]')!),
        actions: [...document.querySelectorAll('[data-testid="combat-action-bar"] button')].map(
          box,
        ),
        text: box(document.querySelector('.chat-composer textarea')!),
        send: box(document.querySelector('.chat-composer button[aria-label="Send message"]')!),
        map: box(
          [...document.querySelectorAll('[data-testid="combat-turn-bar"] button')].find(
            (button) => button.textContent === 'Map',
          )!,
        ),
        pageWidth: document.documentElement.scrollWidth,
      };
    });
    const seen = JSON.stringify(boxes);

    // Every action, the chat box, Send and Map: whole, on the screen, with nothing over them.
    expect(boxes.actions.map((action) => action.name)).toEqual(
      expect.arrayContaining(['Attack', 'Move', 'Dodge', 'More', 'End turn']),
    );
    for (const control of [...boxes.actions, boxes.text, boxes.send, boxes.map]) {
      expect(control.left, `${control.name} ${seen}`).toBeGreaterThanOrEqual(0);
      expect(control.right, `${control.name} ${seen}`).toBeLessThanOrEqual(width);
      expect(control.bottom, `${control.name} ${seen}`).toBeLessThanOrEqual(height);
      expect(control.onTop, `${control.name} ${seen}`).toBe(true);
    }
    for (const control of [...boxes.actions, boxes.send, boxes.map]) {
      expect(control.width, `${control.name} ${seen}`).toBeGreaterThanOrEqual(44);
      expect(control.height, `${control.name} ${seen}`).toBeGreaterThanOrEqual(44);
      expect(control.textFits, `${control.name} ${seen}`).toBe(true);
    }
    // The build line's 44 px tap box, when shown, stays below Send (table-game-layout.spec.ts).
    const build = await page.getByTestId('build-session-status').boundingBox();
    if (build) expect(boxes.send.bottom, seen).toBeLessThanOrEqual(build.y + build.height - 44);
    // The tall phone has room for the DM's words; the box's own floor is 96 px (min-h-24).
    expect(boxes.story.height, seen).toBeGreaterThanOrEqual(height === 844 ? 180 : 96);
    expect(boxes.story.onTop, seen).toBe(true);
    expect(boxes.pageWidth).toBeLessThanOrEqual(width);

    await page.screenshot({ path: test.info().outputPath(`fight-phone-${width}x${height}.png`) });
  });
}

test('the chat box and Send stay above an open keyboard outside a fight at 390x500', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 500 });
  // No active combat: the same game screen, between fights.
  await page.route('**/v1/**', (route) =>
    route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }),
  );
  await page.goto(new URL('/e2e/issue-1973-fight-layout.html', layoutUrl).toString());
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  const text = page.locator('.chat-composer textarea');
  await expect(text).toBeVisible({ timeout: 120_000 });
  await text.fill('I climb down the wet rope slowly and I listen for the bell far below me.');
  const send = page.getByRole('button', { name: 'Send message' });
  await expect(send).toBeEnabled();
  const [textBox, sendBox] = await Promise.all([text.boundingBox(), send.boundingBox()]);
  const seen = JSON.stringify({ textBox, sendBox });
  expect(textBox!.y + textBox!.height, seen).toBeLessThanOrEqual(500);
  expect(sendBox!.y + sendBox!.height, seen).toBeLessThanOrEqual(500);
  await page.screenshot({ path: test.info().outputPath('no-fight-phone-390x500.png') });
});

test('the map stays in reach while initiative is rolled at 390x844', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await stubFight(page);
  // The encounter exists and nobody holds the turn yet: the turn bar has no Map button.
  await page.route(`**/combat/sessions/${FIGHT_SESSION}/active`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        combat: { ...combat, encounter: { ...combat.encounter, currentTurnOrder: null } },
      }),
    }),
  );
  await page.goto(new URL('/e2e/issue-1973-fight-layout.html', layoutUrl).toString());
  await expect(page.getByText('Setting up the fight…')).toBeVisible({ timeout: 120_000 });
  await expect(page.getByRole('button', { name: 'Map', exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Open full map' })).toBeVisible();
});
