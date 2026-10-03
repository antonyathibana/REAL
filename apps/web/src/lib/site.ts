import { brand } from '@app/config/brand';

/** Public origin of the web app, without a trailing slash. */
export const siteUrl = (process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000').replace(/\/+$/, '');

export const absoluteUrl = (path = '/'): string => `${siteUrl}${path.startsWith('/') ? path : `/${path}`}`;

/** `"Meera Rao (@meera) on REAL"` style titles, kept short enough for a share card. */
export const onBrand = (text: string): string => `${text} on ${brand.name}`;

/** One line of plain text, trimmed to a length that fits a search result or share card. */
export function excerpt(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}
