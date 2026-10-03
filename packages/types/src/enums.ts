/**
 * Enum values shared by the API and the web app. They mirror the Prisma enums
 * but are declared independently so the browser bundle never imports Prisma.
 * packages/database/src/contracts.test.ts fails if the two ever drift apart.
 */

export const ACCOUNT_TYPES = ['PERSONAL', 'CREATOR', 'BUSINESS', 'ORGANIZATION'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const USER_STATUSES = ['ACTIVE', 'SUSPENDED', 'BANNED', 'DEACTIVATED', 'PENDING_DELETION'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const VERIFICATION_TYPES = ['IDENTITY', 'BUSINESS', 'CREATOR'] as const;
export type VerificationType = (typeof VERIFICATION_TYPES)[number];

export const VERIFICATION_STATUSES = [
  'NOT_STARTED',
  'PENDING',
  'VERIFIED',
  'FAILED',
  'EXPIRED',
  'RETRY_REQUIRED',
] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export const AUDIENCE_SETTINGS = ['EVERYONE', 'FOLLOWERS', 'NOBODY'] as const;
export type AudienceSetting = (typeof AUDIENCE_SETTINGS)[number];

export const POST_VISIBILITIES = ['PUBLIC', 'FOLLOWERS', 'ONLY_ME'] as const;
export type PostVisibility = (typeof POST_VISIBILITIES)[number];

export const POST_TYPES = ['TEXT', 'IMAGE', 'VIDEO', 'REEL', 'LINK', 'POLL'] as const;
export type PostType = (typeof POST_TYPES)[number];

export const CONTENT_STATUSES = ['ACTIVE', 'PROCESSING', 'HELD', 'REMOVED'] as const;
export type ContentStatus = (typeof CONTENT_STATUSES)[number];

export const MEDIA_KINDS = ['IMAGE', 'VIDEO', 'GIF', 'AUDIO', 'FILE'] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

export const MEDIA_PURPOSES = ['POST', 'STORY', 'MESSAGE', 'AVATAR', 'COVER'] as const;
export type MediaPurpose = (typeof MEDIA_PURPOSES)[number];

export const MEDIA_STATUSES = ['PENDING_UPLOAD', 'UPLOADED', 'PROCESSING', 'READY', 'FAILED', 'REJECTED'] as const;
export type MediaStatus = (typeof MEDIA_STATUSES)[number];

export const REACTION_TYPES = ['LOVE', 'LAUGH', 'WOW', 'SAD', 'ANGRY', 'CLAP'] as const;
export type ReactionType = (typeof REACTION_TYPES)[number];

export const REACTION_EMOJI: Record<ReactionType, string> = {
  LOVE: '😍',
  LAUGH: '😂',
  WOW: '😮',
  SAD: '😢',
  ANGRY: '😠',
  CLAP: '👏',
};

export const HIDE_REASONS = ['HIDDEN', 'NOT_INTERESTED'] as const;
export type HideReason = (typeof HIDE_REASONS)[number];

export const STORY_TYPES = ['IMAGE', 'VIDEO', 'TEXT'] as const;
export type StoryType = (typeof STORY_TYPES)[number];

export const STORY_BACKGROUNDS = ['marigold', 'peacock', 'dusk', 'monsoon', 'charcoal'] as const;
export type StoryBackground = (typeof STORY_BACKGROUNDS)[number];

/** Emoji allowed as quick reactions on stories and messages. */
export const QUICK_EMOJI = ['❤️', '😂', '😮', '😢', '🙏', '👍', '🔥', '👏'] as const;

export const CONVERSATION_TYPES = ['DIRECT', 'GROUP'] as const;
export type ConversationType = (typeof CONVERSATION_TYPES)[number];

export const MEMBER_ROLES = ['OWNER', 'ADMIN', 'MEMBER'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export const MEMBER_STATUSES = ['ACTIVE', 'REQUEST', 'DECLINED', 'LEFT', 'REMOVED'] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];

export const MESSAGE_TYPES = ['TEXT', 'IMAGE', 'VIDEO', 'FILE', 'VOICE', 'SYSTEM', 'STORY_REPLY'] as const;
export type MessageType = (typeof MESSAGE_TYPES)[number];

export const NOTIFICATION_TYPES = [
  'LIKE',
  'REACTION',
  'COMMENT',
  'REPLY',
  'COMMENT_LIKE',
  'FOLLOW',
  'FOLLOW_REQUEST',
  'FOLLOW_ACCEPTED',
  'MENTION',
  'REPOST',
  'QUOTE',
  'MESSAGE',
  'STORY_REACTION',
  'VERIFICATION',
  'MODERATION',
  'SYSTEM',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const REPORT_TARGET_TYPES = ['POST', 'COMMENT', 'ACCOUNT', 'MESSAGE', 'VIDEO', 'PROFILE'] as const;
export type ReportTargetType = (typeof REPORT_TARGET_TYPES)[number];

export const REPORT_REASONS = [
  'SPAM',
  'HARASSMENT',
  'HATE',
  'VIOLENCE',
  'SEXUAL_CONTENT',
  'IMPERSONATION',
  'FRAUD',
  'MISINFORMATION',
  'COPYRIGHT',
  'OTHER',
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

export const REPORT_REASON_LABELS: Record<ReportReason, string> = {
  SPAM: 'Spam',
  HARASSMENT: 'Harassment or bullying',
  HATE: 'Hate speech',
  VIOLENCE: 'Violence or threats',
  SEXUAL_CONTENT: 'Sexual content',
  IMPERSONATION: 'Impersonation',
  FRAUD: 'Fraud or scam',
  MISINFORMATION: 'Misinformation',
  COPYRIGHT: 'Copyright violation',
  OTHER: 'Something else',
};

export const REPORT_STATUSES = ['OPEN', 'IN_REVIEW', 'RESOLVED', 'DISMISSED'] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export const CASE_STATUSES = ['QUEUED', 'IN_REVIEW', 'RESOLVED', 'DISMISSED'] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

export const CASE_DECISIONS = ['VIOLATION', 'NO_VIOLATION'] as const;
export type CaseDecision = (typeof CASE_DECISIONS)[number];

export const MODERATION_ACTION_TYPES = [
  'NO_ACTION',
  'WARNING',
  'CONTENT_REMOVAL',
  'COMMENT_RESTRICTION',
  'ACCOUNT_RESTRICTION',
  'TEMPORARY_SUSPENSION',
  'PERMANENT_SUSPENSION',
  'USER_BAN',
  'CONTENT_RESTORED',
  'SUSPENSION_LIFTED',
] as const;
export type ModerationActionType = (typeof MODERATION_ACTION_TYPES)[number];

/** Actions a reviewer may choose when deciding a case. */
export const ENFORCEMENT_ACTIONS = [
  'WARNING',
  'CONTENT_REMOVAL',
  'COMMENT_RESTRICTION',
  'ACCOUNT_RESTRICTION',
  'TEMPORARY_SUSPENSION',
  'PERMANENT_SUSPENSION',
  'USER_BAN',
] as const;
export type EnforcementAction = (typeof ENFORCEMENT_ACTIONS)[number];

export const RULE_TYPES = [
  'KEYWORD',
  'REGEX',
  'LINK_LIMIT',
  'MENTION_LIMIT',
  'HASHTAG_LIMIT',
  'DUPLICATE_CONTENT',
  'NEW_ACCOUNT_LINK',
] as const;
export type RuleType = (typeof RULE_TYPES)[number];

export const RULE_ACTIONS = ['FLAG', 'HOLD', 'REJECT'] as const;
export type RuleAction = (typeof RULE_ACTIONS)[number];

export const RULE_TARGETS = ['POST', 'COMMENT', 'MESSAGE', 'PROFILE'] as const;
export type RuleTarget = (typeof RULE_TARGETS)[number];

export const ADMIN_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MODERATOR', 'SUPPORT', 'ANALYST'] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

/** A member's role inside their college. Set by the server only. */
export const COLLEGE_ROLES = ['STUDENT', 'MODERATOR', 'COLLEGE_ADMIN'] as const;
export type CollegeRole = (typeof COLLEGE_ROLES)[number];

export const COLLEGE_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export type CollegeStatus = (typeof COLLEGE_STATUSES)[number];

export const COMMUNITY_CATEGORIES = ['ACADEMICS', 'CAREERS', 'CLUBS', 'EVENTS', 'SPORTS', 'TECH', 'ARTS', 'GENERAL'] as const;
export type CommunityCategory = (typeof COMMUNITY_CATEGORIES)[number];

export const COMMUNITY_CATEGORY_LABELS: Record<CommunityCategory, string> = {
  ACADEMICS: 'Academics',
  CAREERS: 'Careers & placements',
  CLUBS: 'Clubs',
  EVENTS: 'Events',
  SPORTS: 'Sports',
  TECH: 'Tech',
  ARTS: 'Arts & culture',
  GENERAL: 'General',
};

/** A student's standing inside one community. OWNER is whoever started it. */
export const COMMUNITY_ROLES = ['MEMBER', 'MODERATOR', 'OWNER'] as const;
export type CommunityRole = (typeof COMMUNITY_ROLES)[number];

export const SUSPENSION_TYPES = ['TEMPORARY', 'PERMANENT', 'BAN'] as const;
export type SuspensionType = (typeof SUSPENSION_TYPES)[number];

/** Product analytics events the client and server are allowed to record. */
export const ANALYTICS_EVENTS = [
  'signup',
  'login',
  'follow',
  'unfollow',
  'post_created',
  'post_viewed',
  'like',
  'comment',
  'repost',
  'share',
  'bookmark',
  'message_sent',
  'verification_started',
  'verification_completed',
  'report_created',
] as const;
export type AnalyticsEventName = (typeof ANALYTICS_EVENTS)[number];
