import { expect, test } from '@playwright/test';

import config from '../playwright.config';

/**
 * #2137 (phone walk for the beta gate): on a phone the top bar's controls and the narration
 * speeds were under 44 px, and the hero cards' lines were 12 px. A control is 44 px or more, text
 * that the player must read is 14 px or more, and a decorative label is 12 px or more.
 */
const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

for (const { width, height, phone } of [
  { width: 390, height: 844, phone: true },
  { width: 360, height: 740, phone: true },
  { width: 1280, height: 800, phone: false },
]) {
  test(`controls and text have their ${phone ? 'phone' : 'desktop'} sizes at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(() =>
      localStorage.setItem(
        'aas_workos_cached_session',
        JSON.stringify({ access_token: 'opaque-fixture-token', refresh_token: 'r' }),
      ),
    );
    await page.route('**/v1/**', (route) => {
      const quota = new URL(route.request().url()).pathname === '/v1/llm/quota';
      return route.fulfill({
        status: quota ? 200 : 404,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
        body: quota ? '{"plan":"free","usage":{},"limits":{}}' : '{}',
      });
    });
    await page.route('**/api/trpc/auth.me**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
        body: '{"result":{"data":{"id":"fixture-user","email":"player@example.com"}}}',
      }),
    );
    await page.goto(new URL('/e2e/issue-2137-phone-text.html', layoutUrl).toString());
    const nav = page.locator('#app-nav');
    await expect(nav.getByRole('link', { name: 'Upgrade' })).toBeVisible();
    await page.evaluate(async () => {
      await document.fonts.ready;
    });

    const controls = await page
      .locator('#app-nav a, #app-nav button, [role="radio"]')
      .evaluateAll((elements) =>
        elements.map((el) => {
          const box = el.getBoundingClientRect();
          return {
            name: el.getAttribute('aria-label') ?? el.textContent,
            left: box.left,
            right: box.right,
            width: box.width,
            height: box.height,
          };
        }),
      );
    const seen = JSON.stringify(controls);
    // The Vite dev server adds "Blog Admin" (use-blog-role.ts makes each signed-in user an admin
    // when import.meta.env.DEV is true), so name what must be there and measure all that is there.
    for (const name of [
      'Infinite Realms',
      'Home',
      'Characters',
      'Upgrade',
      'Account',
      'Sign Out',
      '0.75×',
      '1×',
      '1.25×',
    ])
      expect(
        controls.map((control) => control.name?.trim()),
        seen,
      ).toContain(name);
    for (const control of controls) {
      expect(control.left, seen).toBeGreaterThanOrEqual(0);
      expect(control.right, seen).toBeLessThanOrEqual(width);
      if (phone) {
        expect(control.width, seen).toBeGreaterThanOrEqual(44);
        expect(control.height, seen).toBeGreaterThanOrEqual(44);
      }
    }

    await expect(page.locator('main .ir-gold-button')).toHaveCSS(
      'font-size',
      phone ? '14px' : '12px',
    );

    const sizes = await page.evaluate(() => {
      const px = (el: Element) => parseFloat(getComputedStyle(el).fontSize);
      return {
        hero: [
          ...document.querySelectorAll('[aria-label="Choose your hero"] button strong ~ span'),
        ].map(px),
        label: px(
          [...document.querySelectorAll('span')].find((el) => el.textContent === 'Campaign')!,
        ),
      };
    });
    expect(sizes.hero).toEqual(Array(6).fill(phone ? 14 : 12));
    expect(sizes.label).toBe(phone ? 12 : 10);
    if (!phone) {
      // The desktop bar keeps its heights.
      const upgrade = controls.find((control) => control.name === 'Upgrade')!;
      expect(upgrade.height, seen).toBeLessThan(40);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
  });
}
