import { expect, test } from '@playwright/test';

import { SOURCE_PREMISE, STORED_PREMISE } from '../src/pages/__fixtures__/abyssal-descent-story';

/**
 * #1974 item 2d: on the campaign page the Abyssal Descent story showed
 * "…Inspired by The Descent, D..." before Read more. The stored premise is cut
 * at 497 characters by the ingest. This renders the real CampaignDetailPage
 * with that stored row and measures the story the browser draws: nothing is
 * clipped by CSS, and the visible text ends at a whole word. Served by the
 * Vite dev server at STORY_LAYOUT_ORIGIN (default 127.0.0.1:4173), page
 * /e2e/campaign-story-1974.html.
 */
const origin = process.env.STORY_LAYOUT_ORIGIN ?? 'http://127.0.0.1:4173';

const row = {
  id: 'abyssal-descent',
  slug: 'abyssal-descent',
  title: 'Abyssal Descent',
  tagline: null,
  genre: ['horror', 'survival'],
  tone: ['terrifying', 'claustrophobic', 'sanity-breaking'],
  difficulty: 'very hard',
  level_range: '7-11',
  estimated_sessions: '10-15',
  premise: STORED_PREMISE,
  creative_brief: null,
  overview: null,
  is_complete: true,
  is_published: true,
  is_featured: false,
  cover_image_url: null,
  banner_image_url: null,
};

const sourceWords = new Set(SOURCE_PREMISE.split(/[\s—]+/).map((w) => w.replace(/[.,;:!?]+$/, '')));

for (const viewport of [
  { width: 1920, height: 959 },
  { width: 1280, height: 720 },
]) {
  test(`Abyssal Descent story ends at a whole word at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const port = new URL(origin).port || '80';
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.hostname === '127.0.0.1' && url.port === port) return route.continue();
      if (url.pathname.startsWith('/rest/v1/starter_campaigns')) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(row),
        });
      }
      if (url.pathname.startsWith('/rest/v1/')) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
      }
      return route.abort();
    });
    await page.goto(`${origin}/e2e/campaign-story-1974.html`);
    const story = page.locator('section[aria-labelledby="campaign-story"]');
    await expect(story.getByRole('button', { name: 'Read more' })).toBeVisible();

    const paragraphs = await story.locator('p').evaluateAll((nodes) =>
      nodes.map((node) => {
        const el = node as HTMLElement;
        const style = getComputedStyle(el);
        return {
          text: (el.textContent ?? '').trim(),
          clipped: el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1,
          clamp: style.getPropertyValue('-webkit-line-clamp'),
          overflow: style.overflow,
        };
      }),
    );
    expect(paragraphs.length).toBeGreaterThan(0);
    for (const p of paragraphs) {
      // What the browser draws is the whole string: no line clamp and no hidden overflow.
      expect(p.clipped, `clipped: ${p.text}`).toBe(false);
      expect(['none', '']).toContain(p.clamp);
      // The last thing on screen is a whole word of the real premise.
      expect(p.text).not.toMatch(/\w\.{3}$/);
      const lastWord =
        p.text
          .replace(/[.…,;:!?]+$/, '')
          .split(/[\s—]+/)
          .pop() ?? '';
      expect(sourceWords.has(lastWord), `last word "${lastWord}" in "${p.text.slice(-60)}"`).toBe(
        true,
      );
    }
    await page.screenshot({
      path: `e2e/screenshots/1974-campaign-story-${viewport.width}x${viewport.height}.png`,
      fullPage: false,
    });
  });
}
