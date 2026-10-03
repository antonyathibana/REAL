import { canManageRole } from '@app/auth';
import { Prisma, isUniqueViolation, utcNow, type AdminRole, type ContentStatus, type VerificationStatus } from '@app/database';
import type {
  AdminAnalytics,
  AdminContentRow,
  AdminMessageMetadata,
  AdminOverview,
  AdminStaffView,
  AdminUserView,
  AdminVerificationRow,
  AuditLogView,
  MediaKind,
  Page,
  ReportView,
  SystemHealthView,
} from '@app/types';
import { audit } from '../../core/audit';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';
import type { RequestMeta } from '../../core/http';
import { decodeKeyset, encodeKeyset, toPage } from '../../core/pagination';
import { loadUserSummaries, toUserSummary, userSummarySelect } from '../../core/users';
import { countStrikes } from '../moderation/moderation.service';

interface ListQuery {
  cursor?: string;
  limit: number;
  q?: string;
  status?: string;
}

const DAY_MS = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY_MS);

function keyset(cursor: ReturnType<typeof decodeKeyset>) {
  return cursor ? [{ OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] }] : [];
}

// ---------------------------------------------------------------- overview --

interface SeriesRow {
  day: Date;
  new_users: number;
  posts: number;
  comments: number;
}

/** Headline metrics for the dashboard. Cached for a minute. */
export async function getOverview(): Promise<AdminOverview> {
  const cacheKey = 'admin:overview';
  const cached = await deps.redis.get(cacheKey);
  if (cached) return JSON.parse(cached) as AdminOverview;

  const { prisma } = deps;
  const now = new Date();
  const startOfToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const live = { deletedAt: null };

  const [
    users,
    posts,
    comments,
    openReports,
    openCases,
    activeSuspensions,
    verifiedIdentities,
    storage,
    newUsersToday,
    postsToday,
    commentsToday,
    reportsToday,
    videosToday,
    dau,
    wau,
    mau,
    verificationStarted,
    verificationCompleted,
    cohort,
    retained,
    likes7,
    comments7,
    reposts7,
    series,
    dauSeries,
  ] = await Promise.all([
    prisma.user.count({ where: live }),
    prisma.post.count({ where: live }),
    prisma.comment.count({ where: live }),
    prisma.report.count({ where: { status: { in: ['OPEN', 'IN_REVIEW'] } } }),
    prisma.moderationCase.count({ where: { status: { in: ['QUEUED', 'IN_REVIEW'] } } }),
    prisma.suspension.count({ where: { liftedAt: null, OR: [{ endsAt: null }, { endsAt: { gt: now } }] } }),
    prisma.userVerification.count({ where: { type: 'IDENTITY', status: 'VERIFIED' } }),
    prisma.mediaAsset.aggregate({ where: { status: 'READY', deletedAt: null }, _sum: { sizeBytes: true } }),
    prisma.user.count({ where: { createdAt: { gte: startOfToday } } }),
    prisma.post.count({ where: { createdAt: { gte: startOfToday } } }),
    prisma.comment.count({ where: { createdAt: { gte: startOfToday } } }),
    prisma.report.count({ where: { createdAt: { gte: startOfToday } } }),
    prisma.mediaAsset.count({ where: { kind: 'VIDEO', createdAt: { gte: startOfToday } } }),
    prisma.user.count({ where: { lastActiveAt: { gte: daysAgo(1) } } }),
    prisma.user.count({ where: { lastActiveAt: { gte: daysAgo(7) } } }),
    prisma.user.count({ where: { lastActiveAt: { gte: daysAgo(30) } } }),
    prisma.verificationAttempt.count({ where: { type: 'IDENTITY', startedAt: { gte: daysAgo(30) } } }),
    prisma.verificationAttempt.count({ where: { type: 'IDENTITY', status: 'COMPLETED', startedAt: { gte: daysAgo(30) } } }),
    prisma.user.count({ where: { createdAt: { gte: daysAgo(14), lt: daysAgo(7) } } }),
    prisma.user.count({ where: { createdAt: { gte: daysAgo(14), lt: daysAgo(7) }, lastActiveAt: { gte: daysAgo(7) } } }),
    prisma.postLike.count({ where: { createdAt: { gte: daysAgo(7) } } }),
    prisma.comment.count({ where: { createdAt: { gte: daysAgo(7) } } }),
    prisma.repost.count({ where: { createdAt: { gte: daysAgo(7) } } }),
    prisma.$queryRaw<SeriesRow[]>(Prisma.sql`
      SELECT d.day::date AS day,
             (SELECT count(*)::int FROM users u WHERE u.created_at >= d.day AND u.created_at < d.day + interval '1 day') AS new_users,
             (SELECT count(*)::int FROM posts p WHERE p.created_at >= d.day AND p.created_at < d.day + interval '1 day') AS posts,
             (SELECT count(*)::int FROM comments c WHERE c.created_at >= d.day AND c.created_at < d.day + interval '1 day') AS comments
      FROM generate_series(date_trunc('day', ${utcNow}) - interval '13 days', date_trunc('day', ${utcNow}), interval '1 day') AS d(day)
      ORDER BY d.day
    `),
    prisma.analyticsDaily.findMany({ where: { metric: 'dau', date: { gte: daysAgo(15) } }, select: { date: true, value: true } }),
  ]);

  const dauByDay = new Map(dauSeries.map((r) => [r.date.toISOString().slice(0, 10), r.value]));
  const engagementTotal = likes7 + comments7 + reposts7;
  const overview: AdminOverview = {
    totals: {
      users,
      posts,
      comments,
      openReports,
      openCases,
      activeSuspensions,
      verifiedIdentities,
      storageBytes: Number(storage._sum.sizeBytes ?? 0),
    },
    today: { newUsers: newUsersToday, posts: postsToday, comments: commentsToday, reports: reportsToday, videoUploads: videosToday },
    activity: { dau, wau, mau },
    verification: {
      started: verificationStarted,
      completed: verificationCompleted,
      completionRate: verificationStarted > 0 ? verificationCompleted / verificationStarted : null,
    },
    retention: { d7: cohort > 0 ? retained / cohort : null, cohortSize: cohort },
    engagement: { likes: likes7, comments: comments7, reposts: reposts7, perActiveUser: wau > 0 ? engagementTotal / wau : null },
    series: series.map((r) => {
      const date = r.day.toISOString().slice(0, 10);
      return { date, newUsers: r.new_users, posts: r.posts, comments: r.comments, dau: dauByDay.get(date) ?? 0 };
    }),
  };
  await deps.redis.set(cacheKey, JSON.stringify(overview), 'EX', 60);
  return overview;
}

// ------------------------------------------------------------------- users --

const adminUserSelect = {
  ...userSummarySelect,
  email: true,
  phone: true,
  emailVerifiedAt: true,
  phoneVerifiedAt: true,
  createdAt: true,
  lastActiveAt: true,
  profile: { select: { ...userSummarySelect.profile.select, followersCount: true, postCount: true } },
  admin: { select: { role: true, isActive: true } },
  suspensions: {
    where: { liftedAt: null },
    orderBy: { createdAt: 'desc' },
    take: 1,
    select: { id: true, type: true, endsAt: true, reason: true },
  },
} satisfies Prisma.UserSelect;

type AdminUserRow = Prisma.UserGetPayload<{ select: typeof adminUserSelect }>;

/** Contact details are only included for roles holding `users.view_contact`. */
function toAdminUserView(row: AdminUserRow, includeContact: boolean, strikes = 0): AdminUserView {
  const suspension = row.suspensions[0];
  const active = suspension && (suspension.endsAt === null || suspension.endsAt > new Date()) ? suspension : null;
  return {
    ...toUserSummary(row),
    email: includeContact ? row.email : null,
    phone: includeContact ? row.phone : null,
    status: row.status,
    emailVerified: row.emailVerifiedAt !== null,
    phoneVerified: row.phoneVerifiedAt !== null,
    createdAt: row.createdAt.toISOString(),
    lastActiveAt: row.lastActiveAt?.toISOString() ?? null,
    followersCount: row.profile?.followersCount ?? 0,
    postCount: row.profile?.postCount ?? 0,
    adminRole: row.admin?.isActive ? row.admin.role : null,
    activeSuspension: active ? { id: active.id, type: active.type, endsAt: active.endsAt?.toISOString() ?? null, reason: active.reason } : null,
    strikes,
  };
}

export async function listUsers(query: ListQuery, includeContact: boolean): Promise<Page<AdminUserView>> {
  const q = query.q?.toLowerCase();
  const statuses = ['ACTIVE', 'SUSPENDED', 'BANNED', 'DEACTIVATED', 'PENDING_DELETION'];
  const where: Prisma.UserWhereInput = {
    deletedAt: null,
    ...(query.status && statuses.includes(query.status) ? { status: query.status as AdminUserRow['status'] } : {}),
    AND: [
      ...keyset(decodeKeyset(query.cursor)),
      ...(q
        ? [
            {
              OR: [
                { username: { contains: q.replace(/^@/, '') } },
                { profile: { displayName: { contains: q, mode: 'insensitive' as const } } },
                // Searching by contact detail is itself restricted to roles that may see it.
                ...(includeContact ? [{ email: q }, { phone: q }] : []),
              ],
            },
          ]
        : []),
    ],
  };
  const rows = await deps.prisma.user.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    select: adminUserSelect,
  });
  return toPage(rows, query.limit, encodeKeyset, (r) => toAdminUserView(r, includeContact));
}

export async function getUser(userId: string, includeContact: boolean): Promise<AdminUserView> {
  const row = await deps.prisma.user.findUnique({ where: { id: userId }, select: adminUserSelect });
  if (!row) throw Errors.notFound('Account');
  return toAdminUserView(row, includeContact, await countStrikes(userId));
}

// ------------------------------------------------------------ verification --

export async function listVerifications(query: ListQuery & { type?: string }): Promise<Page<AdminVerificationRow>> {
  const statuses = ['NOT_STARTED', 'PENDING', 'VERIFIED', 'FAILED', 'EXPIRED', 'RETRY_REQUIRED'];
  const types = ['IDENTITY', 'BUSINESS', 'CREATOR'];
  const cursor = decodeKeyset(query.cursor);
  const rows = await deps.prisma.userVerification.findMany({
    where: {
      ...(query.status && statuses.includes(query.status) ? { status: query.status as VerificationStatus } : {}),
      ...(query.type && types.includes(query.type) ? { type: query.type as 'IDENTITY' | 'BUSINESS' | 'CREATOR' } : {}),
      ...(cursor ? { OR: [{ updatedAt: { lt: cursor.createdAt } }, { updatedAt: cursor.createdAt, id: { lt: cursor.id } }] } : {}),
    },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    // Note what is NOT selected: the provider reference is never sent to the
    // admin UI either. Staff see status, provider and method only.
    select: {
      id: true,
      userId: true,
      type: true,
      status: true,
      provider: true,
      method: true,
      verifiedAt: true,
      expiresAt: true,
      updatedAt: true,
      user: { select: userSummarySelect },
    },
  });
  const notes = await deps.prisma.verificationAttempt.findMany({
    where: { userId: { in: rows.map((r) => r.userId) }, applicantNote: { not: null } },
    orderBy: { startedAt: 'desc' },
    select: { userId: true, type: true, applicantNote: true },
  });
  const noteOf = (userId: string, type: string) => notes.find((n) => n.userId === userId && n.type === type)?.applicantNote ?? null;
  return toPage(
    rows,
    query.limit,
    (r) => encodeKeyset({ createdAt: r.updatedAt, id: r.id }),
    (r) => ({
      id: r.id,
      user: toUserSummary(r.user),
      type: r.type,
      status: r.status,
      provider: r.provider,
      method: r.method,
      verifiedAt: r.verifiedAt?.toISOString() ?? null,
      expiresAt: r.expiresAt?.toISOString() ?? null,
      applicantNote: noteOf(r.userId, r.type),
      updatedAt: r.updatedAt.toISOString(),
    }),
  );
}

// ----------------------------------------------------------------- content --

const CONTENT_STATUSES = ['ACTIVE', 'PROCESSING', 'HELD', 'REMOVED'];

async function openReportCounts(targetType: 'POST' | 'COMMENT', ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const grouped = await deps.prisma.report.groupBy({
    by: ['targetId'],
    where: { targetType: targetType === 'POST' ? { in: ['POST', 'VIDEO'] } : 'COMMENT', targetId: { in: ids }, status: { in: ['OPEN', 'IN_REVIEW'] } },
    _count: { _all: true },
  });
  return new Map(grouped.map((g) => [g.targetId, g._count._all]));
}

export async function listPosts(query: ListQuery): Promise<Page<AdminContentRow>> {
  const rows = await deps.prisma.post.findMany({
    where: {
      ...(query.status && CONTENT_STATUSES.includes(query.status) ? { status: query.status as ContentStatus } : {}),
      AND: [
        ...keyset(decodeKeyset(query.cursor)),
        ...(query.q ? [{ OR: [{ content: { contains: query.q, mode: 'insensitive' as const } }, { author: { username: query.q.toLowerCase().replace(/^@/, '') } }] }] : []),
      ],
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    select: {
      id: true,
      content: true,
      status: true,
      type: true,
      likeCount: true,
      commentCount: true,
      createdAt: true,
      deletedAt: true,
      author: { select: userSummarySelect },
      _count: { select: { media: true } },
    },
  });
  const reports = await openReportCounts('POST', rows.map((r) => r.id));
  return toPage(rows, query.limit, encodeKeyset, (r) => ({
    id: r.id,
    kind: 'POST' as const,
    author: toUserSummary(r.author),
    content: r.content,
    status: r.status,
    postId: null,
    postType: r.type,
    mediaCount: r._count.media,
    likeCount: r.likeCount,
    commentCount: r.commentCount,
    openReports: reports.get(r.id) ?? 0,
    createdAt: r.createdAt.toISOString(),
    deleted: r.deletedAt !== null,
  }));
}

export async function listComments(query: ListQuery): Promise<Page<AdminContentRow>> {
  const rows = await deps.prisma.comment.findMany({
    where: {
      ...(query.status && CONTENT_STATUSES.includes(query.status) ? { status: query.status as ContentStatus } : {}),
      AND: [
        ...keyset(decodeKeyset(query.cursor)),
        ...(query.q ? [{ OR: [{ content: { contains: query.q, mode: 'insensitive' as const } }, { author: { username: query.q.toLowerCase().replace(/^@/, '') } }] }] : []),
      ],
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    select: {
      id: true,
      content: true,
      status: true,
      postId: true,
      likeCount: true,
      replyCount: true,
      createdAt: true,
      deletedAt: true,
      author: { select: userSummarySelect },
    },
  });
  const reports = await openReportCounts('COMMENT', rows.map((r) => r.id));
  return toPage(rows, query.limit, encodeKeyset, (r) => ({
    id: r.id,
    kind: 'COMMENT' as const,
    author: toUserSummary(r.author),
    content: r.content,
    status: r.status,
    postId: r.postId,
    postType: null,
    mediaCount: 0,
    likeCount: r.likeCount,
    commentCount: r.replyCount,
    openReports: reports.get(r.id) ?? 0,
    createdAt: r.createdAt.toISOString(),
    deleted: r.deletedAt !== null,
  }));
}

export async function listReports(query: ListQuery): Promise<Page<ReportView & { caseId: string | null }>> {
  const statuses = ['OPEN', 'IN_REVIEW', 'RESOLVED', 'DISMISSED'];
  const rows = await deps.prisma.report.findMany({
    where: {
      ...(query.status && statuses.includes(query.status) ? { status: query.status as 'OPEN' } : {}),
      AND: keyset(decodeKeyset(query.cursor)),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    include: { reporter: { select: userSummarySelect } },
  });
  return toPage(rows, query.limit, encodeKeyset, (r) => ({
    id: r.id,
    targetType: r.targetType,
    targetId: r.targetId,
    reason: r.reason,
    details: r.details,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
    reporter: r.reporter ? toUserSummary(r.reporter) : null,
    caseId: r.caseId,
  }));
}

// ------------------------------------------------------- messages metadata --

/**
 * Messaging statistics for capacity planning and abuse monitoring.
 * Aggregates only: this never reads message content or who is talking to whom.
 */
export async function getMessageMetadata(): Promise<AdminMessageMetadata> {
  const { prisma } = deps;
  const [direct, group, active7, last24, last7, withMedia7, pendingRequests, openMessageReports, groupSize] = await Promise.all([
    prisma.conversation.count({ where: { type: 'DIRECT', deletedAt: null } }),
    prisma.conversation.count({ where: { type: 'GROUP', deletedAt: null } }),
    prisma.conversation.count({ where: { lastMessageAt: { gte: daysAgo(7) }, deletedAt: null } }),
    prisma.message.count({ where: { createdAt: { gte: daysAgo(1) } } }),
    prisma.message.count({ where: { createdAt: { gte: daysAgo(7) } } }),
    prisma.message.count({ where: { createdAt: { gte: daysAgo(7) }, media: { some: {} } } }),
    prisma.conversationMember.count({ where: { status: 'REQUEST' } }),
    prisma.report.count({ where: { targetType: 'MESSAGE', status: { in: ['OPEN', 'IN_REVIEW'] } } }),
    prisma.$queryRaw<{ avg: number | null }[]>(Prisma.sql`
      SELECT avg(n)::float8 AS avg FROM (
        SELECT count(*) AS n FROM conversation_members cm
        JOIN conversations c ON c.id = cm.conversation_id
        WHERE c.type = 'GROUP' AND c.deleted_at IS NULL AND cm.status = 'ACTIVE'
        GROUP BY cm.conversation_id
      ) sizes
    `),
  ]);
  return {
    conversations: { total: direct + group, direct, group, activeLast7Days: active7 },
    messages: { last24Hours: last24, last7Days: last7, withMedia7Days: withMedia7 },
    requests: { pending: pendingRequests },
    reports: { openMessageReports },
    averageGroupSize: groupSize[0]?.avg ?? null,
  };
}

// --------------------------------------------------------------- analytics --

interface DailyRow {
  day: Date;
  new_users: number;
  posts: number;
  comments: number;
  likes: number;
  messages: number;
  reports: number;
  video_uploads: number;
}

export async function getAnalytics(days: number): Promise<AdminAnalytics> {
  const { prisma } = deps;
  const span = Prisma.sql`make_interval(days => ${days - 1}::int)`;
  const count = (table: Prisma.Sql, extra: Prisma.Sql = Prisma.empty) =>
    Prisma.sql`(SELECT count(*)::int FROM ${table} t WHERE t.created_at >= d.day AND t.created_at < d.day + interval '1 day' ${extra})`;

  const [series, dau, events, storage] = await Promise.all([
    prisma.$queryRaw<DailyRow[]>(Prisma.sql`
      SELECT d.day::date AS day,
             ${count(Prisma.sql`users`)} AS new_users,
             ${count(Prisma.sql`posts`)} AS posts,
             ${count(Prisma.sql`comments`)} AS comments,
             ${count(Prisma.sql`post_likes`)} AS likes,
             ${count(Prisma.sql`messages`)} AS messages,
             ${count(Prisma.sql`reports`)} AS reports,
             ${count(Prisma.sql`media_assets`, Prisma.sql`AND t.kind = 'VIDEO'`)} AS video_uploads
      FROM generate_series(date_trunc('day', ${utcNow}) - ${span}, date_trunc('day', ${utcNow}), interval '1 day') AS d(day)
      ORDER BY d.day
    `),
    prisma.analyticsDaily.findMany({ where: { metric: 'dau', date: { gte: daysAgo(days + 1) } }, select: { date: true, value: true } }),
    prisma.analyticsEvent.groupBy({
      by: ['name'],
      where: { createdAt: { gte: daysAgo(days) } },
      _count: { _all: true },
      orderBy: { _count: { name: 'desc' } },
    }),
    prisma.mediaAsset.groupBy({
      by: ['kind'],
      where: { status: 'READY', deletedAt: null },
      _sum: { sizeBytes: true },
      _count: { _all: true },
    }),
  ]);

  const dauByDay = new Map(dau.map((r) => [r.date.toISOString().slice(0, 10), r.value]));
  const byKind = storage.map((s) => ({ kind: s.kind as MediaKind, bytes: Number(s._sum.sizeBytes ?? 0), files: s._count._all }));
  return {
    days,
    series: series.map((r) => {
      const date = r.day.toISOString().slice(0, 10);
      return {
        date,
        newUsers: r.new_users,
        dau: dauByDay.get(date) ?? 0,
        posts: r.posts,
        comments: r.comments,
        likes: r.likes,
        messages: r.messages,
        reports: r.reports,
        videoUploads: r.video_uploads,
      };
    }),
    events: events.map((e) => ({ name: e.name, count: e._count._all })),
    storage: { totalBytes: byKind.reduce((sum, k) => sum + k.bytes, 0), byKind },
  };
}

// ---------------------------------------------------------------- hashtags --

export async function listHashtags(query: ListQuery) {
  const offset = query.cursor ? Number(Buffer.from(query.cursor, 'base64url').toString('utf8')) : 0;
  if (!Number.isInteger(offset) || offset < 0 || offset > 50_000) throw Errors.badRequest('Invalid pagination cursor.');
  const rows = await deps.prisma.hashtag.findMany({
    where: {
      ...(query.q ? { tag: { contains: query.q.toLowerCase().replace(/^#/, '') } } : {}),
      ...(query.status === 'blocked' ? { isBlocked: true } : {}),
    },
    orderBy: [{ postCount: 'desc' }, { id: 'asc' }],
    skip: offset,
    take: query.limit + 1,
    select: { id: true, tag: true, postCount: true, isBlocked: true, createdAt: true, _count: { select: { followers: true } } },
  });
  return {
    items: rows.slice(0, query.limit).map((r) => ({
      id: r.id,
      tag: r.tag,
      postCount: r.postCount,
      followers: r._count.followers,
      isBlocked: r.isBlocked,
      createdAt: r.createdAt.toISOString(),
    })),
    nextCursor: rows.length > query.limit ? Buffer.from(String(offset + query.limit)).toString('base64url') : null,
  };
}

// ------------------------------------------------------------ system health --

async function timed(check: () => Promise<unknown>): Promise<{ ok: boolean; latencyMs: number | null; detail?: string }> {
  const started = performance.now();
  try {
    await check();
    return { ok: true, latencyMs: Math.round(performance.now() - started) };
  } catch (err) {
    return { ok: false, latencyMs: null, detail: err instanceof Error ? err.message.slice(0, 200) : 'failed' };
  }
}

export async function getSystemHealth(): Promise<SystemHealthView> {
  const [database, redis, storage, queueCheck] = await Promise.all([
    timed(() => deps.prisma.$queryRaw`SELECT 1`),
    timed(() => deps.redis.ping()),
    timed(() => deps.storage.ping()),
    timed(() => deps.jobs.counts()),
  ]);
  const queues = queueCheck.ok ? await deps.jobs.counts() : [];
  const critical = database.ok && redis.ok;
  return {
    status: !critical ? 'down' : storage.ok && queueCheck.ok ? 'ok' : 'degraded',
    uptimeSec: Math.round((Date.now() - deps.startedAt.getTime()) / 1000),
    version: process.env.APP_VERSION ?? '1.0.0',
    checks: { database, redis, storage, queue: queueCheck },
    queues,
  };
}

// -------------------------------------------------------------- audit logs --

export async function listAuditLogs(query: ListQuery & { action?: string }): Promise<Page<AuditLogView>> {
  const rows = await deps.prisma.auditLog.findMany({
    where: {
      ...(query.action ? { action: { startsWith: query.action } } : {}),
      ...(query.q ? { entityId: query.q } : {}),
      AND: keyset(decodeKeyset(query.cursor)),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
  });
  const actors = await loadUserSummaries(rows.flatMap((r) => (r.actorId ? [r.actorId] : [])));
  return toPage(rows, query.limit, encodeKeyset, (r) => ({
    id: r.id,
    actorType: r.actorType,
    actor: r.actorId ? (actors.get(r.actorId) ?? null) : null,
    action: r.action,
    entityType: r.entityType,
    entityId: r.entityId,
    metadata: (r.metadata ?? {}) as Record<string, unknown>,
    ip: r.ip,
    requestId: r.requestId,
    createdAt: r.createdAt.toISOString(),
  }));
}

// ------------------------------------------------------------------- staff --

const staffSelect = {
  id: true,
  role: true,
  isActive: true,
  createdAt: true,
  lastActiveAt: true,
  user: { select: userSummarySelect },
} satisfies Prisma.AdminUserSelect;

function toStaffView(row: Prisma.AdminUserGetPayload<{ select: typeof staffSelect }>): AdminStaffView {
  return {
    id: row.id,
    user: toUserSummary(row.user),
    role: row.role,
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    lastActiveAt: row.lastActiveAt?.toISOString() ?? null,
  };
}

export async function listStaff(): Promise<AdminStaffView[]> {
  const rows = await deps.prisma.adminUser.findMany({ orderBy: { createdAt: 'asc' }, select: staffSelect });
  return rows.map(toStaffView);
}

interface Actor {
  id: string;
  role: AdminRole;
  userId: string;
}

/** Staff may only grant or change roles strictly below their own. */
function assertCanManage(actor: Actor, role: AdminRole): void {
  if (!canManageRole(actor.role, role)) throw Errors.forbidden('You can only manage roles below your own.');
}

export async function addStaff(actor: Actor, username: string, role: AdminRole, meta: RequestMeta): Promise<AdminStaffView> {
  assertCanManage(actor, role);
  const user = await deps.prisma.user.findFirst({ where: { username, status: 'ACTIVE', deletedAt: null }, select: { id: true } });
  if (!user) throw Errors.field('username', 'No active account has that username.');
  try {
    const row = await deps.prisma.adminUser.create({ data: { userId: user.id, role, createdById: actor.userId }, select: staffSelect });
    await audit({ actorType: 'ADMIN', actorId: actor.userId, action: 'admin.staff.add', entityType: 'USER', entityId: user.id, metadata: { role }, meta });
    return toStaffView(row);
  } catch (err) {
    if (isUniqueViolation(err)) throw Errors.conflict('That account is already a staff member.');
    throw err;
  }
}

export async function updateStaff(
  actor: Actor,
  staffId: string,
  input: { role?: AdminRole; isActive?: boolean },
  meta: RequestMeta,
): Promise<AdminStaffView> {
  const target = await deps.prisma.adminUser.findUnique({ where: { id: staffId }, select: { id: true, role: true, userId: true } });
  if (!target) throw Errors.notFound('Staff member');
  if (target.userId === actor.userId) throw Errors.forbidden('You cannot change your own staff role.');
  assertCanManage(actor, target.role);
  if (input.role) assertCanManage(actor, input.role);
  const row = await deps.prisma.adminUser.update({ where: { id: staffId }, data: input, select: staffSelect });
  await audit({ actorType: 'ADMIN', actorId: actor.userId, action: 'admin.staff.update', entityType: 'USER', entityId: target.userId, metadata: input, meta });
  return toStaffView(row);
}
