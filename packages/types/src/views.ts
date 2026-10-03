import type {
  AccountType,
  AdminRole,
  CollegeRole,
  CommunityCategory,
  CommunityRole,
  AudienceSetting,
  CaseDecision,
  CaseStatus,
  ContentStatus,
  ConversationType,
  MediaKind,
  MediaStatus,
  MemberRole,
  MemberStatus,
  MessageType,
  ModerationActionType,
  NotificationType,
  PostType,
  PostVisibility,
  ReactionType,
  ReportReason,
  ReportStatus,
  ReportTargetType,
  RuleAction,
  RuleType,
  StoryType,
  SuspensionType,
  UserStatus,
  VerificationStatus,
  VerificationType,
} from './enums';

/**
 * Response shapes ("views") returned by the API. They are the public contract:
 * nothing here may carry credentials, contact details of other users or any
 * verification data beyond the boolean badges.
 */

// ---------------------------------------------------------------- envelope --

export interface ApiSuccess<T> {
  ok: true;
  data: T;
}

export interface ApiErrorBody {
  ok: false;
  error: {
    code: string;
    message: string;
    /** Field-level validation problems, keyed by dotted path. */
    details?: Record<string, string[]>;
    requestId: string;
  };
}

export type ApiResponse<T> = ApiSuccess<T> | ApiErrorBody;

export interface Page<T> {
  items: T[];
  /** Opaque cursor for the next page, or null when there is nothing more. */
  nextCursor: string | null;
}

// ------------------------------------------------------------------- media --

export interface MediaVariantView {
  name: string;
  url: string;
  width: number | null;
  height: number | null;
}

export interface MediaView {
  id: string;
  kind: MediaKind;
  status: MediaStatus;
  mimeType: string;
  /** Best general-purpose rendition. Null until processing finishes. */
  url: string | null;
  thumbUrl: string | null;
  posterUrl: string | null;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  altText: string | null;
  originalName: string | null;
  sizeBytes: number;
  variants: MediaVariantView[];
}

// ------------------------------------------------------------------- users --

/** Public-safe verification badges. The only verification data ever exposed. */
export interface Badges {
  /** "Verified Identity ✓" */
  identity: boolean;
  /** Official / business verification. */
  official: boolean;
  creator: boolean;
  /**
   * A verified student: the account proved control of an email address at a
   * participating college. Every campus account has it; staff and seed
   * accounts do not.
   */
  student: boolean;
}

export interface UserSummary {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  accountType: AccountType;
  badges: Badges;
}

// ------------------------------------------------------------------ campus --

export interface CollegeSummary {
  id: string;
  name: string;
  shortName: string | null;
}

/**
 * The signed-in student's own place in their college. Only ever part of
 * `MeView`; what other students may see is `ProfileCampusView`.
 */
export interface CampusView {
  college: CollegeSummary;
  role: CollegeRole;
  /** False until department, course and year have been chosen. */
  onboarded: boolean;
  department: { id: string; name: string } | null;
  course: { id: string; name: string; durationYears: number } | null;
  batch: { startYear: number; endYear: number } | null;
  /** 1-based year of the course right now; null before onboarding or after the batch has finished. */
  yearOfStudy: number | null;
}

/** Academic details shown on a profile to students of the same college. */
export interface ProfileCampusView {
  college: string;
  department: string | null;
  course: string | null;
  /** e.g. "2025–2028" */
  batch: string | null;
  yearOfStudy: number | null;
}

/** What the onboarding screen may offer: this student's college, and nothing else. */
export interface OnboardingOptionsView {
  college: CollegeSummary;
  /** Calendar year the current academic year began in; used to preview the batch. */
  academicYear: number;
  departments: { id: string; name: string; courses: { id: string; name: string; durationYears: number }[] }[];
}

// ------------------------------------------------------------- communities --

/** Enough to label a post with the community it was made in. */
export interface CommunitySummary {
  id: string;
  slug: string;
  name: string;
}

export interface CommunityView extends CommunitySummary {
  description: string;
  category: CommunityCategory;
  memberCount: number;
  postCount: number;
  createdAt: string;
  viewer: {
    /** Null when the viewer has not joined. */
    role: CommunityRole | null;
    /** May pin, unpin and remove posts (community moderators and college staff). */
    canModerate: boolean;
    /** May change the name, description and category, and appoint moderators. */
    canManage: boolean;
  };
}

export interface CommunityMemberView {
  user: UserSummary;
  role: CommunityRole;
  joinedAt: string;
}

export interface SignupStartView {
  sent: true;
  /** How long the emailed code stays valid. */
  expiresInSec: number;
  /** How long before another code may be requested for this address. */
  resendInSec: number;
}

export interface SignupVerifyView {
  /** Single-use proof of a confirmed address; exchanged for the account. */
  signupToken: string;
  expiresInSec: number;
  college: CollegeSummary;
}

export interface RelationshipView {
  following: boolean;
  followedBy: boolean;
  /** The viewer has a pending follow request to this (private) account. */
  requested: boolean;
  blocking: boolean;
  blockedBy: boolean;
  muting: boolean;
  restricting: boolean;
}

export interface UserListItem extends UserSummary {
  bio: string;
  followersCount: number;
  relationship: RelationshipView | null;
  /** Why this account is being suggested, when it is a suggestion. */
  reason?: string;
}

export interface ProfileView extends UserSummary {
  bio: string;
  website: string | null;
  location: string | null;
  category: string | null;
  contactEmail: string | null;
  coverUrl: string | null;
  joinedAt: string;
  followersCount: number;
  followingCount: number;
  postCount: number;
  isPrivate: boolean;
  hideFollowerList: boolean;
  isSelf: boolean;
  /** False when the account is private and the viewer does not follow it. */
  canViewContent: boolean;
  canMessage: boolean;
  relationship: RelationshipView | null;
  mutuals: { count: number; sample: UserSummary[] };
  hasActiveStory: boolean;
  /**
   * College, department and year. Null unless the viewer is a student of the
   * same college (or it is their own profile); the academic fields are also
   * null when the owner has hidden them.
   */
  campus: ProfileCampusView | null;
}

/** The signed-in user's own account. Never returned for anyone else. */
export interface MeView extends UserSummary {
  email: string | null;
  phone: string | null;
  emailVerified: boolean;
  phoneVerified: boolean;
  /** True once at least one contact channel is verified. */
  contactVerified: boolean;
  status: UserStatus;
  hasPassword: boolean;
  createdAt: string;
  adminRole: AdminRole | null;
  deletionScheduledAt: string | null;
  isPrivate: boolean;
  /** Null for accounts that are not students (staff). */
  campus: CampusView | null;
}

export interface SettingsView {
  language: string;
  theme: 'system' | 'light' | 'dark';
  autoplayVideos: boolean;
  showSensitiveContent: boolean;
  notificationPrefs: Record<string, { inApp: boolean; push: boolean; email: boolean }>;
}

export interface PrivacyView {
  isPrivate: boolean;
  hideLikes: boolean;
  hideFollowerList: boolean;
  messagePermission: AudienceSetting;
  mentionPermission: AudienceSetting;
  tagPermission: AudienceSetting;
  commentPermission: AudienceSetting;
  searchVisible: boolean;
  activityVisible: boolean;
  showAcademicInfo: boolean;
}

export interface SessionView {
  id: string;
  current: boolean;
  deviceName: string;
  platform: string | null;
  ip: string | null;
  createdAt: string;
  lastUsedAt: string;
}

export interface LoginEventView {
  id: string;
  success: boolean;
  method: string;
  reason: string | null;
  suspicious: boolean;
  deviceName: string | null;
  ip: string | null;
  createdAt: string;
}

export interface FollowRequestView {
  id: string;
  requester: UserSummary;
  createdAt: string;
}

export interface FollowResult {
  /** FOLLOWING when the follow took effect, REQUESTED for private accounts. */
  state: 'FOLLOWING' | 'REQUESTED' | 'NONE';
}

// ------------------------------------------------------------------- posts --

export interface PollView {
  id: string;
  expiresAt: string;
  closed: boolean;
  totalVotes: number;
  options: { id: string; text: string; voteCount: number }[];
  votedOptionId: string | null;
}

export interface PostCounts {
  /** Null when the author hides like counts and the viewer is not the author. */
  likes: number | null;
  reactions: number;
  comments: number;
  reposts: number;
  quotes: number;
  bookmarks: number;
  views: number;
}

export interface PostViewerState {
  liked: boolean;
  reaction: ReactionType | null;
  reposted: boolean;
  bookmarked: boolean;
  isAuthor: boolean;
}

export interface PostView {
  id: string;
  author: UserSummary;
  type: PostType;
  content: string;
  visibility: PostVisibility;
  status: ContentStatus;
  createdAt: string;
  editedAt: string | null;
  media: MediaView[];
  poll: PollView | null;
  /** Null = not a quote. `unavailable` = quoted post deleted or not visible. */
  quoted: { unavailable: true } | { unavailable: false; post: PostView } | null;
  linkUrl: string | null;
  audioTitle: string | null;
  hashtags: string[];
  isSensitive: boolean;
  commentsDisabled: boolean;
  counts: PostCounts;
  viewer: PostViewerState;
  /** The community this post was made in; null for an ordinary post. */
  community: CommunitySummary | null;
  /** Pinned to the top of its community by a moderator. */
  pinned: boolean;
  /** Feed context: who reposted this into the viewer's feed. */
  repostedBy?: UserSummary | null;
  /** Feed context: short human-readable explanation of why it was ranked. */
  reason?: string | null;
}

export interface CommentView {
  id: string;
  postId: string;
  parentId: string | null;
  author: UserSummary;
  content: string;
  createdAt: string;
  editedAt: string | null;
  likeCount: number;
  replyCount: number;
  viewer: { liked: boolean; isAuthor: boolean; canDelete: boolean };
}

export interface HashtagView {
  tag: string;
  postCount: number;
  /** Posts in the trending window; present on trending lists. */
  recentCount?: number;
  following: boolean;
}

export interface BookmarkCollectionView {
  id: string;
  name: string;
  count: number;
  createdAt: string;
}

// ----------------------------------------------------------------- stories --

export interface StoryItemView {
  id: string;
  type: StoryType;
  text: string | null;
  background: string | null;
  media: MediaView | null;
  createdAt: string;
  expiresAt: string;
  seen: boolean;
  /** Only populated for the author. */
  viewCount: number | null;
  myReaction: string | null;
}

export interface StoryTrayEntry {
  author: UserSummary;
  hasUnseen: boolean;
  latestAt: string;
  stories: StoryItemView[];
}

export interface StoryViewerView {
  user: UserSummary;
  viewedAt: string;
  reaction: string | null;
}

// --------------------------------------------------------------- messaging --

export interface MessageView {
  id: string;
  conversationId: string;
  sender: UserSummary | null;
  type: MessageType;
  content: string;
  media: MediaView[];
  replyTo: { id: string; senderName: string; excerpt: string } | null;
  forwarded: boolean;
  storyId: string | null;
  reactions: { emoji: string; count: number; mine: boolean }[];
  clientId: string | null;
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  /** Only present on the viewer's own messages. */
  receipt?: 'SENT' | 'DELIVERED' | 'READ';
}

export interface ConversationMemberView {
  user: UserSummary;
  role: MemberRole;
  status: MemberStatus;
  online: boolean | null;
  lastReadAt: string | null;
}

export interface ConversationView {
  id: string;
  type: ConversationType;
  /** Group title, or the other participant's display name for direct chats. */
  title: string;
  avatarUrl: string | null;
  members: ConversationMemberView[];
  lastMessage: MessageView | null;
  lastMessageAt: string | null;
  unreadCount: number;
  /** The viewer's own membership state (REQUEST = pending message request). */
  myStatus: MemberStatus;
  myRole: MemberRole;
  muted: boolean;
  createdAt: string;
}

// ----------------------------------------------------------- notifications --

export interface NotificationView {
  id: string;
  type: NotificationType;
  actor: UserSummary | null;
  entityType: string | null;
  entityId: string | null;
  data: Record<string, unknown>;
  read: boolean;
  createdAt: string;
}

// ------------------------------------------------------------ verification --

/**
 * A user's own view of one verification track. Deliberately omits the
 * provider reference and anything else that is not needed to render status.
 */
export interface VerificationTrackView {
  type: VerificationType;
  status: VerificationStatus;
  method: string | null;
  verifiedAt: string | null;
  expiresAt: string | null;
  failureCode: string | null;
  /** Human-readable guidance for the current status. */
  message: string;
  canStart: boolean;
}

export interface VerificationOverview {
  contact: { email: string | null; emailVerified: boolean; phone: string | null; phoneVerified: boolean };
  identity: VerificationTrackView;
  business: VerificationTrackView;
  creator: VerificationTrackView;
  provider: {
    name: string;
    environment: 'development' | 'sandbox' | 'production';
    /** True for the DEVELOPMENT ONLY provider, which performs no real check. */
    developmentOnly: boolean;
    /** False when no identity provider is configured: the feature is off. */
    available: boolean;
  };
  consentVersion: string;
}

export interface VerificationStartResult {
  attemptId: string;
  /** Where to send the user to complete verification with the provider. */
  redirectUrl: string;
  expiresAt: string;
}

// -------------------------------------------------------------- moderation --

export interface ReportView {
  id: string;
  targetType: ReportTargetType;
  targetId: string;
  reason: ReportReason;
  details: string | null;
  status: ReportStatus;
  createdAt: string;
  reporter?: UserSummary | null;
}

export interface RuleHitView {
  ruleId: string;
  name: string;
  type: RuleType;
  action: RuleAction;
  severity: number;
  detail: string;
}

export interface ModerationActionView {
  id: string;
  type: ModerationActionType;
  reason: string;
  expiresAt: string | null;
  performedBy: UserSummary | null;
  targetUser: UserSummary | null;
  caseId: string | null;
  createdAt: string;
}

export interface ModerationCaseView {
  id: string;
  targetType: ReportTargetType;
  targetId: string;
  targetUser: UserSummary | null;
  source: 'USER_REPORT' | 'AUTOMATED';
  status: CaseStatus;
  priority: number;
  reportCount: number;
  autoScore: number;
  autoFlags: RuleHitView[];
  snapshot: Record<string, unknown>;
  assignedTo: UserSummary | null;
  decision: CaseDecision | null;
  decisionReason: string | null;
  decidedAt: string | null;
  createdAt: string;
  reports?: ReportView[];
  actions?: ModerationActionView[];
  /** Prior enforcement against the same user, for context. */
  priorStrikes?: number;
}

export interface ModerationRuleView {
  id: string;
  name: string;
  description: string;
  type: RuleType;
  config: Record<string, unknown>;
  action: RuleAction;
  severity: number;
  appliesTo: string[];
  enabled: boolean;
  updatedAt: string;
}

export interface SuspensionView {
  id: string;
  user: UserSummary;
  type: SuspensionType;
  reason: string;
  startsAt: string;
  endsAt: string | null;
  liftedAt: string | null;
  active: boolean;
}

// ------------------------------------------------------------------- admin --

export interface AdminOverview {
  totals: {
    users: number;
    posts: number;
    comments: number;
    openReports: number;
    openCases: number;
    activeSuspensions: number;
    verifiedIdentities: number;
    storageBytes: number;
  };
  today: {
    newUsers: number;
    posts: number;
    comments: number;
    reports: number;
    videoUploads: number;
  };
  activity: { dau: number; wau: number; mau: number };
  verification: { started: number; completed: number; completionRate: number | null };
  /** Share of users who signed up 7–14 days ago and were active in the last 7 days. */
  retention: { d7: number | null; cohortSize: number };
  engagement: { likes: number; comments: number; reposts: number; perActiveUser: number | null };
  series: { date: string; newUsers: number; posts: number; comments: number; dau: number }[];
}

export interface AdminUserView extends UserSummary {
  email: string | null;
  phone: string | null;
  status: UserStatus;
  emailVerified: boolean;
  phoneVerified: boolean;
  createdAt: string;
  lastActiveAt: string | null;
  followersCount: number;
  postCount: number;
  adminRole: AdminRole | null;
  activeSuspension: { id: string; type: SuspensionType; endsAt: string | null; reason: string } | null;
  strikes: number;
}

export interface AdminVerificationRow {
  id: string;
  user: UserSummary;
  type: VerificationType;
  status: VerificationStatus;
  provider: string | null;
  method: string | null;
  verifiedAt: string | null;
  expiresAt: string | null;
  applicantNote: string | null;
  updatedAt: string;
}

export interface AuditLogView {
  id: string;
  actorType: string;
  actor: UserSummary | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  metadata: Record<string, unknown>;
  ip: string | null;
  requestId: string | null;
  createdAt: string;
}

export interface SystemHealthView {
  status: 'ok' | 'degraded' | 'down';
  uptimeSec: number;
  version: string;
  checks: Record<string, { ok: boolean; latencyMs: number | null; detail?: string }>;
  queues: { name: string; waiting: number; active: number; delayed: number; failed: number }[];
}

export interface AdminStaffView {
  id: string;
  user: UserSummary;
  role: AdminRole;
  isActive: boolean;
  createdAt: string;
  lastActiveAt: string | null;
}

export interface ConfigEntryView {
  key: string;
  value: unknown;
  description: string;
  updatedAt: string | null;
}

// ----------------------------------------------------------------- explore --

export interface ExploreView {
  trendingPosts: PostView[];
  trendingHashtags: HashtagView[];
  suggestedCreators: UserListItem[];
  suggestedUsers: UserListItem[];
  popularVideos: PostView[];
  topics: { tag: string; postCount: number }[];
}

export interface SearchResults {
  users: Page<UserListItem>;
  posts: Page<PostView>;
  hashtags: Page<HashtagView>;
  comments: Page<CommentView & { postAuthor: UserSummary }>;
}

// ----------------------------------------------------------------- billing --

export interface BillingStatusView {
  enabled: boolean;
  provider: string;
  /** Capabilities the platform is architected for; none are purchasable yet. */
  plannedProducts: string[];
  message: string;
}

// ------------------------------------------------------------------ uploads --

export interface UploadTicket {
  mediaId: string;
  upload: { url: string; method: 'PUT'; headers: Record<string, string> };
  expiresAt: string;
}

// ------------------------------------------------- admin: content & stats --

/** A post or comment as listed in the admin content screens. */
export interface AdminContentRow {
  id: string;
  kind: 'POST' | 'COMMENT';
  author: UserSummary;
  content: string;
  status: ContentStatus;
  /** For comments, the post they belong to. */
  postId: string | null;
  postType: PostType | null;
  mediaCount: number;
  likeCount: number;
  commentCount: number;
  openReports: number;
  createdAt: string;
  deleted: boolean;
}

/**
 * Aggregate messaging statistics. Deliberately contains no message content,
 * no participants and no per-conversation data: staff see volumes only.
 */
export interface AdminMessageMetadata {
  conversations: { total: number; direct: number; group: number; activeLast7Days: number };
  messages: { last24Hours: number; last7Days: number; withMedia7Days: number };
  requests: { pending: number };
  reports: { openMessageReports: number };
  averageGroupSize: number | null;
}

export interface AdminAnalytics {
  days: number;
  /** One row per day, oldest first. */
  series: {
    date: string;
    newUsers: number;
    dau: number;
    posts: number;
    comments: number;
    likes: number;
    messages: number;
    reports: number;
    videoUploads: number;
  }[];
  /** Tracked product events over the window. */
  events: { name: string; count: number }[];
  storage: { totalBytes: number; byKind: { kind: MediaKind; bytes: number; files: number }[] };
}

export interface PublicConfig {
  registrationOpen: boolean;
  maintenanceBanner: string | null;
  features: {
    googleSignIn: boolean;
    pushNotifications: boolean;
    billing: boolean;
    /** Mobile-number sign-up and phone verification (needs an SMS provider). */
    phone: boolean;
    /** Document attachments in messages (need a malware scanner in production). */
    fileAttachments: boolean;
  };
  verification: { provider: string; developmentOnly: boolean; available: boolean };
  /** The college currently accepting students, or null when sign-up is not open anywhere. */
  campus: { college: { name: string; shortName: string | null } | null };
}

/** A creator / business account's own performance over the last 28 days. */
export interface InsightsView {
  windowDays: number;
  followers: number;
  newFollowers: number;
  posts: number;
  views: number;
  likes: number;
  comments: number;
  reposts: number;
  /** Interactions per view across posts made in the window; null with no views. */
  engagementRate: number | null;
  topPosts: PostView[];
}
