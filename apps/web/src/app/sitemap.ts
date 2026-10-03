import type { MetadataRoute } from 'next';
import { absoluteUrl } from '@/lib/site';

/** The public pages, and only those. Nothing about students or their posts is listed. */
export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  return [
    { url: absoluteUrl('/'), lastModified: now, changeFrequency: 'monthly', priority: 1 },
    { url: absoluteUrl('/register'), changeFrequency: 'monthly', priority: 0.6 },
    { url: absoluteUrl('/login'), changeFrequency: 'monthly', priority: 0.5 },
    { url: absoluteUrl('/privacy'), changeFrequency: 'monthly', priority: 0.3 },
    { url: absoluteUrl('/terms'), changeFrequency: 'monthly', priority: 0.3 },
  ];
}
