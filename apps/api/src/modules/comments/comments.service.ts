import type { Prisma } from '@app/database';
import { extractMentions, type CommentView, type Page } from '@app/types';
import { enqueueSafely, track } from '../../core/audit';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';
import { decodeKeyset, encodeKeyset, toPage } from '../../core/pagination';
import { assertNotRestricted, toUserSummary, userSummarySelect } from '../../core/users';
import { recordAutomatedFlags } from '../moderation/cases';
import { screenContent } from '../moderation/screening';
import { dedupe, notify, retractNotification } from '../notifications/notify';
import { audienceAllows, requireVisiblePost, resolveMentions } from '../posts/posts.service';

export const commentSelect = {
  id: true,
  postId: true,
  parentId: true,
  authorId: true,
  content: true,
  likeCount: true,
  replyCount: true,
  editedAt: true,
  createdAt: true,
  author: { select: userSummarySelect },
} satisfies Prisma.CommentSelect;

type CommentRow = Prisma.CommentGetPayload<{ select: typeof commentSelect }>;

async function toViews(rows: CommentRow[], viewerId: string | null, postAuthorId: string | null): Promise<CommentView[]> {
  const liked = new Set<string>();
  if (viewerId && rows.length) {
    const likes = await deps.prisma.commentLike.findMany({
      where: { userId: viewerId, commentId: { in: rows.map((r) => r.id) } },
      select: { commentId: true },
    });
    for (const l of likes) liked.add(l.commentId);
  }
  return rows.map((r) => ({
    id: r.id,
    postId: r.postId,
    parentId: r.parentId,
    author: toUserSummary(r.author),
    content: r.content,
    createdAt: r.createdAt.toISOString(),
    editedAt: r.editedAt?.toISOString() ?? null,
    likeCount: r.likeCount,
    replyCount: r.replyCount,
    viewer: {
      liked: liked.has(r.id),
      isAuthor: viewerId === r.authorId,
      // The comment's author and the post's author may both remove it.
      canDelete: viewerId !== null && (viewerId === r.authorId || viewerId === postAuthorId),
    },
  }));
}

export async function toCommentViews(rows: CommentRow[], viewerId: string | null): Promise<CommentView[]> {
  return toViews(rows, viewerId, null);
}

/**
 * Which comments on a post may this viewer see?
 *
 *  - not deleted, ACTIVE (authors still see their own held comments);
 *  - not from someone the viewer blocks / is blocked by / has muted;
 *  - comments from accounts the post author has *restricted* are visible
 *    only to the commenter and the post author (the "soft block").
 */
function visibleCommentWhere(postAuthorId: string, viewerId: string | null): Prisma.CommentWhereInput {
  const base: Prisma.CommentWhereInput = { deletedAt: null, author: { status: 'ACTIVE' } };
  if (!viewerId) {
    return {
      ...base,
      status: 'ACTIVE',
      author: { status: 'ACTIVE', restrictsRecv: { none: { restricterId: postAuthorId } } },
    };
  }
  return {
    ...base,
    AND: [
      { OR: [{ status: 'ACTIVE' }, { authorId: viewerId, status: 'HELD' }] },
      {
        OR: [
          { authorId: viewerId },
          {
            author: {
              status: 'ACTIVE',
              blocksMade: { none: { blockedId: viewerId } },
              blocksReceived: { none: { blockerId: viewerId } },
              mutesReceived: { none: { muterId: viewerId } },
              ...(viewerId === postAuthorId ? {} : { restrictsRecv: { none: { restricterId: postAuthorId } } }),
            },
          },
        ],
      },
    ],
  };
}

export async function listComments(
  postId: string,
  viewerId: string | null,
  query: { cursor?: string; limit: number },
): Promise<Page<CommentView>> {
  const post = await requireVisiblePost(postId, viewerId);
  const cursor = decodeKeyset(query.cursor);
  const rows = await deps.prisma.comment.findMany({
    where: {
      postId,
      parentId: null,
      ...visibleCommentWhere(post.authorId, viewerId),
      ...(cursor ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    select: commentSelect,
  });
  const page = toPage(rows, query.limit, encodeKeyset, (r) => r);
  return { items: await toViews(page.items, viewerId, post.authorId), nextCursor: page.nextCursor };
}

/** Replies read oldest-first, like a conversation. */
export async function listReplies(
  commentId: string,
  viewerId: string | null,
  query: { cursor?: string; limit: number },
): Promise<Page<CommentView>> {
  const parent = await deps.prisma.comment.findFirst({
    where: { id: commentId, deletedAt: null },
    select: { postId: true },
  });
  if (!parent) throw Errors.notFound('Comment');
  const post = await requireVisiblePost(parent.postId, viewerId);
  const cursor = decodeKeyset(query.cursor);
  const rows = await deps.prisma.comment.findMany({
    where: {
      parentId: commentId,
      ...visibleCommentWhere(post.authorId, viewerId),
      ...(cursor ? { OR: [{ createdAt: { gt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { gt: cursor.id } }] } : {}),
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: query.limit + 1,
    select: commentSelect,
  });
  const page = toPage(rows, query.limit, encodeKeyset, (r) => r);
  return { items: await toViews(page.items, viewerId, post.authorId), nextCursor: page.nextCursor };
}

function excerpt(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export async function createComment(
  userId: string,
  postId: string,
  input: { content: string; parentId?: string },
): Promise<CommentView> {
  const { prisma } = deps;
  await assertNotRestricted(userId, 'comment');
  const post = await requireVisiblePost(postId, userId);
  if (post.commentsDisabled && post.authorId !== userId) throw Errors.forbidden('Comments are turned off for this post.');
  if (!(await audienceAllows(post.author.privacy?.commentPermission ?? 'EVERYONE', userId, post.authorId))) {
    throw Errors.forbidden('The author limits who can comment on their posts.');
  }

  // Threads are one level deep: replying to a reply attaches to its parent.
  let parentId: string | null = null;
  let parentAuthorId: string | null = null;
  if (input.parentId) {
    const parent = await prisma.comment.findFirst({
      where: { id: input.parentId, postId, deletedAt: null, status: 'ACTIVE' },
      select: { id: true, parentId: true, authorId: true },
    });
    if (!parent) throw Errors.field('parentId', 'The comment you are replying to no longer exists.');
    parentId = parent.parentId ?? parent.id;
    parentAuthorId = parent.authorId;
  }

  const screening = await screenContent({ kind: 'COMMENT', text: input.content, authorId: userId });
  const held = screening.verdict === 'HOLD';

  const comment = await prisma.$transaction(async (tx) => {
    const created = await tx.comment.create({
      data: { postId, authorId: userId, parentId, content: input.content, status: held ? 'HELD' : 'ACTIVE' },
      select: commentSelect,
    });
    await tx.post.update({ where: { id: postId }, data: { commentCount: { increment: 1 } } });
    if (parentId) await tx.comment.update({ where: { id: parentId }, data: { replyCount: { increment: 1 } } });
    return created;
  });

  if (screening.hits.length > 0) {
    await recordAutomatedFlags(
      { targetType: 'COMMENT', targetId: comment.id, targetUserId: userId, snapshot: { content: input.content, postId } },
      screening,
    );
  }

  if (!held) {
    // A restricted commenter's comment is invisible to others, so it must not
    // generate notifications either.
    const restricted = await prisma.restrict.findUnique({
      where: { restricterId_restrictedId: { restricterId: post.authorId, restrictedId: userId } },
      select: { restricterId: true },
    });
    if (!restricted) {
      const data = { excerpt: excerpt(input.content), postId };
      const notified = new Set<string>([userId]);
      if (parentAuthorId && !notified.has(parentAuthorId)) {
        notified.add(parentAuthorId);
        await notify({ type: 'REPLY', recipientId: parentAuthorId, actorId: userId, entityType: 'COMMENT', entityId: comment.id, data });
      }
      if (!notified.has(post.authorId)) {
        notified.add(post.authorId);
        await notify({ type: 'COMMENT', recipientId: post.authorId, actorId: userId, entityType: 'COMMENT', entityId: comment.id, data });
      }
      if (extractMentions(input.content, 1).length > 0) {
        for (const recipientId of await resolveMentions(userId, input.content)) {
          if (notified.has(recipientId)) continue;
          notified.add(recipientId);
          await notify({
            type: 'MENTION',
            recipientId,
            actorId: userId,
            entityType: 'COMMENT',
            entityId: comment.id,
            data,
            dedupeKey: dedupe.mention(comment.id, recipientId),
          });
        }
      }
    }
    enqueueSafely(deps.jobs.enqueue('feed', 'affinity', { viewerId: userId, authorId: post.authorId, postId, weight: 2 }), 'feed.affinity');
  }
  enqueueSafely(deps.jobs.enqueue('search', 'index', { kind: 'comment', id: comment.id, op: 'upsert' }), 'search.index');
  track('comment', userId, { postId });

  return (await toViews([comment], userId, post.authorId))[0]!;
}

export async function updateComment(userId: string, commentId: string, content: string): Promise<CommentView> {
  const existing = await deps.prisma.comment.findFirst({
    where: { id: commentId, authorId: userId, deletedAt: null, status: { not: 'REMOVED' } },
    select: { id: true, postId: true },
  });
  if (!existing) throw Errors.notFound('Comment');
  await assertNotRestricted(userId, 'comment');
  const screening = await screenContent({ kind: 'COMMENT', text: content, authorId: userId });
  const updated = await deps.prisma.comment.update({
    where: { id: commentId },
    data: { content, editedAt: new Date(), ...(screening.verdict === 'HOLD' ? { status: 'HELD' } : {}) },
    select: commentSelect,
  });
  if (screening.hits.length > 0) {
    await recordAutomatedFlags(
      { targetType: 'COMMENT', targetId: commentId, targetUserId: userId, snapshot: { content, postId: existing.postId, edited: true } },
      screening,
    );
  }
  return (await toViews([updated], userId, null))[0]!;
}

/** Soft-delete a comment and its replies, keeping the post's counter exact. */
export async function removeCommentRecord(tx: Prisma.TransactionClient, commentId: string): Promise<void> {
  const comment = await tx.comment.findUnique({
    where: { id: commentId },
    select: { postId: true, parentId: true, deletedAt: true },
  });
  if (!comment || comment.deletedAt) return;
  const now = new Date();
  const replies = comment.parentId ? 0 : (await tx.comment.updateMany({ where: { parentId: commentId, deletedAt: null }, data: { deletedAt: now } })).count;
  await tx.comment.update({ where: { id: commentId }, data: { deletedAt: now } });
  const removed = 1 + replies;
  await tx.$executeRaw`UPDATE posts SET comment_count = GREATEST(comment_count - ${removed}, 0) WHERE id = ${comment.postId}::uuid`;
  if (comment.parentId) {
    await tx.comment.updateMany({ where: { id: comment.parentId, replyCount: { gt: 0 } }, data: { replyCount: { decrement: 1 } } });
  }
}

export async function deleteComment(userId: string, commentId: string): Promise<void> {
  const comment = await deps.prisma.comment.findFirst({
    where: { id: commentId, deletedAt: null },
    select: { authorId: true, post: { select: { authorId: true } } },
  });
  // Only the comment's author or the post's author may delete it; to anyone
  // else the comment "does not exist".
  if (!comment || (comment.authorId !== userId && comment.post.authorId !== userId)) throw Errors.notFound('Comment');
  await deps.prisma.$transaction((tx) => removeCommentRecord(tx, commentId));
  enqueueSafely(deps.jobs.enqueue('search', 'index', { kind: 'comment', id: commentId, op: 'remove' }), 'search.index');
}

async function requireVisibleComment(commentId: string, viewerId: string) {
  const comment = await deps.prisma.comment.findFirst({
    where: { id: commentId, deletedAt: null, status: 'ACTIVE' },
    select: { id: true, authorId: true, postId: true, content: true },
  });
  if (!comment) throw Errors.notFound('Comment');
  await requireVisiblePost(comment.postId, viewerId);
  return comment;
}

export async function likeComment(userId: string, commentId: string): Promise<{ liked: true; likeCount: number }> {
  const comment = await requireVisibleComment(commentId, userId);
  const { likeCount, created } = await deps.prisma.$transaction(async (tx) => {
    const inserted = await tx.commentLike.createMany({ data: [{ commentId, userId }], skipDuplicates: true });
    const row =
      inserted.count === 1
        ? await tx.comment.update({ where: { id: commentId }, data: { likeCount: { increment: 1 } }, select: { likeCount: true } })
        : await tx.comment.findUniqueOrThrow({ where: { id: commentId }, select: { likeCount: true } });
    return { likeCount: row.likeCount, created: inserted.count === 1 };
  });
  if (created) {
    await notify({
      type: 'COMMENT_LIKE',
      recipientId: comment.authorId,
      actorId: userId,
      entityType: 'COMMENT',
      entityId: commentId,
      data: { excerpt: excerpt(comment.content), postId: comment.postId },
      dedupeKey: dedupe.commentLike(commentId, userId),
    });
  }
  return { liked: true, likeCount };
}

export async function unlikeComment(userId: string, commentId: string): Promise<{ liked: false; likeCount: number }> {
  const likeCount = await deps.prisma.$transaction(async (tx) => {
    const removed = await tx.commentLike.deleteMany({ where: { commentId, userId } });
    if (removed.count === 1) {
      await tx.comment.updateMany({ where: { id: commentId, likeCount: { gt: 0 } }, data: { likeCount: { decrement: 1 } } });
    }
    return (await tx.comment.findUnique({ where: { id: commentId }, select: { likeCount: true } }))?.likeCount ?? 0;
  });
  await retractNotification(dedupe.commentLike(commentId, userId));
  return { liked: false, likeCount };
}
