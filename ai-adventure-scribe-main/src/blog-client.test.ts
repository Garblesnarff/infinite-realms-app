/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const POST = {
  id: 'p1',
  slug: 'first-tale',
  title: 'First tale',
  excerpt: 'A beginning',
  publishedAt: '2026-01-01',
  updatedAt: null,
  coverImageUrl: null,
  coverImageAlt: null,
  authorName: null,
  tags: [],
  categories: ['Stories'],
  readingTimeMinutes: 2,
};

function mountIndex(posts: Array<typeof POST>): void {
  document.body.innerHTML = `
    <div data-blog-posts>
      ${posts
        .map((post) => `<article data-post-slug="${post.slug}">${post.title}</article>`)
        .join('')}
    </div>
    <input data-blog-search />
    <select data-category-filter><option value="">All</option><option value="Stories">Stories</option></select>
    <div id="no-results" class="hidden" data-no-results hidden>
      <p data-no-results-copy>No stories are posted yet.</p>
    </div>
    <div data-pagination-status></div>
  `;
  window.__BLOG_DATA__ = {
    page: 'index',
    posts,
    categories: ['Stories'],
    tags: [],
    generatedAt: '2026-01-01',
  };
}

async function loadClient(): Promise<void> {
  vi.resetModules();
  await import('./blog-client');
}

describe('blog index empty copy (#1974)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    delete window.__BLOG_DATA__;
  });

  it('does not tell the reader to adjust filters when none are set', async () => {
    mountIndex([]);
    await loadClient();

    const noResults = document.querySelector<HTMLElement>('[data-no-results]');
    const copy = document.querySelector('[data-no-results-copy]');
    expect(noResults?.hidden).toBe(true);
    expect(copy?.textContent).toBe('No stories are posted yet.');
    expect(copy?.textContent).not.toMatch(/adjusting your filters/i);
    expect(document.querySelector('[data-pagination-status]')?.textContent).toBe(
      'No stories are posted yet.',
    );
  });

  it('names filters only after a search matches nothing', async () => {
    mountIndex([POST]);
    await loadClient();

    const search = document.querySelector<HTMLInputElement>('[data-blog-search]');
    if (!search) throw new Error('blog search input missing');
    search.value = 'zzzz-not-a-tale';
    search.dispatchEvent(new Event('input'));

    const noResults = document.querySelector<HTMLElement>('[data-no-results]');
    expect(noResults?.hidden).toBe(false);
    expect(document.querySelector('[data-no-results-copy]')?.textContent).toBe(
      "Try adjusting your filters or search terms to find what you're looking for.",
    );
    expect(document.querySelector('[data-pagination-status]')?.textContent).toBe(
      'No posts match your search.',
    );
  });
});
