import { z } from 'zod';
import { limits, uploadRules } from '@app/config/limits';
import {
  ACCOUNT_TYPES,
  ADMIN_ROLES,
  ANALYTICS_EVENTS,
  AUDIENCE_SETTINGS,
  CASE_DECISIONS,
  COMMUNITY_CATEGORIES,
  ENFORCEMENT_ACTIONS,
  HIDE_REASONS,
  MEDIA_KINDS,
  MEDIA_PURPOSES,
  POST_VISIBILITIES,
  QUICK_EMOJI,
  REACTION_TYPES,
  REPORT_REASONS,
  REPORT_TARGET_TYPES,
  RULE_ACTIONS,
  RULE_TARGETS,
  RULE_TYPES,
  STORY_BACKGROUNDS,
  STORY_TYPES,
} from './enums';
import { collegeEmailProblem } from './campus';
import { COMMUNITY_SLUG_MAX, COMMUNITY_SLUG_PATTERN } from './community';
import { normalizePhone, safeHttpUrl, sanitizeLine, sanitizeText } from './text';

/**
 * Request schemas. The API validates every body / query with these and the
 * web app reuses them for form validation, so client and server can never
 * disagree about what is acceptable.
 */

// ------------------------------------------------------------- primitives --

export const idSchema = z.uuid('Invalid id');

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(limits.username.pattern, 'Use 3–24 lowercase letters, numbers or underscores');

const RESERVED_USERNAMES = new Set([
  'admin', 'administrator', 'root', 'support', 'help', 'real', 'official', 'moderator', 'staff', 'system',
  'api', 'login', 'register', 'verify', 'home', 'explore', 'search', 'profile', 'post', 'messages',
  'notifications', 'bookmarks', 'settings', 'creator', 'business', 'privacy', 'terms', 'reels', 'stories',
  'hashtag', 'me', 'null', 'undefined', 'everyone', 'here', 'onboarding', 'campus', 'college', 'communities',
  'events', 'opportunities', 'student', 'anonymous',
]);

export const newUsernameSchema = usernameSchema.refine((u) => !RESERVED_USERNAMES.has(u), 'That username is reserved');

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email('Enter a valid email address'));

export const phoneSchema = z
  .string()
  .trim()
  .transform((v, ctx) => {
    const normalized = normalizePhone(v);
    if (!normalized) {
      ctx.addIssue({ code: 'custom', message: 'Enter a valid mobile number, e.g. +91 98765 43210' });
      return z.NEVER;
    }
    return normalized;
  });

export const passwordSchema = z
  .string()
  .min(limits.password.min, `Use at least ${limits.password.min} characters`)
  .max(limits.password.max, `Use at most ${limits.password.max} characters`);

const line = (max: number, min = 0) =>
  z
    .string()
    .transform(sanitizeLine)
    .pipe(z.string().min(min, min ? 'This field is required' : undefined).max(max, `Use at most ${max} characters`));

const text = (max: number, min = 0) =>
  z
    .string()
    .transform(sanitizeText)
    .pipe(z.string().min(min, min ? 'This field is required' : undefined).max(max, `Use at most ${max} characters`));

const optionalUrl = z
  .string()
  .trim()
  .max(300)
  .transform((v, ctx) => {
    if (v === '') return null;
    const url = safeHttpUrl(v);
    if (!url) {
      ctx.addIssue({ code: 'custom', message: 'Enter a valid http(s) link' });
      return z.NEVER;
    }
    return url;
  });

const quickEmoji = z.enum(QUICK_EMOJI);

export const cursorQuery = z.object({
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(limits.pagination.maxPageSize).default(limits.pagination.defaultPageSize),
});
export type CursorQuery = z.infer<typeof cursorQuery>;

// -------------------------------------------------------------------- auth --

/**
 * A college email address. Whether its domain belongs to a college that is
 * accepting students is decided by the API against the database; this only
 * checks the shape, and refuses "+tag" aliases of the same inbox.
 */
export const collegeEmailSchema = emailSchema.superRefine((value, ctx) => {
  const problem = collegeEmailProblem(value);
  if (problem) ctx.addIssue({ code: 'custom', message: problem });
});

const otpCode = z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code');

/**
 * College-email sign-up, in three requests: ask for a code, confirm it, then
 * create the account.
 *
 * These are *strict* objects on purpose. The college, the verified state and
 * the role are all decided by the server from the confirmed address, so a
 * body that tries to supply `collegeId`, `verified`, `role` or anything else
 * is rejected outright instead of being quietly ignored.
 */
export const signupStartSchema = z.strictObject({ email: collegeEmailSchema });
export type SignupStartInput = z.infer<typeof signupStartSchema>;

export const signupVerifySchema = z.strictObject({ email: collegeEmailSchema, code: otpCode });
export type SignupVerifyInput = z.infer<typeof signupVerifySchema>;

export const signupCompleteSchema = z.strictObject({
  /** Proof that the code was confirmed, from the verify step. */
  signupToken: z.string().min(20).max(200),
  username: newUsernameSchema,
  displayName: line(limits.displayName.max, limits.displayName.min),
  password: passwordSchema,
  acceptTerms: z.literal(true, 'You must accept the Terms and Privacy Policy'),
});
export type SignupCompleteInput = z.infer<typeof signupCompleteSchema>;

/** Department, course and year: ids are checked against the member's own college. */
export const onboardingSchema = z.strictObject({
  departmentId: idSchema,
  courseId: idSchema,
  yearOfStudy: z.coerce.number().int('Choose your year').min(1, 'Choose your year').max(8, 'Choose your year'),
});
export type OnboardingInput = z.infer<typeof onboardingSchema>;

export const loginSchema = z.object({
  /** Email, mobile number or username. */
  identifier: z.string().trim().min(1, 'Enter your email, mobile number or username').max(254),
  password: z.string().min(1, 'Enter your password').max(limits.password.max),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const verifyEmailSchema = z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code') });
export const verifyPhoneSchema = z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code') });
export const addPhoneSchema = z.object({ phone: phoneSchema });
export const addEmailSchema = z.object({ email: emailSchema });

export const forgotPasswordSchema = z.object({ email: emailSchema });
export const resetPasswordSchema = z.object({ token: z.string().min(20).max(200), password: passwordSchema });
export const changePasswordSchema = z.object({
  /** Empty only for accounts that have no password yet (e.g. Google sign-in). */
  currentPassword: z.string().max(limits.password.max).default(''),
  newPassword: passwordSchema,
});

export const recoveryStartSchema = z.object({ identifier: z.string().trim().min(1).max(254) });
export const recoveryCompleteSchema = z.object({
  identifier: z.string().trim().min(1).max(254),
  code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code'),
  password: passwordSchema,
});

export const googleSignInSchema = z.object({ idToken: z.string().min(20).max(4096) });

// ----------------------------------------------------------------- profile --

export const updateProfileSchema = z
  .object({
    displayName: line(limits.displayName.max, limits.displayName.min),
    bio: text(limits.bio.max),
    website: optionalUrl,
    location: line(60).transform((v) => (v === '' ? null : v)),
    category: line(40).transform((v) => (v === '' ? null : v)),
    contactEmail: z.union([z.literal('').transform(() => null), emailSchema]),
    avatarMediaId: idSchema.nullable(),
    coverMediaId: idSchema.nullable(),
  })
  .partial();
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

export const changeUsernameSchema = z.object({ username: newUsernameSchema });
export const changeAccountTypeSchema = z.object({ accountType: z.enum(ACCOUNT_TYPES) });

const notificationPref = z.object({ inApp: z.boolean(), push: z.boolean(), email: z.boolean() });

export const updateSettingsSchema = z
  .object({
    language: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/),
    theme: z.enum(['system', 'light', 'dark']),
    autoplayVideos: z.boolean(),
    showSensitiveContent: z.boolean(),
    notificationPrefs: z.record(z.string().max(40), notificationPref),
  })
  .partial();
export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;

export const updatePrivacySchema = z
  .object({
    isPrivate: z.boolean(),
    hideLikes: z.boolean(),
    hideFollowerList: z.boolean(),
    messagePermission: z.enum(AUDIENCE_SETTINGS),
    mentionPermission: z.enum(AUDIENCE_SETTINGS),
    tagPermission: z.enum(AUDIENCE_SETTINGS),
    commentPermission: z.enum(AUDIENCE_SETTINGS),
    searchVisible: z.boolean(),
    activityVisible: z.boolean(),
    showAcademicInfo: z.boolean(),
  })
  .partial();
export type UpdatePrivacyInput = z.infer<typeof updatePrivacySchema>;

export const deleteAccountSchema = z.object({
  password: z.string().max(limits.password.max).optional(),
  confirm: z.literal('DELETE', 'Type DELETE to confirm'),
});

/** Deactivation is reversible (signing in again reactivates), so a password is enough. */
export const deactivateAccountSchema = z.object({ password: z.string().max(limits.password.max).optional() });

export const pushSubscriptionSchema = z.object({
  endpoint: z.url().max(1000),
  keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
});

// ------------------------------------------------------------------- media --

export const uploadRequestSchema = z
  .object({
    kind: z.enum(MEDIA_KINDS),
    purpose: z.enum(MEDIA_PURPOSES),
    mimeType: z.string().max(100),
    sizeBytes: z.number().int().positive(),
    fileName: z.string().max(200).optional(),
    altText: line(300).optional(),
  })
  .superRefine((v, ctx) => {
    const rule = uploadRules[v.kind];
    if (!(rule.mime as readonly string[]).includes(v.mimeType)) {
      ctx.addIssue({ code: 'custom', path: ['mimeType'], message: `Unsupported file type for ${v.kind.toLowerCase()}` });
    }
    if (v.sizeBytes > rule.maxBytes) {
      ctx.addIssue({
        code: 'custom',
        path: ['sizeBytes'],
        message: `File is too large (max ${Math.round(rule.maxBytes / (1024 * 1024))} MB)`,
      });
    }
    if ((v.purpose === 'AVATAR' || v.purpose === 'COVER') && v.kind !== 'IMAGE') {
      ctx.addIssue({ code: 'custom', path: ['kind'], message: 'Profile photos must be images' });
    }
    if ((v.kind === 'FILE' || v.kind === 'AUDIO') && v.purpose !== 'MESSAGE') {
      ctx.addIssue({ code: 'custom', path: ['kind'], message: 'Files and voice notes can only be sent in messages' });
    }
  });
export type UploadRequestInput = z.infer<typeof uploadRequestSchema>;

// ------------------------------------------------------------------- posts --

export const pollInputSchema = z.object({
  options: z
    .array(line(limits.poll.optionMaxLength, 1))
    .min(limits.poll.minOptions, `Add at least ${limits.poll.minOptions} options`)
    .max(limits.poll.maxOptions, `Use at most ${limits.poll.maxOptions} options`)
    .refine((opts) => new Set(opts.map((o) => o.toLowerCase())).size === opts.length, 'Options must be different'),
  durationHours: z.number().int().min(1).max(limits.poll.maxDurationHours).default(24),
});

export const createPostSchema = z
  .object({
    content: text(limits.post.maxLength).default(''),
    visibility: z.enum(POST_VISIBILITIES).default('PUBLIC'),
    mediaIds: z.array(idSchema).max(limits.post.maxMedia).default([]),
    poll: pollInputSchema.optional(),
    quotedPostId: idSchema.optional(),
    linkUrl: optionalUrl.optional(),
    isSensitive: z.boolean().default(false),
    commentsDisabled: z.boolean().default(false),
    /** Publish a single vertical video as a reel. */
    asReel: z.boolean().default(false),
    audioTitle: line(80).optional(),
  })
  .superRefine((v, ctx) => {
    const hasBody = v.content.length > 0 || v.mediaIds.length > 0 || Boolean(v.poll) || Boolean(v.quotedPostId);
    if (!hasBody) ctx.addIssue({ code: 'custom', path: ['content'], message: 'Write something or add media' });
    if (v.poll && v.mediaIds.length > 0) {
      ctx.addIssue({ code: 'custom', path: ['poll'], message: 'A poll cannot have media attached' });
    }
    if (v.poll && v.content.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['content'], message: 'Ask a question for your poll' });
    }
    if (v.asReel && v.mediaIds.length !== 1) {
      ctx.addIssue({ code: 'custom', path: ['mediaIds'], message: 'A reel needs exactly one video' });
    }
  });
export type CreatePostInput = z.input<typeof createPostSchema>;

export const updatePostSchema = z
  .object({
    content: text(limits.post.maxLength),
    visibility: z.enum(POST_VISIBILITIES),
    isSensitive: z.boolean(),
    commentsDisabled: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export const reactionSchema = z.object({ type: z.enum(REACTION_TYPES) });
export const hidePostSchema = z.object({ reason: z.enum(HIDE_REASONS).default('HIDDEN') });
export const pollVoteSchema = z.object({ optionId: idSchema });
export const postViewsSchema = z.object({ postIds: z.array(idSchema).min(1).max(50) });

export const createCommentSchema = z.object({
  content: text(limits.comment.maxLength, 1),
  parentId: idSchema.optional(),
});
export type CreateCommentInput = z.infer<typeof createCommentSchema>;
export const updateCommentSchema = z.object({ content: text(limits.comment.maxLength, 1) });

export const bookmarkSchema = z.object({ collectionId: idSchema.nullable().optional() });
export const collectionSchema = z.object({ name: line(limits.bookmarkCollections.nameMax, 1) });

export const profilePostsQuery = cursorQuery.extend({
  tab: z.enum(['posts', 'media', 'likes', 'reposts']).default('posts'),
});

export const hashtagPostsQuery = cursorQuery.extend({ sort: z.enum(['top', 'recent']).default('top') });

// ------------------------------------------------------------- communities --

/** Name, description and category. The college, slug and counters are the server's. */
export const createCommunitySchema = z.strictObject({
  name: line(limits.community.nameMax, limits.community.nameMin),
  description: text(limits.community.descriptionMax).default(''),
  category: z.enum(COMMUNITY_CATEGORIES).default('GENERAL'),
});
export type CreateCommunityInput = z.input<typeof createCommunitySchema>;

export const updateCommunitySchema = z
  .strictObject({
    name: line(limits.community.nameMax, limits.community.nameMin),
    description: text(limits.community.descriptionMax),
    category: z.enum(COMMUNITY_CATEGORIES),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateCommunityInput = z.input<typeof updateCommunitySchema>;

export const communityParams = z.object({
  slug: z.string().trim().toLowerCase().max(COMMUNITY_SLUG_MAX).regex(COMMUNITY_SLUG_PATTERN, 'Invalid community'),
});

export const communityListQuery = cursorQuery.extend({
  /** `joined`: only communities the caller is a member of. */
  filter: z.enum(['all', 'joined']).default('all'),
  q: z.string().trim().max(50).optional(),
});

/** `new`: latest first. `top`: most discussed in the last 30 days. Pinned posts are listed separately. */
export const communityPostsQuery = cursorQuery.extend({ sort: z.enum(['new', 'top']).default('new') });

/** Appoint or stand down a moderator. Ownership is never transferred this way. */
export const communityRoleSchema = z.strictObject({ role: z.enum(['MEMBER', 'MODERATOR']) });

// ------------------------------------------------------------------ search --

export const searchQuery = cursorQuery.extend({
  q: z.string().trim().min(1, 'Type something to search').max(100),
  type: z.enum(['all', 'users', 'posts', 'hashtags', 'comments']).default('all'),
});

// ----------------------------------------------------------------- stories --

export const createStorySchema = z
  .object({
    type: z.enum(STORY_TYPES),
    mediaId: idSchema.optional(),
    text: text(limits.story.textMaxLength).optional(),
    background: z.enum(STORY_BACKGROUNDS).optional(),
    visibility: z.enum(['PUBLIC', 'FOLLOWERS']).default('FOLLOWERS'),
  })
  .superRefine((v, ctx) => {
    if (v.type === 'TEXT' && !v.text) ctx.addIssue({ code: 'custom', path: ['text'], message: 'Write something' });
    if (v.type !== 'TEXT' && !v.mediaId) {
      ctx.addIssue({ code: 'custom', path: ['mediaId'], message: 'Attach a photo or video' });
    }
  });
export type CreateStoryInput = z.input<typeof createStorySchema>;

export const storyReactionSchema = z.object({ emoji: quickEmoji });
export const storyReplySchema = z.object({ content: text(limits.message.maxLength, 1) });
export const storyHiddenUsersSchema = z.object({ userIds: z.array(idSchema).max(500) });

// --------------------------------------------------------------- messaging --

export const createConversationSchema = z
  .object({
    type: z.enum(['DIRECT', 'GROUP']),
    userIds: z.array(idSchema).min(1).max(limits.group.maxMembers - 1),
    title: line(limits.group.titleMax).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.type === 'DIRECT' && v.userIds.length !== 1) {
      ctx.addIssue({ code: 'custom', path: ['userIds'], message: 'A direct chat has exactly one other person' });
    }
    if (v.type === 'GROUP' && !v.title) {
      ctx.addIssue({ code: 'custom', path: ['title'], message: 'Give the group a name' });
    }
  });

export const sendMessageSchema = z
  .object({
    content: text(limits.message.maxLength).default(''),
    mediaIds: z.array(idSchema).max(limits.message.maxMedia).default([]),
    replyToId: idSchema.optional(),
    /** Client-generated idempotency key; retries with the same key are no-ops. */
    clientId: z.string().min(8).max(64).optional(),
  })
  .refine((v) => v.content.length > 0 || v.mediaIds.length > 0, {
    message: 'A message needs text or an attachment',
    path: ['content'],
  });
export type SendMessageInput = z.input<typeof sendMessageSchema>;

export const editMessageSchema = z.object({ content: text(limits.message.maxLength, 1) });
export const messageReactionSchema = z.object({ emoji: quickEmoji });
export const forwardMessageSchema = z.object({ conversationIds: z.array(idSchema).min(1).max(10) });
export const markReadSchema = z.object({ messageId: idSchema.optional() });
export const updateConversationSchema = z
  .object({ title: line(limits.group.titleMax, 1), muted: z.boolean() })
  .partial();
export const addMembersSchema = z.object({ userIds: z.array(idSchema).min(1).max(50) });
export const conversationsQuery = cursorQuery.extend({ filter: z.enum(['inbox', 'requests']).default('inbox') });
export const messageSearchQuery = cursorQuery.extend({
  q: z.string().trim().min(2).max(100),
  conversationId: idSchema.optional(),
});

// ----------------------------------------------------------- notifications --

export const notificationsQuery = cursorQuery.extend({
  filter: z.enum(['all', 'mentions', 'unread']).default('all'),
});

// ------------------------------------------------------------ verification --

export const startIdentityVerificationSchema = z.object({
  /** Explicit, informed consent is mandatory before any provider call. */
  consent: z.literal(true, 'Consent is required to start identity verification'),
  consentVersion: z.string().max(40),
});

export const verificationCallbackSchema = z.object({
  attemptId: idSchema,
  state: z.string().min(20).max(200),
});

export const verificationApplicationSchema = z.object({
  note: text(500).optional(),
});

/** DEVELOPMENT ONLY: outcome chosen on the mock provider's page. */
export const mockVerificationSchema = z.object({
  outcome: z.enum(['approve', 'reject', 'cancel']),
  /** Which fictional test persona "completed" verification. */
  persona: z.enum(['persona-a', 'persona-b', 'persona-c']).default('persona-a'),
});

// ----------------------------------------------------------------- reports --

export const createReportSchema = z.object({
  targetType: z.enum(REPORT_TARGET_TYPES),
  targetId: idSchema,
  reason: z.enum(REPORT_REASONS),
  details: text(limits.report.detailsMax).optional(),
});
export type CreateReportInput = z.infer<typeof createReportSchema>;

// -------------------------------------------------------------- moderation --

export const enforcementSchema = z.object({
  type: z.enum(ENFORCEMENT_ACTIONS),
  /** Required for temporary suspensions and restrictions. */
  durationDays: z.number().int().min(1).max(365).optional(),
});

export const decideCaseSchema = z
  .object({
    decision: z.enum(CASE_DECISIONS),
    reason: text(1000, 3),
    actions: z.array(enforcementSchema).max(4).default([]),
  })
  .superRefine((v, ctx) => {
    if (v.decision === 'NO_VIOLATION' && v.actions.length > 0) {
      ctx.addIssue({ code: 'custom', path: ['actions'], message: 'No actions apply when there is no violation' });
    }
    if (v.decision === 'VIOLATION' && v.actions.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['actions'], message: 'Choose at least one action' });
    }
    const types = v.actions.map((a) => a.type);
    if (new Set(types).size !== types.length) {
      ctx.addIssue({ code: 'custom', path: ['actions'], message: 'Each action can be applied once' });
    }
  });
export type DecideCaseInput = z.input<typeof decideCaseSchema>;

export const casesQuery = cursorQuery.extend({
  status: z.enum(['QUEUED', 'IN_REVIEW', 'RESOLVED', 'DISMISSED', 'OPEN']).default('OPEN'),
  mine: z.coerce.boolean().optional(),
});

export const moderationRuleSchema = z.object({
  name: line(80, 3),
  description: text(300).default(''),
  type: z.enum(RULE_TYPES),
  config: z.record(z.string(), z.unknown()).default({}),
  action: z.enum(RULE_ACTIONS).default('FLAG'),
  severity: z.number().int().min(1).max(5).default(1),
  appliesTo: z.array(z.enum(RULE_TARGETS)).min(1).default(['POST', 'COMMENT']),
  enabled: z.boolean().default(true),
});
export type ModerationRuleInput = z.input<typeof moderationRuleSchema>;

/**
 * Partial update of a rule. Declared separately, with NO defaults: applying
 * the create schema's defaults to a PATCH would silently reset every field
 * the caller did not send (action, severity, config, …).
 */
export const moderationRuleUpdateSchema = z
  .object({
    name: line(80, 3),
    description: text(300),
    type: z.enum(RULE_TYPES),
    config: z.record(z.string(), z.unknown()),
    action: z.enum(RULE_ACTIONS),
    severity: z.number().int().min(1).max(5),
    appliesTo: z.array(z.enum(RULE_TARGETS)).min(1),
    enabled: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

// ------------------------------------------------------------------- admin --

export const adminListQuery = cursorQuery.extend({
  q: z.string().trim().max(100).optional(),
  status: z.string().max(40).optional(),
});

export const adminSuspendSchema = z.object({
  type: z.enum(['TEMPORARY', 'PERMANENT', 'BAN']),
  reason: text(500, 3),
  durationDays: z.number().int().min(1).max(365).optional(),
});

export const adminReasonSchema = z.object({ reason: text(500, 3) });

export const adminVerificationDecisionSchema = z.object({
  approve: z.boolean(),
  reason: text(500, 3),
});

export const adminStaffSchema = z.object({
  username: usernameSchema,
  role: z.enum(ADMIN_ROLES),
});

export const adminStaffUpdateSchema = z
  .object({ role: z.enum(ADMIN_ROLES), isActive: z.boolean() })
  .partial();

export const adminConfigSchema = z.object({ value: z.unknown() });
export const adminHashtagSchema = z.object({ isBlocked: z.boolean() });
export const adminAnalyticsQuery = z.object({ days: z.coerce.number().int().min(1).max(180).default(30) });

// --------------------------------------------------------------- analytics --

/**
 * Client analytics. `properties` is restricted to a small allow-list of
 * non-identifying keys with scalar values; anything else is rejected rather
 * than silently stored.
 */
export const ANALYTICS_PROPERTY_KEYS = ['surface', 'postId', 'postType', 'feed', 'position', 'method', 'targetType'] as const;

const analyticsProperties = z
  .record(z.string(), z.union([z.string().max(64), z.number(), z.boolean()]))
  .refine(
    (props) => Object.keys(props).every((k) => (ANALYTICS_PROPERTY_KEYS as readonly string[]).includes(k)),
    'Unknown analytics property',
  )
  .default({});

export const trackEventsSchema = z.object({
  events: z
    .array(z.object({ name: z.enum(ANALYTICS_EVENTS), properties: analyticsProperties }))
    .min(1)
    .max(50),
});
