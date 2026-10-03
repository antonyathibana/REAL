/**
 * Product limits and tunables shared by the API, the worker and the web app.
 * Environment-free so it is safe to import in the browser.
 */

const MB = 1024 * 1024;

export const limits = {
  username: { min: 3, max: 24, pattern: /^[a-z0-9_]{3,24}$/ },
  displayName: { min: 1, max: 50 },
  bio: { max: 300 },
  password: { min: 10, max: 128 },
  post: {
    maxLength: 2000,
    maxMedia: 10,
    maxHashtags: 15,
    maxMentions: 20,
    /** Posts can be edited for this long after creation. */
    editWindowMinutes: 60,
  },
  poll: { minOptions: 2, maxOptions: 4, optionMaxLength: 60, maxDurationHours: 168 },
  comment: { maxLength: 1000, maxDepth: 1 },
  story: { ttlHours: 24, textMaxLength: 280, maxVideoSeconds: 60 },
  reel: { maxSeconds: 90 },
  message: { maxLength: 4000, maxMedia: 10, editWindowMinutes: 15 },
  group: { maxMembers: 256, titleMax: 80 },
  bookmarkCollections: { max: 50, nameMax: 40 },
  report: { detailsMax: 1000 },
  community: {
    nameMin: 3,
    nameMax: 50,
    descriptionMax: 500,
    /** Pinned posts shown above a community's discussions. */
    maxPinned: 3,
  },
  pagination: { defaultPageSize: 20, maxPageSize: 50 },
} as const;

/** Upload constraints per media kind. `mime` is the allow-list. */
export const uploadRules = {
  IMAGE: {
    maxBytes: 15 * MB,
    mime: ['image/jpeg', 'image/png', 'image/webp'],
  },
  GIF: {
    maxBytes: 15 * MB,
    mime: ['image/gif'],
  },
  VIDEO: {
    maxBytes: 512 * MB,
    mime: ['video/mp4', 'video/quicktime', 'video/webm'],
    /** Long-form ceiling. Reels and stories apply their own shorter limits. */
    maxSeconds: 60 * 30,
  },
  AUDIO: {
    maxBytes: 20 * MB,
    mime: ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg'],
  },
  FILE: {
    maxBytes: 25 * MB,
    mime: [
      'application/pdf',
      'text/plain',
      'application/zip',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ],
  },
} as const;

export type UploadKind = keyof typeof uploadRules;

/** Output renditions produced by the worker. */
export const mediaVariants = {
  image: [
    { name: 'thumb', width: 320 },
    { name: 'medium', width: 960 },
    { name: 'large', width: 1920 },
  ],
  avatar: [
    { name: 'thumb', width: 96 },
    { name: 'medium', width: 320 },
  ],
  video: [
    { name: '480p', height: 480, videoBitrateK: 1000 },
    { name: '720p', height: 720, videoBitrateK: 2500 },
  ],
} as const;

/** Fixed-window rate limits: `limit` requests per `windowSec`. */
export const rateLimits = {
  global: { limit: 600, windowSec: 60 },
  authLogin: { limit: 10, windowSec: 60 },
  // Per IP. Generous enough for many people behind one address (an office, a
  // campus, a mobile carrier's NAT) while still making mass sign-up slow.
  authRegister: { limit: 20, windowSec: 3600 },
  authOtp: { limit: 5, windowSec: 600 },
  // College-email sign-up, per IP. A whole campus can sit behind one address
  // (hostel or library Wi-Fi), so these are deliberately roomy; the limits
  // that actually stop abuse are per email address and per code
  // (see `campusConfig.signup`), which no change of IP gets around.
  signupStart: { limit: 30, windowSec: 600 },
  signupVerify: { limit: 60, windowSec: 600 },
  authPasswordReset: { limit: 5, windowSec: 3600 },
  writeContent: { limit: 60, windowSec: 60 },
  createPost: { limit: 30, windowSec: 600 },
  // Starting a community is rare; a handful a day is plenty for one student.
  createCommunity: { limit: 5, windowSec: 86400 },
  follow: { limit: 120, windowSec: 600 },
  message: { limit: 120, windowSec: 60 },
  report: { limit: 20, windowSec: 3600 },
  uploadRequest: { limit: 60, windowSec: 600 },
  search: { limit: 120, windowSec: 60 },
  verificationStart: { limit: 5, windowSec: 86400 },
} as const;

export type RateLimitName = keyof typeof rateLimits;

/** Brute-force / lockout policy for credential logins. */
export const lockoutPolicy = {
  /** Consecutive failures before the account is temporarily locked. */
  maxFailures: 8,
  /** First lock duration; doubles for each subsequent lock, capped below. */
  baseLockMinutes: 15,
  maxLockMinutes: 24 * 60,
} as const;

/** Feed ranking tunables (see packages/feed). */
export const feedConfig = {
  candidateLimit: 500,
  snapshotTtlSec: 600,
  inNetworkWindowHours: 72,
  outOfNetworkWindowHours: 48,
  trendingWindowHours: 48,
  /**
   * Home looks this far back for photos and videos from the viewer's campus
   * and communities: one college posts far less than a whole network.
   */
  campusWindowHours: 24 * 14,
  /** Max posts from one author within any window of `authorWindow` slots. */
  maxPerAuthorInWindow: 2,
  authorWindow: 10,
  /** Hard cap on a single author's posts within one generated snapshot. */
  maxPerAuthorPerSnapshot: 8,
} as const;

export const verificationConfig = {
  /** How long a started attempt may wait for the provider before expiring. */
  attemptTtlMinutes: 30,
  /** Verified identities are re-checked after this long (provider permitting). */
  identityValidityDays: 730,
  /** Failed attempts allowed in a rolling 24h before RETRY is throttled. */
  maxAttemptsPerDay: 5,
  consentVersion: '2026-10-01',
} as const;

export const moderationConfig = {
  /** Distinct reports on one target that auto-escalate case priority. */
  escalateAtReports: 3,
  /** Distinct reports that auto-hide content pending human review. */
  autoHideAtReports: 8,
  /** Strikes (warnings + removals) in 90 days before suggesting suspension. */
  strikesForSuspension: 3,
  defaultTempSuspensionDays: 7,
  defaultRestrictionDays: 7,
} as const;

/** Versions of the legal notices a user consents to at sign-up. */
export const legalVersions = {
  terms: '2026-10-02',
  privacy: '2026-10-02',
} as const;

/** College membership and college-email sign-up. */
export const campusConfig = {
  /** Month (1–12) in which a new academic year begins. India: June. */
  academicYearStartMonth: 6,
  signup: {
    codeDigits: 6,
    codeTtlMinutes: 10,
    /** Wrong guesses allowed before a code is burned. */
    maxAttempts: 5,
    /** Minimum gap between two codes sent to the same address. */
    resendCooldownSec: 60,
    /** Codes one address may be sent in a rolling hour. */
    maxCodesPerHour: 5,
    /** How long a confirmed address may take to finish creating the account. */
    ticketTtlMinutes: 30,
  },
} as const;

/** Lifetimes of single-use tokens and one-time codes. */
export const tokenTtl = {
  /** The 6-digit code that confirms an email address on an existing account. */
  emailVerifyMinutes: 15,
  passwordResetMinutes: 60,
  phoneOtpMinutes: 10,
  recoveryMinutes: 15,
  /** Wrong guesses allowed before a one-time code is burned. */
  otpMaxAttempts: 5,
} as const;
