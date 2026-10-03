import type { MetadataRoute } from 'next';
import { absoluteUrl, siteUrl } from '@/lib/site';

/**
 * REAL is college-only: nothing a student posts, and no student's profile, is
 * public. Only the entry page, sign-in, sign-up and the legal pages are
 * crawlable. This is a courtesy to crawlers, not access control: every other
 * page requires a session, and the API authorises every request itself.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: '*', allow: ['/$', '/login', '/register', '/privacy', '/terms'], disallow: ['/'] }],
    sitemap: absoluteUrl('/sitemap.xml'),
    host: siteUrl,
  };
}
