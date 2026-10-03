/**
 * Community helpers shared by the API and the clients. Pure TypeScript, no
 * environment, so they are safe to import anywhere.
 */

/** The shape every community slug has; mirrored by a CHECK in the database. */
export const COMMUNITY_SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const COMMUNITY_SLUG_MAX = 60;

/**
 * The URL slug for a community name: lower-case ASCII letters and digits,
 * words joined by single hyphens, cut at a word boundary to fit.
 *
 *   "Computer Science"           -> "computer-science"
 *   "Placements 2027 — Prep!"    -> "placements-2027-prep"
 *   "Café Society"               -> "cafe-society"
 *
 * Returns "" when nothing usable is left (a name written only in another
 * script, or only punctuation); the server then picks a slug itself.
 */
export function communitySlug(name: string): string {
  const words = name
    .normalize('NFKD')
    // Drop the accents NFKD split off, so "café" becomes "cafe" rather than "caf-".
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  let slug = '';
  for (const word of words) {
    const next = slug ? `${slug}-${word}` : word;
    if (next.length > COMMUNITY_SLUG_MAX) break;
    slug = next;
  }
  // A single word longer than the limit still deserves a slug.
  return slug || (words[0]?.slice(0, COMMUNITY_SLUG_MAX) ?? '');
}
