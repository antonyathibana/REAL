import { gzipSync } from 'node:zlib';
import type { Job } from 'bullmq';
import { Prisma, sqlTimestamp } from '@app/database';
import type { JobData } from '@app/jobs';
import { exportKey, mediaPrefix } from '@app/storage';
import type { WorkerContext } from '../context';

const DAY_MS = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY_MS);

// =============================================================== analytics ==

/**
 * Analytics aggregation: roll the day's raw events up into analytics_daily
 * (what the admin dashboards read), then apply the retention policy to the
 * raw rows. Recomputes today and yesterday so late events are included.
 */
export async function aggregateDaily(ctx: WorkerContext, job: Job<JobData<'analytics', 'aggregate-daily'>>): Promise<void> {
  const { prisma, env } = ctx;
  const days = job.data.date ? [new Date(`${job.data.date}T00:00:00Z`)] : [daysAgo(1), new Date()];

  for (const day of days) {
    const start = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()));
    const end = new Date(start.getTime() + DAY_MS);
    const range = { gte: start, lt: end };

    const [active, newUsers, posts, comments, likes, messages, reports, events] = await Promise.all([
      prisma.$queryRaw<{ n: number }[]>(Prisma.sql`
        SELECT count(DISTINCT user_id)::int AS n FROM analytics_events
        WHERE user_id IS NOT NULL AND created_at >= ${sqlTimestamp(start)} AND created_at < ${sqlTimestamp(end)}
      `),
      prisma.user.count({ where: { createdAt: range } }),
      prisma.post.count({ where: { createdAt: range } }),
      prisma.comment.count({ where: { createdAt: range } }),
      prisma.postLike.count({ where: { createdAt: range } }),
      prisma.message.count({ where: { createdAt: range } }),
      prisma.report.count({ where: { createdAt: range } }),
      prisma.analyticsEvent.groupBy({ by: ['name'], where: { createdAt: range }, _count: { _all: true } }),
    ]);

    const metrics: Record<string, number> = {
      dau: active[0]?.n ?? 0,
      new_users: newUsers,
      posts,
      comments,
      likes,
      messages,
      reports,
    };
    for (const e of events) metrics[`event:${e.name}`] = e._count._all;

    await prisma.$transaction(
      Object.entries(metrics).map(([metric, value]) =>
        prisma.analyticsDaily.upsert({ where: { date_metric: { date: start, metric } }, create: { date: start, metric, value }, update: { value } }),
      ),
    );
  }

  // Data retention: raw events and sign-in history are kept only as long as configured.
  const removedEvents = await prisma.analyticsEvent.deleteMany({ where: { createdAt: { lt: daysAgo(env.RETENTION_ANALYTICS_DAYS) } } });
  const removedLogins = await prisma.loginEvent.deleteMany({ where: { createdAt: { lt: daysAgo(env.RETENTION_LOGIN_EVENTS_DAYS) } } });
  if (removedEvents.count || removedLogins.count) {
    ctx.logger.info({ analyticsEvents: removedEvents.count, loginEvents: removedLogins.count }, 'retention: expired rows removed');
  }
}

// ================================================================= stories ==

/** Stories stop being served at expiry; a day later they and their media are erased. */
export async function expireStories(ctx: WorkerContext): Promise<number> {
  const stale = await ctx.prisma.story.findMany({
    where: { OR: [{ expiresAt: { lt: daysAgo(1) } }, { deletedAt: { lt: daysAgo(1) } }] },
    select: { id: true, media: { select: { mediaId: true } } },
    take: 500,
  });
  for (const story of stale) {
    if (story.media) {
      await ctx.prisma.mediaAsset.update({ where: { id: story.media.mediaId }, data: { deletedAt: new Date() } });
      await ctx.jobs.enqueue('media', 'cleanup', { mediaId: story.media.mediaId });
    }
    await ctx.prisma.story.delete({ where: { id: story.id } });
  }
  return stale.length;
}

// ============================================================ verification ==

/**
 * Keep verification state honest over time:
 *  - attempts the user never finished are expired;
 *  - a verified identity past its expiry loses the badge until re-verified.
 */
export async function expireVerifications(ctx: WorkerContext): Promise<void> {
  const { prisma } = ctx;
  const now = new Date();

  const abandoned = await prisma.verificationAttempt.findMany({
    where: { status: { in: ['CREATED', 'REDIRECTED'] }, expiresAt: { lt: now }, type: 'IDENTITY' },
    select: { id: true, userId: true },
    take: 500,
  });
  for (const attempt of abandoned) {
    await prisma.$transaction(async (tx) => {
      await tx.verificationAttempt.update({ where: { id: attempt.id }, data: { status: 'EXPIRED', completedAt: now, failureCode: 'SESSION_EXPIRED' } });
      // Only move the track if nothing newer has superseded this attempt.
      const live = await tx.verificationAttempt.count({ where: { userId: attempt.userId, type: 'IDENTITY', status: { in: ['CREATED', 'REDIRECTED'] } } });
      if (live === 0) {
        await tx.userVerification.updateMany({
          where: { userId: attempt.userId, type: 'IDENTITY', status: 'PENDING' },
          data: { status: 'EXPIRED', failureCode: 'SESSION_EXPIRED' },
        });
      }
      await tx.verificationAudit.create({
        data: { userId: attempt.userId, attemptId: attempt.id, type: 'IDENTITY', action: 'EXPIRED', actorType: 'SYSTEM', metadata: { reason: 'attempt timed out' } },
      });
    });
  }

  const lapsed = await prisma.userVerification.findMany({
    where: { status: 'VERIFIED', expiresAt: { not: null, lt: now } },
    select: { id: true, userId: true, type: true },
    take: 500,
  });
  for (const row of lapsed) {
    await prisma.$transaction(async (tx) => {
      await tx.userVerification.update({ where: { id: row.id }, data: { status: 'EXPIRED' } });
      await tx.userProfile.updateMany({
        where: { userId: row.userId },
        data: row.type === 'IDENTITY' ? { isIdentityVerified: false } : row.type === 'BUSINESS' ? { isOfficial: false } : { isCreatorVerified: false },
      });
      await tx.verificationAudit.create({
        data: { userId: row.userId, type: row.type, action: 'EXPIRED', actorType: 'SYSTEM', metadata: { reason: 'verification validity ended' } },
      });
      await tx.notification.create({
        data: { recipientId: row.userId, type: 'VERIFICATION', entityType: 'VERIFICATION', data: { track: row.type, status: 'EXPIRED' } },
      });
    });
    await ctx.redis.del(`notif:unread:${row.userId}`);
  }
}

// =============================================================== retention ==

/** Hard-delete what was soft-deleted long enough ago, and clear expired credentials. */
export async function purgeDeleted(ctx: WorkerContext): Promise<void> {
  const { prisma, env } = ctx;
  const cutoff = daysAgo(env.RETENTION_DELETED_CONTENT_DAYS);

  const comments = await prisma.comment.deleteMany({ where: { deletedAt: { lt: cutoff } } });
  const posts = await prisma.post.deleteMany({ where: { deletedAt: { lt: cutoff } } });
  const messages = await prisma.message.updateMany({ where: { deletedAt: { lt: cutoff }, content: { not: '' } }, data: { content: '' } });

  const media = await prisma.mediaAsset.findMany({ where: { deletedAt: { lt: cutoff } }, select: { id: true }, take: 1000 });
  for (const m of media) await ctx.jobs.enqueue('media', 'cleanup', { mediaId: m.id });

  const tokens = await prisma.authToken.deleteMany({ where: { expiresAt: { lt: daysAgo(7) } } });
  // College sign-ups that were never finished (or were, and are spent) hold an
  // email address that may never become an account: they are not kept.
  const signups = await prisma.collegeSignup.deleteMany({ where: { createdAt: { lt: daysAgo(1) } } });
  const sessions = await prisma.userSession.deleteMany({
    where: { OR: [{ expiresAt: { lt: daysAgo(30) } }, { revokedAt: { lt: daysAgo(30) } }] },
  });
  const exportsExpired = await prisma.dataExportRequest.findMany({
    where: { status: 'READY', expiresAt: { lt: new Date() } },
    select: { id: true, userId: true },
    take: 500,
  });
  for (const e of exportsExpired) {
    await ctx.storage.delete('private', exportKey(e.userId, e.id)).catch(() => undefined);
    await prisma.dataExportRequest.update({ where: { id: e.id }, data: { status: 'EXPIRED', fileKey: null } });
  }
  ctx.logger.info(
    { posts: posts.count, comments: comments.count, messages: messages.count, media: media.length, tokens: tokens.count, signups: signups.count, sessions: sessions.count },
    'retention: purge complete',
  );
}

/** Uploads that were requested but never completed. */
export async function cleanStaleUploads(ctx: WorkerContext): Promise<number> {
  const stale = await ctx.prisma.mediaAsset.findMany({
    where: { status: 'PENDING_UPLOAD', createdAt: { lt: new Date(Date.now() - 3600_000) } },
    select: { id: true, uploadKey: true },
    take: 500,
  });
  for (const asset of stale) {
    await ctx.storage.delete('uploads', asset.uploadKey).catch(() => undefined);
    await ctx.prisma.mediaAsset.delete({ where: { id: asset.id } });
  }
  return stale.length;
}

// ======================================================== account deletion ==

/**
 * Erase accounts whose deletion grace period has ended.
 *
 * Stored objects go first, then the user row; the schema's cascades remove
 * the profile, posts, comments, follows, sessions, verification records and
 * the identity link (so that identity can be verified on another account).
 * Messages sent to other people stay in their conversations with the sender
 * shown as a deleted account. Analytics rows are detached, not deleted.
 */
export async function processAccountDeletions(ctx: WorkerContext): Promise<number> {
  const { prisma, storage } = ctx;
  const due = await prisma.user.findMany({
    where: { status: 'PENDING_DELETION', deletionScheduledAt: { lte: new Date() } },
    select: { id: true },
    take: 50,
  });
  for (const user of due) {
    const assets = await prisma.mediaAsset.findMany({ where: { ownerId: user.id }, select: { id: true, uploadKey: true } });
    for (const asset of assets) {
      await storage.delete('uploads', asset.uploadKey).catch(() => undefined);
      const prefix = mediaPrefix(user.id, asset.id);
      await storage.deletePrefix('media', prefix).catch(() => undefined);
      await storage.deletePrefix('private', prefix).catch(() => undefined);
    }
    await storage.deletePrefix('private', `exports/${user.id}/`).catch(() => undefined);

    await prisma.$transaction(async (tx) => {
      await tx.analyticsEvent.updateMany({ where: { userId: user.id }, data: { userId: null } });
      // Keep every denormalised counter that pointed at this account correct
      // before the cascades remove the rows they were counting.
      const uid = Prisma.sql`${user.id}::uuid`;
      await tx.$executeRaw(Prisma.sql`UPDATE posts SET like_count = GREATEST(like_count - 1, 0) WHERE id IN (SELECT post_id FROM post_likes WHERE user_id = ${uid})`);
      await tx.$executeRaw(Prisma.sql`UPDATE posts SET reaction_count = GREATEST(reaction_count - 1, 0) WHERE id IN (SELECT post_id FROM post_reactions WHERE user_id = ${uid})`);
      await tx.$executeRaw(Prisma.sql`UPDATE posts SET repost_count = GREATEST(repost_count - 1, 0) WHERE id IN (SELECT post_id FROM reposts WHERE user_id = ${uid})`);
      await tx.$executeRaw(Prisma.sql`UPDATE posts SET bookmark_count = GREATEST(bookmark_count - 1, 0) WHERE id IN (SELECT post_id FROM bookmarks WHERE user_id = ${uid})`);
      await tx.$executeRaw(Prisma.sql`
        UPDATE posts p SET comment_count = GREATEST(p.comment_count - c.n, 0)
        FROM (SELECT post_id, count(*)::int AS n FROM comments WHERE author_id = ${uid} AND deleted_at IS NULL GROUP BY post_id) c
        WHERE p.id = c.post_id`);
      await tx.$executeRaw(Prisma.sql`UPDATE comments SET like_count = GREATEST(like_count - 1, 0) WHERE id IN (SELECT comment_id FROM comment_likes WHERE user_id = ${uid})`);
      await tx.$executeRaw(Prisma.sql`
        UPDATE hashtags h SET post_count = GREATEST(h.post_count - t.n, 0)
        FROM (SELECT ph.hashtag_id, count(*)::int AS n FROM post_hashtags ph JOIN posts p ON p.id = ph.post_id
              WHERE p.author_id = ${uid} AND p.deleted_at IS NULL GROUP BY ph.hashtag_id) t
        WHERE h.id = t.hashtag_id`);
      await tx.$executeRaw(Prisma.sql`UPDATE communities SET member_count = GREATEST(member_count - 1, 0) WHERE id IN (SELECT community_id FROM community_members WHERE user_id = ${uid})`);
      await tx.$executeRaw(Prisma.sql`
        UPDATE communities c SET post_count = GREATEST(c.post_count - t.n, 0)
        FROM (SELECT community_id, count(*)::int AS n FROM posts
              WHERE author_id = ${uid} AND community_id IS NOT NULL AND deleted_at IS NULL GROUP BY community_id) t
        WHERE c.id = t.community_id`);
      await tx.$executeRaw(Prisma.sql`
        UPDATE user_profiles p SET followers_count = GREATEST(p.followers_count - 1, 0)
        WHERE p.user_id IN (SELECT following_id FROM follows WHERE follower_id = ${user.id}::uuid)
      `);
      await tx.$executeRaw(Prisma.sql`
        UPDATE user_profiles p SET following_count = GREATEST(p.following_count - 1, 0)
        WHERE p.user_id IN (SELECT follower_id FROM follows WHERE following_id = ${user.id}::uuid)
      `);
      await tx.user.delete({ where: { id: user.id } });
      await tx.auditLog.create({
        data: { actorType: 'SYSTEM', action: 'user.erased', entityType: 'USER', entityId: user.id, metadata: { reason: 'deletion grace period ended' } },
      });
    });
    await ctx.redis.del(`user:cv:${user.id}`, `user:restr:${user.id}`, `notif:unread:${user.id}`, `suggest:users:${user.id}`);
    ctx.logger.info({ userId: user.id }, 'account erased');
  }
  return due.length;
}

// ============================================================= data export ==

/**
 * Build a machine-readable archive of everything the user has given us or
 * created, and store it in the private bucket for a signed download.
 * Verification entries carry status and dates only — the provider reference
 * and identity fingerprint are internal and are not personal data we can
 * meaningfully export.
 */
export async function buildDataExport(ctx: WorkerContext, job: Job<JobData<'maintenance', 'data-export'>>): Promise<void> {
  const { prisma, storage } = ctx;
  const request = await prisma.dataExportRequest.findUnique({ where: { id: job.data.exportId } });
  if (!request || request.status === 'READY') return;
  await prisma.dataExportRequest.update({ where: { id: request.id }, data: { status: 'PROCESSING' } });
  const userId = request.userId;

  try {
    const [user, posts, comments, likes, bookmarks, following, followers, blocks, mutes, messages, stories, sessions, logins, consents, reports] =
      await Promise.all([
        prisma.user.findUnique({
          where: { id: userId },
          select: {
            id: true,
            username: true,
            email: true,
            phone: true,
            accountType: true,
            createdAt: true,
            emailVerifiedAt: true,
            phoneVerifiedAt: true,
            profile: { select: { displayName: true, bio: true, website: true, location: true, category: true } },
            settings: { select: { language: true, theme: true, autoplayVideos: true, showSensitiveContent: true, notificationPrefs: true } },
            privacy: true,
            verifications: { select: { type: true, status: true, method: true, verifiedAt: true, expiresAt: true } },
          },
        }),
        prisma.post.findMany({ where: { authorId: userId, deletedAt: null }, select: { id: true, type: true, content: true, visibility: true, createdAt: true, editedAt: true } }),
        prisma.comment.findMany({ where: { authorId: userId, deletedAt: null }, select: { id: true, postId: true, content: true, createdAt: true } }),
        prisma.postLike.findMany({ where: { userId }, select: { postId: true, createdAt: true } }),
        prisma.bookmark.findMany({ where: { userId }, select: { postId: true, createdAt: true, collection: { select: { name: true } } } }),
        prisma.follow.findMany({ where: { followerId: userId }, select: { createdAt: true, following: { select: { username: true } } } }),
        prisma.follow.findMany({ where: { followingId: userId }, select: { createdAt: true, follower: { select: { username: true } } } }),
        prisma.block.findMany({ where: { blockerId: userId }, select: { createdAt: true, blocked: { select: { username: true } } } }),
        prisma.mute.findMany({ where: { muterId: userId }, select: { createdAt: true, muted: { select: { username: true } } } }),
        // Only messages the user sent: other people's messages are their data.
        prisma.message.findMany({ where: { senderId: userId, deletedAt: null }, select: { conversationId: true, type: true, content: true, createdAt: true } }),
        prisma.story.findMany({ where: { authorId: userId }, select: { type: true, text: true, createdAt: true, expiresAt: true } }),
        prisma.userSession.findMany({ where: { userId }, select: { createdAt: true, lastUsedAt: true, ip: true, userAgent: true, revokedAt: true } }),
        prisma.loginEvent.findMany({ where: { userId }, select: { createdAt: true, success: true, method: true, ip: true } }),
        prisma.consentRecord.findMany({ where: { userId }, select: { purpose: true, version: true, grantedAt: true, withdrawnAt: true } }),
        prisma.report.findMany({ where: { reporterId: userId }, select: { targetType: true, reason: true, status: true, createdAt: true } }),
      ]);
    if (!user) throw new Error('account no longer exists');

    const archive = {
      exportedAt: new Date().toISOString(),
      account: user,
      posts,
      comments,
      likes,
      bookmarks: bookmarks.map((b) => ({ postId: b.postId, collection: b.collection?.name ?? null, createdAt: b.createdAt })),
      following: following.map((f) => ({ username: f.following.username, since: f.createdAt })),
      followers: followers.map((f) => ({ username: f.follower.username, since: f.createdAt })),
      blocked: blocks.map((b) => ({ username: b.blocked.username, since: b.createdAt })),
      muted: mutes.map((m) => ({ username: m.muted.username, since: m.createdAt })),
      messagesSent: messages,
      stories,
      sessions,
      signIns: logins,
      consents,
      reportsFiled: reports,
    };
    const body = gzipSync(Buffer.from(JSON.stringify(archive, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v), 2)));
    const key = exportKey(userId, request.id);
    await storage.put('private', key, body, { contentType: 'application/gzip', contentDisposition: 'attachment' });

    await prisma.dataExportRequest.update({
      where: { id: request.id },
      data: { status: 'READY', fileKey: key, completedAt: new Date(), expiresAt: new Date(Date.now() + 7 * DAY_MS), failure: null },
    });
    if (user.email && user.emailVerifiedAt) {
      await ctx.jobs.enqueue('email', 'send', { to: user.email, template: 'data-export-ready', params: {} });
    }
    await prisma.notification.create({ data: { recipientId: userId, type: 'SYSTEM', data: { message: 'Your data export is ready to download in Settings → Privacy.' } } });
    await ctx.redis.del(`notif:unread:${userId}`);
  } catch (err) {
    const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    if (lastAttempt) {
      await prisma.dataExportRequest.update({ where: { id: request.id }, data: { status: 'FAILED', failure: (err as Error).message.slice(0, 200) } });
    }
    throw err;
  }
}
