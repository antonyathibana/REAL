import type { Job } from 'bullmq';
import { feedConfig } from '@app/config';
import { Prisma, utcNow } from '@app/database';
import type { JobData } from '@app/jobs';
import { RuleEngine, markAutoChecked, openKeyOf, recordAutomatedFlags, type CaseTarget, type RuleDefinition } from '@app/moderation';
import type { WorkerContext } from '../context';

// ============================================================ feed signals ==

const VIEW_BUFFER_KEY = 'post:views:pending';

/**
 * Persist buffered view counts. The hash is renamed first, so increments that
 * arrive while we flush land in a fresh hash and are never lost or counted
 * twice.
 */
export async function flushViews(ctx: WorkerContext): Promise<number> {
  const snapshotKey = `${VIEW_BUFFER_KEY}:flush:${Date.now()}`;
  try {
    await ctx.redis.rename(VIEW_BUFFER_KEY, snapshotKey);
  } catch {
    return 0; // nothing buffered
  }
  const entries = Object.entries(await ctx.redis.hgetall(snapshotKey));
  if (entries.length > 0) {
    const ids = entries.map(([id]) => id);
    const counts = entries.map(([, n]) => Number(n));
    await ctx.prisma.$executeRaw(Prisma.sql`
      UPDATE posts p SET view_count = p.view_count + v.n
      FROM (SELECT unnest(${ids}::uuid[]) AS id, unnest(${counts}::int[]) AS n) v
      WHERE p.id = v.id
    `);
  }
  await ctx.redis.del(snapshotKey);
  return entries.length;
}

/**
 * Feed generation, part 1: refresh the stored trending score (engagement
 * velocity with time decay — the same formula as `trendingScore` in
 * packages/feed) for recent posts, and zero it for posts that aged out.
 */
export async function refreshTrending(ctx: WorkerContext): Promise<void> {
  const window = Prisma.sql`${utcNow} - make_interval(hours => ${feedConfig.trendingWindowHours * 2}::int)`;
  await ctx.prisma.$executeRaw(Prisma.sql`
    UPDATE posts SET trending_score = GREATEST(
      0,
      (like_count + reaction_count + 2 * comment_count + 3 * repost_count + 3 * quote_count
        + 2 * bookmark_count + 0.02 * view_count - 4 * hide_count)
      / power(extract(epoch FROM (${utcNow} - created_at)) / 3600.0 + 2, 1.5)
    )
    WHERE created_at > ${window} AND deleted_at IS NULL AND status = 'ACTIVE'
  `);
  await ctx.prisma.$executeRaw(Prisma.sql`
    UPDATE posts SET trending_score = 0 WHERE trending_score > 0 AND created_at <= ${window}
  `);
  await ctx.redis.del('feed:global:trending', 'feed:global:reels', 'feed:global:videos', 'hashtags:trending');
}

const AFFINITY_HALF_LIFE_SEC = 30 * 86_400;
const INTEREST_HALF_LIFE_SEC = 21 * 86_400;

/**
 * Feed generation, part 2: learn from an interaction.
 *
 *  - user_affinity: how strongly the viewer engages with this author
 *    (the "relationship strength" ranking signal);
 *  - user_interests: which topics the viewer engages with, from the post's
 *    hashtags (the "user interests" signal).
 *
 * Both decay exponentially, so stale interests fade instead of sticking.
 */
export async function recordAffinity(ctx: WorkerContext, job: Job<JobData<'feed', 'affinity'>>): Promise<void> {
  const { viewerId, authorId, postId, weight } = job.data;
  if (viewerId === authorId) return;
  await ctx.prisma.$executeRaw(Prisma.sql`
    INSERT INTO user_affinity (viewer_id, author_id, score, updated_at)
    SELECT ${viewerId}::uuid, ${authorId}::uuid, ${weight}::float8, ${utcNow}
    WHERE EXISTS (SELECT 1 FROM users WHERE id = ${viewerId}::uuid) AND EXISTS (SELECT 1 FROM users WHERE id = ${authorId}::uuid)
    ON CONFLICT (viewer_id, author_id) DO UPDATE SET
      score = LEAST(100, user_affinity.score
                * power(0.5, extract(epoch FROM (${utcNow} - user_affinity.updated_at)) / ${AFFINITY_HALF_LIFE_SEC}::float8)
                + EXCLUDED.score),
      updated_at = ${utcNow}
  `);
  if (postId) {
    await ctx.prisma.$executeRaw(Prisma.sql`
      INSERT INTO user_interests (user_id, hashtag_id, score, updated_at)
      SELECT ${viewerId}::uuid, ph.hashtag_id, ${weight}::float8, ${utcNow}
      FROM post_hashtags ph
      WHERE ph.post_id = ${postId}::uuid AND EXISTS (SELECT 1 FROM users WHERE id = ${viewerId}::uuid)
      ON CONFLICT (user_id, hashtag_id) DO UPDATE SET
        score = LEAST(100, user_interests.score
                  * power(0.5, extract(epoch FROM (${utcNow} - user_interests.updated_at)) / ${INTEREST_HALF_LIFE_SEC}::float8)
                  + EXCLUDED.score),
        updated_at = ${utcNow}
    `);
  }
}

// ============================================================== moderation ==

async function loadEngine(ctx: WorkerContext): Promise<RuleEngine> {
  const rows = await ctx.prisma.moderationRule.findMany({ where: { enabled: true } });
  return new RuleEngine(
    rows.map(
      (r): RuleDefinition => ({
        id: r.id,
        name: r.name,
        type: r.type,
        config: (r.config ?? {}) as Record<string, unknown>,
        action: r.action,
        severity: r.severity,
        appliesTo: r.appliesTo,
        enabled: r.enabled,
      }),
    ),
  );
}

interface Subject {
  text: string;
  authorId: string | null;
  targets: CaseTarget[];
  recentTexts: string[];
}

async function loadSubject(ctx: WorkerContext, kind: JobData<'moderation', 'check'>['kind'], id: string): Promise<Subject | null> {
  const { prisma } = ctx;
  const since = new Date(Date.now() - 3600_000);
  switch (kind) {
    case 'POST': {
      const post = await prisma.post.findFirst({ where: { id, deletedAt: null }, select: { content: true, authorId: true, type: true } });
      if (!post) return null;
      const recent = await prisma.post.findMany({
        where: { authorId: post.authorId, id: { not: id }, createdAt: { gte: since } },
        take: 10,
        orderBy: { createdAt: 'desc' },
        select: { content: true },
      });
      const snapshot = { content: post.content, postType: post.type };
      return {
        text: post.content,
        authorId: post.authorId,
        // A post can be reported as a POST or as a VIDEO; both keys share one check.
        targets: (['POST', 'VIDEO'] as const).map((targetType) => ({ targetType, targetId: id, targetUserId: post.authorId, snapshot })),
        recentTexts: recent.map((r) => r.content),
      };
    }
    case 'COMMENT': {
      const comment = await prisma.comment.findFirst({ where: { id, deletedAt: null }, select: { content: true, authorId: true, postId: true } });
      if (!comment) return null;
      const recent = await prisma.comment.findMany({
        where: { authorId: comment.authorId, id: { not: id }, createdAt: { gte: since } },
        take: 10,
        orderBy: { createdAt: 'desc' },
        select: { content: true },
      });
      return {
        text: comment.content,
        authorId: comment.authorId,
        targets: [{ targetType: 'COMMENT', targetId: id, targetUserId: comment.authorId, snapshot: { content: comment.content, postId: comment.postId } }],
        recentTexts: recent.map((r) => r.content),
      };
    }
    case 'MESSAGE': {
      const message = await prisma.message.findFirst({ where: { id, deletedAt: null }, select: { content: true, senderId: true } });
      if (!message) return null;
      return {
        text: message.content,
        authorId: message.senderId,
        targets: [{ targetType: 'MESSAGE', targetId: id, targetUserId: message.senderId, snapshot: { content: message.content } }],
        recentTexts: [],
      };
    }
    case 'PROFILE': {
      const profile = await prisma.userProfile.findUnique({ where: { userId: id }, select: { displayName: true, bio: true, website: true } });
      if (!profile) return null;
      const snapshot = { displayName: profile.displayName, bio: profile.bio, website: profile.website };
      return {
        text: [profile.displayName, profile.bio, profile.website ?? ''].join('\n'),
        authorId: id,
        targets: (['PROFILE', 'ACCOUNT'] as const).map((targetType) => ({ targetType, targetId: id, targetUserId: id, snapshot })),
        recentTexts: [],
      };
    }
  }
}

/**
 * The "automated checks" stage of the moderation workflow, run when content
 * is reported: evaluate the rule engine against the content as it is now and
 * attach the result to the case, so the reviewer sees it and the queue is
 * re-prioritised. Makes no punitive decision — that is always a human's.
 */
export async function runModerationCheck(ctx: WorkerContext, job: Job<JobData<'moderation', 'check'>>): Promise<void> {
  const subject = await loadSubject(ctx, job.data.kind, job.data.id);
  if (!subject) return;

  const author = subject.authorId
    ? await ctx.prisma.user.findUnique({
        where: { id: subject.authorId },
        select: { createdAt: true, profile: { select: { isIdentityVerified: true, isOfficial: true } } },
      })
    : null;
  const evaluation = (await loadEngine(ctx)).evaluate({
    kind: job.data.kind,
    text: subject.text,
    authorAccountAgeDays: author ? (Date.now() - author.createdAt.getTime()) / 86_400_000 : 0,
    authorIsVerified: Boolean(author?.profile?.isIdentityVerified || author?.profile?.isOfficial),
    recentTexts: subject.recentTexts,
  });

  let attached = false;
  for (const target of subject.targets) {
    const open = await ctx.prisma.moderationCase.findUnique({
      where: { openKey: openKeyOf(target.targetType, target.targetId) },
      select: { id: true },
    });
    if (open) {
      await markAutoChecked(ctx.prisma, open.id, evaluation);
      attached = true;
    }
  }
  // No case yet (e.g. a scheduled re-scan) but the rules fired: open one.
  if (!attached && evaluation.hits.length > 0) await recordAutomatedFlags(ctx.prisma, subject.targets[0]!, evaluation);
}

/**
 * Lift temporary suspensions whose end time has passed. Time-boxed
 * restrictions need no job: they are filtered by `expires_at` when checked.
 */
export async function expireEnforcement(ctx: WorkerContext): Promise<number> {
  const now = new Date();
  const expired = await ctx.prisma.suspension.findMany({
    where: { liftedAt: null, endsAt: { not: null, lte: now } },
    select: { id: true, userId: true },
    take: 500,
  });
  for (const suspension of expired) {
    await ctx.prisma.$transaction(async (tx) => {
      await tx.suspension.update({ where: { id: suspension.id }, data: { liftedAt: now } });
      const remaining = await tx.suspension.count({
        where: { userId: suspension.userId, liftedAt: null, OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
      });
      if (remaining === 0) await tx.user.updateMany({ where: { id: suspension.userId, status: 'SUSPENDED' }, data: { status: 'ACTIVE' } });
      await tx.moderationAction.create({
        data: { targetUserId: suspension.userId, type: 'SUSPENSION_LIFTED', reason: 'Temporary suspension ended.' },
      });
      await tx.auditLog.create({
        data: { actorType: 'SYSTEM', action: 'moderation.suspension.expired', entityType: 'USER', entityId: suspension.userId, metadata: { suspensionId: suspension.id } },
      });
    });
  }
  return expired.length;
}

// ================================================================== search ==

export async function syncSearchIndex(ctx: WorkerContext, job: Job<JobData<'search', 'index'>>): Promise<void> {
  const { kind, id, op } = job.data;
  if (op === 'remove') await ctx.search.removeDocument(kind, id);
  else await ctx.search.indexDocument(kind, id);
}
