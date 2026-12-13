/**
 * SEO files served on the blog subdomain (blog.infiniterealms.app).
 *
 * nginx proxies the subdomain's root to /blog/, so /sitemap.xml and /robots.txt
 * arrive here as /blog/sitemap.xml and /blog/robots.txt. #547.
 */

interface SitemapPost {
  slug: string;
  publishedAt?: string | null;
  updatedAt?: string | null;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toDateOnly(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString().slice(0, 10);
}

/**
 * Sitemap of the blog home and every published post, with lastmod from the post's
 * publish date (or last update when that is missing). Posts with no usable date
 * are listed without lastmod.
 */
export function buildBlogSitemap(blogUrl: string, posts: SitemapPost[]): string {
  const home = `<url><loc>${escapeXml(blogUrl)}/</loc></url>`;
  const entries = posts.map((post) => {
    const lastmod = toDateOnly(post.publishedAt) ?? toDateOnly(post.updatedAt);
    const lastmodTag = lastmod ? `<lastmod>${lastmod}</lastmod>` : '';
    return `<url><loc>${escapeXml(`${blogUrl}/${post.slug}`)}</loc>${lastmodTag}</url>`;
  });

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${[home, ...entries].join('')}</urlset>`;
}

/**
 * robots.txt for the blog subdomain. Points crawlers at this host's sitemap.
 */
export function buildBlogRobots(blogUrl: string): string {
  return ['User-agent: *', 'Allow: /', `Sitemap: ${blogUrl}/sitemap.xml`, ''].join('\n');
}
