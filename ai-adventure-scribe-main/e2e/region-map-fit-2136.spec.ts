import { expect, test, type Page } from '@playwright/test';

import config from '../playwright.config';
import { FIXTURE_STORY_MAP } from '../src/features/game-session/components/story-map/__tests__/fixture-graph';
import { payloadFromGraph } from '../src/features/game-session/components/story-map/__tests__/story-map-response';

import type { StoryMapGraph } from '../src/features/game-session/components/story-map/useStoryMap';

/**
 * #2136 item 4: on production the region map was "tiny in a large box with micro labels". Early
 * in a story the hero knows two or three places close together, and the map always drew the
 * whole region. This opens the real panel in the real left rail and measures what the browser
 * draws: the known places fill the box, and every label is 12 px or more and not cut.
 */
const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
const layoutUrl =
  process.env.TABLE_LAYOUT_BASE_URL ??
  servers.find((server) => server?.url?.includes('/e2e/game-panel-layout.html'))?.url;
if (!layoutUrl) throw new Error('The layout web server is not configured');

/** The first minutes of a story: the start and two neighbours. */
const EARLY: StoryMapGraph = {
  ...FIXTURE_STORY_MAP,
  progress: {
    currentPlaceKey: 'reedhaven',
    places: [
      { key: 'reedhaven', state: 'visited' },
      { key: 'toll-bridge', state: 'known' },
      { key: 'sunken-chapel', state: 'known' },
    ],
    revealedEdges: [],
  },
};
/** Later: every place visited, so every label wants a spot. */
const LATE: StoryMapGraph = {
  ...FIXTURE_STORY_MAP,
  progress: {
    currentPlaceKey: 'saltmere',
    places: FIXTURE_STORY_MAP.places.map(({ key }) => ({ key, state: 'visited' as const })),
    revealedEdges: [],
  },
};

async function openMap(page: Page, graph: StoryMapGraph): Promise<void> {
  await page.route('**/v1/story-map/**', (route) =>
    route.fulfill({ json: payloadFromGraph(graph, 'campaign-1') }),
  );
  await page.goto(new URL('/e2e/issue-1973-layout.html', layoutUrl).toString());
  await expect(page.getByText('The ledge comes into view.')).toBeVisible({ timeout: 120_000 });
  // The table normally opens the map from its plaque; the store is the same.
  await page.evaluate(async () => {
    const path = '/src/features/game-session/components/story-map/story-map-state.ts';
    const store = (await import(/* @vite-ignore */ path)) as {
      openStoryMap: (campaignId: string) => void;
    };
    store.openStoryMap('campaign-1');
  });
  await expect(page.getByTestId('region-map')).toBeVisible();
}

const measure = (page: Page) =>
  page.getByTestId('region-map').evaluate((svg) => {
    const frame = svg.getBoundingClientRect();
    const inside = (box: DOMRect): boolean =>
      box.left >= frame.left - 1 &&
      box.right <= frame.right + 1 &&
      box.top >= frame.top - 1 &&
      box.bottom <= frame.bottom + 1;
    const pins = [...svg.querySelectorAll('[data-testid^="pin-"]')].map((pin) => {
      const circle = pin.querySelector('circle')!.getBoundingClientRect();
      return { x: circle.x + circle.width / 2, y: circle.y + circle.height / 2 };
    });
    const span = (axis: 'x' | 'y'): number =>
      Math.max(...pins.map((p) => p[axis])) - Math.min(...pins.map((p) => p[axis]));
    return {
      frame: { width: frame.width, height: frame.height },
      spanX: span('x') / frame.width,
      spanY: span('y') / frame.height,
      pinsInside: pins.every(
        (p) => p.x > frame.left && p.x < frame.right && p.y > frame.top && p.y < frame.bottom,
      ),
      labels: [...svg.querySelectorAll('text')].map((text) => ({
        text: text.textContent ?? '',
        // To a hundredth of a pixel: 11.999999 is a rounding error, not a small label.
        px: +(Number(text.getAttribute('font-size')) * (text.getScreenCTM()?.a ?? 0)).toFixed(2),
        whole: inside(text.getBoundingClientRect()),
      })),
    };
  });

test.beforeEach(() => {
  // The fixture mounts the whole game screen; see table-game-layout.spec.ts for the timeout.
  test.setTimeout(180_000);
});

for (const viewport of [
  { width: 1920, height: 959 },
  { width: 1280, height: 720 },
]) {
  const size = `${viewport.width}x${viewport.height}`;
  for (const [stage, graph] of [
    ['early', EARLY],
    ['late', LATE],
  ] as const) {
    test(`region map fits its box, labels 12 px or more: ${stage} at ${size}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await openMap(page, graph);
      const map = await measure(page);
      await page
        .getByTestId('story-map-rail')
        .screenshot({ path: test.info().outputPath(`region-map-${stage}-${size}.png`) });

      expect(map.pinsInside).toBe(true);
      // The known places reach across at least half of the box in one direction.
      expect(Math.max(map.spanX, map.spanY)).toBeGreaterThanOrEqual(0.5);
      expect(map.labels.length).toBeGreaterThan(0);
      for (const label of map.labels) {
        expect(label.px, label.text).toBeGreaterThanOrEqual(12);
        expect(label.whole, label.text).toBe(true);
      }
      // The current place always has its name.
      const here = graph.places.find((p) => p.key === graph.progress.currentPlaceKey)!;
      expect(map.labels.map((label) => label.text)).toContain(here.name);
    });
  }
}
