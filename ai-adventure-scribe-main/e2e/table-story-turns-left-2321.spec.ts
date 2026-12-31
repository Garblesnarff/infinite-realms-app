import { expect, test } from '@playwright/test';

import config from '../playwright.config';
import { stubFight } from './issue-1973-fight-wire';
import { quotaStatusBody } from '../shared/test-fixtures/story-turns-left-2321';

/**
 * #2321: the line that counts the story turns of today stands above the message box. At 0 it is
 * its longest, and in a fight the action bar stands there too: the message box, Send and the
 * newest words of the story must stay on the screen.
 */
const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

const legalActions = {
  actorId: 'hero',
  actions: [
    { type: 'attack', label: 'Attack with Light crossbow', weaponId: 'crossbow-light' },
    { type: 'dodge', label: 'Dodge' },
    { type: 'dash', label: 'Dash' },
    { type: 'end_turn', label: 'End turn' },
  ],
};

for (const { width, height } of [
  { width: 390, height: 844 },
  { width: 360, height: 740 },
  { width: 1280, height: 720 },
  { width: 1440, height: 900 },
]) {
  for (const mode of ['explore', 'fight'] as const) {
    test(`the message box stays on the screen under the count (${mode}, ${width}x${height})`, async ({
      page,
    }) => {
      test.setTimeout(180_000);
      await page.setViewportSize({ width, height });
      await page.addInitScript(() =>
        localStorage.setItem(
          'aas_workos_cached_session',
          JSON.stringify({ access_token: 'opaque-fixture-token', refresh_token: 'r' }),
        ),
      );
      await stubFight(page);
      if (mode === 'explore')
        await page.route('**/v1/combat/sessions/*/active', (route) =>
          route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: '{"combat":null}',
          }),
        );
      await page.route('**/v1/combat/*/legal-actions**', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(legalActions),
        }),
      );
      await page.route('**/api/trpc/auth.me**', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: '{"result":{"data":{"id":"fixture-user","email":"player@example.com"}}}',
        }),
      );
      let remaining = 3;
      await page.route('**/v1/llm/quota', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(
            quotaStatusBody('free', remaining, {
              daily: '2099-12-26T00:00:00.000Z',
              monthly: '2100-01-01T00:00:00.000Z',
            }),
          ),
        }),
      );
      const line = page.getByTestId('story-turns-left');
      for (const [left, words] of [
        [3, '3 story turns left today'],
        [1, '1 story turn left today'],
        [0, 'story turn limit. It resets'],
      ] as const) {
        remaining = left;
        await page.goto(
          new URL(`/e2e/issue-1973-fight-layout.html?mode=${mode}`, layoutUrl).toString(),
        );
        await expect(line).toContainText(words, { timeout: 120_000 });
        if (mode === 'fight')
          await expect(page.getByRole('button', { name: 'End turn' })).toBeVisible();
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
        if (process.env.SHOTS_2321)
          await page.screenshot({ path: `${process.env.SHOTS_2321}/${mode}-${left}-${width}.png` });

        await expect(line).toBeInViewport({ ratio: 1 });
        await expect(page.locator('.chat-composer textarea')).toBeInViewport({ ratio: 1 });
        await expect(page.getByRole('button', { name: 'Send message' })).toBeInViewport({
          ratio: 1,
        });
        const story = await page.getByTestId('story-box').boundingBox();
        expect(story?.height).toBeGreaterThanOrEqual(96);
      }
    });
  }
}
