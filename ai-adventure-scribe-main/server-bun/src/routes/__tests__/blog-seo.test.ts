import { describe, expect, it, mock } from 'bun:test';

import { createRequestPipelineApp } from '../../http-pipeline.js';
import { buildBlogRobots, buildBlogSitemap } from '../blog-seo.js';

// blog.tsx imports the blog service, which creates a Supabase client at import time.
const posts = [
  { slug: 'new-post', publishedAt: '2026-02-10T12:00:00Z', updatedAt: '2026-02-11T09:00:00Z' },
  { slug: 'no-date-post', publishedAt: null, updatedAt: null },
];

mock.module('../../services/blog-service.js', () => ({
  BlogService: { fetchPublishedBlogPosts: async () => posts },
}));

const { blogRoutes } = await import('../blog.js');

const BLOG = 'https://blog.example.test';

describe('buildBlogSitemap (#547)', () => {
  it('lists the blog home and each post at its final URL', () => {
    const xml = buildBlogSitemap(BLOG, posts);

    expect(xml).toContain(`<loc>${BLOG}/</loc>`);
    expect(xml).toContain(`<loc>${BLOG}/new-post</loc>`);
    expect(xml).toContain(`<loc>${BLOG}/no-date-post</loc>`);
  });

  it('uses the publish date as lastmod, and omits lastmod when there is no date', () => {
    const xml = buildBlogSitemap(BLOG, posts);

    expect(xml).toContain(
      '<loc>https://blog.example.test/new-post</loc><lastmod>2026-02-10</lastmod>',
    );
    expect(xml).toContain('<loc>https://blog.example.test/no-date-post</loc></url>');
  });

  it('escapes slugs for XML', () => {
    const xml = buildBlogSitemap(BLOG, [{ slug: 'a&b', publishedAt: null, updatedAt: null }]);

    expect(xml).toContain(`${BLOG}/a&amp;b</loc>`);
  });
});

describe('buildBlogRobots (#547)', () => {
  it('points crawlers at the blog subdomain sitemap', () => {
    expect(buildBlogRobots(BLOG)).toContain(`Sitemap: ${BLOG}/sitemap.xml`);
  });
});

describe('blog subdomain SEO routes (#547)', () => {
  const app = createRequestPipelineApp().use(blogRoutes);

  it('serves /blog/sitemap.xml as XML with the published posts', async () => {
    const res = await app.handle(new Request('http://localhost/blog/sitemap.xml'));

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/xml');
    expect(await res.text()).toContain('/new-post</loc>');
  });

  it('serves /blog/robots.txt pointing at the sitemap', async () => {
    const res = await app.handle(new Request('http://localhost/blog/robots.txt'));

    expect(res.status).toBe(200);
    expect(await res.text()).toContain('/sitemap.xml');
  });
});
