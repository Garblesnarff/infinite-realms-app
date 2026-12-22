import { expect, test } from '@playwright/test';

import config from '../playwright.config';
import { stubFight } from './issue-1973-fight-wire';

/** #2133: a disabled Attack says why, in words that can be read, on a phone and on a desktop. */
const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

/** What the engine lists for a fighter with no foe in reach: no attack, and no reason. */
const legalActions = {
  actorId: 'hero',
  actions: [
    { type: 'dodge', label: 'Dodge' },
    { type: 'dash', label: 'Dash' },
    { type: 'end_turn', label: 'End turn' },
  ],
};

for (const [width, height] of [
  [360, 740],
  [390, 844],
  [1920, 959],
]) {
  test(`a disabled Attack says why at ${width}x${height}`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height });
    await stubFight(page);
    await page.route('**/v1/combat/*/legal-actions**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(legalActions),
      }),
    );
    await page.goto(new URL('/e2e/issue-1973-fight-layout.html', layoutUrl).toString());
    const attack = page.getByRole('button', { name: /^Attack/ });
    await expect(attack).toBeVisible({ timeout: 120_000 });
    await expect(attack).toBeDisabled();
    const reason = attack.getByText(/^No (foe in reach|target)$/);
    await expect(reason).toBeVisible();

    // The button fades between on and off, so read it when the fade is over.
    await page.waitForFunction(() =>
      document.getAnimations().every((a) => !(a instanceof CSSTransition)),
    );
    const seen = await attack.evaluate((button) => {
      const text = button.lastElementChild!;
      let opacity = 1;
      for (let el: Element | null = text; el; el = el.parentElement) {
        opacity *= Number(getComputedStyle(el).opacity);
      }
      const [outer, inner] = [button.getBoundingClientRect(), text.getBoundingClientRect()];
      const dodge = [...document.querySelectorAll('button')].find(
        (other) => other.textContent === 'Dodge',
      )!;
      return {
        opacity,
        fits:
          inner.left >= outer.left && inner.right <= outer.right && inner.bottom <= outer.bottom,
        extraHeight: outer.height - dodge.getBoundingClientRect().height,
      };
    });
    await page.screenshot({ path: test.info().outputPath(`attack-${width}.png`) });
    // Not dimmed with the button, inside it, and no taller than the buttons beside it.
    expect(seen).toMatchObject({ opacity: 1, fits: true });
    expect(Math.abs(seen.extraHeight)).toBeLessThanOrEqual(1);
  });
}
