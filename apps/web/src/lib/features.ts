/**
 * Product surfaces that exist in the codebase but are not part of the campus
 * beta. REAL's first release is a verified, college-only network: profiles, a
 * campus feed, discovery of classmates, messaging and notifications. The
 * surfaces below belong to a general social network and stay switched off so
 * they neither appear in navigation nor answer at their URLs.
 *
 * Turning one on is a deliberate product decision, made here in one place.
 * The API behind each of them is unchanged.
 */
export const features = {
  /** 24-hour stories and the story tray on Home. */
  stories: false,
  /** The vertical short-video feed at /reels. */
  reels: false,
  /** Creator / business / organisation account types and their hubs. */
  professionalAccounts: false,
  /** Government-ID identity verification (a separate thing from college-email verification). */
  identityVerification: false,
} as const;
