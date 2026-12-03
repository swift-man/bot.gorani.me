import { APP_BLOG } from 'astrowind:config';
import { fetchPosts } from '~/utils/blog';
import { getCanonical, getHomePermalink, getBlogPermalink, getPermalink } from '~/utils/permalinks';

const escapeXml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');

export const GET = async () => {
  const urls = [String(getCanonical(getHomePermalink())), String(getCanonical(getPermalink('/faq')))];
  const posts = APP_BLOG.isEnabled ? await fetchPosts() : [];

  if (APP_BLOG.isEnabled && APP_BLOG.list.isEnabled && APP_BLOG.list.robots.index) {
    urls.push(String(getCanonical(getBlogPermalink())));
  }
  if (APP_BLOG.isEnabled && APP_BLOG.post.isEnabled && APP_BLOG.post.robots.index) {
    for (const post of posts) {
      if (post.metadata?.robots?.index === false) continue;
      const canonical = String(getCanonical(getPermalink(post.permalink, 'post')));
      if (post.metadata?.canonical && new URL(post.metadata.canonical).href !== canonical) continue;
      urls.push(canonical);
    }
  }

  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${[
      ...new Set(urls),
    ]
      .map((url) => `<url><loc>${escapeXml(url)}</loc></url>`)
      .join('')}</urlset>`,
    { headers: { 'Content-Type': 'application/xml; charset=utf-8' } }
  );
};
