import type { z } from 'zod';
import { limits } from '@app/config';
import { visiblePostWhere, type AudienceSetting, type PostType, type Prisma } from '@app/database';
import {
  extractHashtags,
  extractMentions,
  extractUrls,
  type PostView,
  type ReactionType,
  type createPostSchema,
  type updatePostSchema,
} from '@app/types';
import { enqueueSafely, track } from '../../core/audit';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';
import { assertNotRestricted } from '../../core/users';
import { recordAutomatedFlags } from '../moderation/cases';
import { screenContent } from '../moderation/screening';
import { dedupe, notify, retractNotification } from '../notifications/notify';
import { hydratePosts } from './post.view';

type Tx = Prisma.TransactionClient;
export type CreatePostData = z.output<typeof createPostSchema>;
export type UpdatePostData = z.output<typeof updatePostSchema>;

// ------------------------------------------------------------------ helpers --

/**
 * Does `setting` on the target's account allow `actorId` to do this?
 * FOLLOWERS means "people who follow the target".
 */
export async function audienceAllows(setting: AudienceSetting, actorId: string, targetId: string): Promise<boolean> {
  if (actorId === targetId) return true;
  if (setting === 'EVERYONE') return true;
  if (setting === 'NOBODY') return false;
  const follow = await deps.prisma.follow.findUnique({
    where: { followerId_followingId: { followerId: actorId, followingId: targetId } },
    select: { followerId: true },
  });
  return follow !== null;
}

/**
 * Turn @usernames into user ids the author is actually allowed to mention:
 * the account exists, neither side blocks the other, and the mentioned
 * person's mention-permission setting admits the author. Anyone else stays
 * as plain text — no link, no notification.
 */
export async function resolveMentions(authorId: string, text: string): Promise<string[]> {
  const usernames = extractMentions(text, limits.post.maxMentions);
  if (usernames.length === 0) return [];
  const users = await deps.prisma.user.findMany({
    where: {
      username: { in: usernames },
      status: 'ACTIVE',
      deletedAt: null,
      id: { not: authorId },
      blocksMade: { none: { blockedId: authorId } },
      blocksReceived: { none: { blockerId: authorId } },
    },
    select: { id: true, privacy: { select: { mentionPermission: true } } },
  });
  const allowed: string[] = [];
  for (const user of users) {
    if (await audienceAllows(user.privacy?.mentionPermission ?? 'EVERYONE', authorId, user.id)) allowed.push(user.id);
  }
  return allowed;
}

/** Make a post's hashtag links match `tags`, keeping hashtags.post_count exact. */
async function syncHashtags(tx: Tx, postId: string, tags: string[]): Promise<void> {
  const existing = await tx.postHashtag.findMany({
    where: { postId },
    select: { hashtagId: true, hashtag: { select: { tag: true } } },
  });
  const wanted = new Set(tags);
  const have = new Set(existing.map((e) => e.hashtag.tag));

  const removed = existing.filter((e) => !wanted.has(e.hashtag.tag)).map((e) => e.hashtagId);
  if (removed.length) {
    await tx.postHashtag.deleteMany({ where: { postId, hashtagId: { in: removed } } });
    await tx.hashtag.updateMany({ where: { id: { in: removed }, postCount: { gt: 0 } }, data: { postCount: { decrement: 1 } } });
  }
  for (const tag of tags) {
    if (have.has(tag)) continue;
    const hashtag = await tx.hashtag.upsert({
      where: { tag },
      create: { tag, postCount: 1 },
      update: { postCount: { increment: 1 } },
      select: { id: true },
    });
    await tx.postHashtag.create({ data: { postId, hashtagId: hashtag.id } });
  }
}

async function syncMentions(tx: Tx, postId: string, userIds: string[]): Promise<string[]> {
  const existing = await tx.postMention.findMany({ where: { postId }, select: { userId: true } });
  const have = new Set(existing.map((e) => e.userId));
  const wanted = new Set(userIds);
  const removed = [...have].filter((id) => !wanted.has(id));
  const added = userIds.filter((id) => !have.has(id));
  if (removed.length) await tx.postMention.deleteMany({ where: { postId, userId: { in: removed } } });
  if (added.length) await tx.postMention.createMany({ data: added.map((userId) => ({ postId, userId })), skipDuplicates: true });
  return added;
}

/** Load a post the viewer may see, or throw 404. */
export async function requireVisiblePost(postId: string, viewerId: string | null) {
  const post = await deps.prisma.post.findFirst({
    where: { id: postId, ...visiblePostWhere(viewerId) },
    select: {
      id: true,
      authorId: true,
      visibility: true,
      commentsDisabled: true,
      content: true,
      author: { select: { privacy: { select: { isPrivate: true, commentPermission: true, hideLikes: true } } } },
    },
  });
  if (!post) throw Errors.notFound('Post');
  return post;
}

function excerpt(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Record an interaction for the ranking signals (affinity and interests). */
function recordAffinity(viewerId: string, authorId: string, weight: number, postId?: string): void {
  if (viewerId === authorId) return;
  enqueueSafely(deps.jobs.enqueue('feed', 'affinity', { viewerId, authorId, postId, weight }), 'feed.affinity');
}

/** Side effects that happen once a post is publicly ACTIVE. */
async function announcePost(postId: string, authorId: string, content: string, mentioned: string[], quotedAuthorId: string | null): Promise<void> {
  const data = { excerpt: excerpt(content) };
  await Promise.all([
    ...mentioned.map((recipientId) =>
      notify({ type: 'MENTION', recipientId, actorId: authorId, entityType: 'POST', entityId: postId, data, dedupeKey: dedupe.mention(postId, recipientId) }),
    ),
    quotedAuthorId && quotedAuthorId !== authorId
      ? notify({ type: 'QUOTE', recipientId: quotedAuthorId, actorId: authorId, entityType: 'POST', entityId: postId, data })
      : Promise.resolve(),
  ]);
}

// ------------------------------------------------------------------ create --

/**
 * Close the race between "read the media status" and "insert the post".
 *
 * A post whose media is still processing is inserted as PROCESSING and
 * published by the worker when the media becomes READY. But the worker may
 * finish in the gap between our status read and our insert, find no post to
 * publish, and never look again — leaving the post stuck forever. So once the
 * insert has committed we look at the media again and settle the post
 * ourselves. Publishing is a compare-and-set on the status, so whichever of
 * the API and the worker gets there first announces the post, exactly once.
 */
async function reconcilePendingPost(postId: string, authorId: string, content: string): Promise<'PENDING' | 'PUBLISHED' | 'WITHDRAWN'> {
  const { prisma } = deps;
  const attachments = await prisma.postMedia.findMany({ where: { postId }, select: { mediaId: true, media: { select: { status: true } } } });
  const failed = attachments.filter((a) => a.media.status === 'FAILED' || a.media.status === 'REJECTED');
  const remaining = attachments.filter((a) => !failed.includes(a));

  if (failed.length > 0) {
    await prisma.postMedia.deleteMany({ where: { postId, mediaId: { in: failed.map((a) => a.mediaId) } } });
    if (remaining.length === 0 && content.trim() === '') {
      // Nothing left to publish. (The worker may have withdrawn it already.)
      const withdrawn = await prisma.post.updateMany({ where: { id: postId, deletedAt: null }, data: { deletedAt: new Date() } });
      if (withdrawn.count === 1) {
        await prisma.userProfile.updateMany({ where: { userId: authorId, postCount: { gt: 0 } }, data: { postCount: { decrement: 1 } } });
      }
      return 'WITHDRAWN';
    }
  }
  if (!remaining.every((a) => a.media.status === 'READY')) return 'PENDING';
  const published = await prisma.post.updateMany({ where: { id: postId, status: 'PROCESSING' }, data: { status: 'ACTIVE' } });
  return published.count === 1 ? 'PUBLISHED' : 'PENDING';
}

export interface CreatePostOptions {
  /**
   * Post inside this community. The caller (the communities module) has
   * already checked that the author is a member of it.
   */
  communityId?: string;
}

export async function createPost(userId: string, input: CreatePostData, options: CreatePostOptions = {}): Promise<PostView> {
  const { prisma } = deps;
  await assertNotRestricted(userId, 'post');

  const tags = extractHashtags(input.content, 100);
  if (tags.length > limits.post.maxHashtags) {
    throw Errors.field('content', `Use at most ${limits.post.maxHashtags} hashtags in a post.`);
  }

  // --- attachments: must be the author's own, unused, and uploaded ----------
  const media = input.mediaIds.length
    ? await prisma.mediaAsset.findMany({
        where: { id: { in: input.mediaIds }, ownerId: userId, purpose: 'POST', deletedAt: null },
        select: { id: true, kind: true, status: true, postMedia: { select: { id: true }, take: 1 } },
      })
    : [];
  if (media.length !== new Set(input.mediaIds).size) throw Errors.field('mediaIds', 'One or more attachments could not be found.');
  for (const m of media) {
    if (m.postMedia.length > 0) throw Errors.field('mediaIds', 'An attachment is already used in another post.');
    if (m.status === 'PENDING_UPLOAD') throw Errors.field('mediaIds', 'An attachment has not finished uploading.');
    if (m.status === 'FAILED' || m.status === 'REJECTED') throw Errors.field('mediaIds', 'An attachment could not be processed. Remove it and try again.');
    if (m.kind !== 'IMAGE' && m.kind !== 'VIDEO' && m.kind !== 'GIF') throw Errors.field('mediaIds', 'Only photos, GIFs and videos can be posted.');
  }
  const hasVideo = media.some((m) => m.kind === 'VIDEO');
  if (input.asReel && !(media.length === 1 && hasVideo)) throw Errors.field('mediaIds', 'A reel needs exactly one video.');

  // --- quote: only public posts may be quoted, or the author's own ----------
  let quotedAuthorId: string | null = null;
  if (input.quotedPostId) {
    const quoted = await requireVisiblePost(input.quotedPostId, userId);
    const isPublic = quoted.visibility === 'PUBLIC' && !quoted.author.privacy?.isPrivate;
    if (!isPublic && quoted.authorId !== userId) throw Errors.forbidden('Only public posts can be quoted.');
    quotedAuthorId = quoted.authorId;
  }

  const urls = extractUrls(input.content);
  const linkUrl = input.linkUrl ?? urls[0] ?? null;
  const type: PostType = input.poll
    ? 'POLL'
    : input.asReel
      ? 'REEL'
      : hasVideo
        ? 'VIDEO'
        : media.length > 0
          ? 'IMAGE'
          : linkUrl
            ? 'LINK'
            : 'TEXT';

  // --- automated screening (throws on REJECT) -------------------------------
  const screening = await screenContent({
    kind: 'POST',
    text: [input.content, ...(input.poll?.options ?? [])].join('\n'),
    authorId: userId,
  });
  const held = screening.verdict === 'HOLD';
  const pendingMedia = media.some((m) => m.status !== 'READY');
  const status = held ? 'HELD' : pendingMedia ? 'PROCESSING' : 'ACTIVE';

  const mentioned = await resolveMentions(userId, input.content);
  const position = new Map(input.mediaIds.map((id, index) => [id, index]));

  const post = await prisma.$transaction(async (tx) => {
    const created = await tx.post.create({
      data: {
        authorId: userId,
        type,
        content: input.content,
        visibility: input.visibility,
        status,
        quotedPostId: input.quotedPostId ?? null,
        communityId: options.communityId ?? null,
        linkUrl,
        audioTitle: type === 'REEL' ? (input.audioTitle ?? 'Original audio') : null,
        isSensitive: input.isSensitive,
        commentsDisabled: input.commentsDisabled,
        media: media.length
          ? { create: media.map((m) => ({ mediaId: m.id, position: position.get(m.id) ?? 0 })) }
          : undefined,
        poll: input.poll
          ? {
              create: {
                expiresAt: new Date(Date.now() + input.poll.durationHours * 3600_000),
                options: { create: input.poll.options.map((text, index) => ({ text, position: index })) },
              },
            }
          : undefined,
      },
      select: { id: true },
    });
    await syncHashtags(tx, created.id, tags);
    await syncMentions(tx, created.id, mentioned);
    await tx.userProfile.update({ where: { userId }, data: { postCount: { increment: 1 } } });
    if (options.communityId) {
      await tx.community.update({ where: { id: options.communityId }, data: { postCount: { increment: 1 } } });
    }
    if (input.quotedPostId) {
      await tx.post.update({ where: { id: input.quotedPostId }, data: { quoteCount: { increment: 1 } } });
    }
    return created;
  });

  if (screening.hits.length > 0) {
    await recordAutomatedFlags(
      { targetType: 'POST', targetId: post.id, targetUserId: userId, snapshot: { content: input.content, postType: type } },
      screening,
    );
  }
  if (status === 'ACTIVE') {
    await announcePost(post.id, userId, input.content, mentioned, quotedAuthorId);
  } else if (status === 'PROCESSING') {
    const outcome = await reconcilePendingPost(post.id, userId, input.content);
    if (outcome === 'WITHDRAWN') throw Errors.field('mediaIds', 'An attachment could not be processed. Remove it and try again.');
    if (outcome === 'PUBLISHED') await announcePost(post.id, userId, input.content, mentioned, quotedAuthorId);
  }
  enqueueSafely(deps.jobs.enqueue('search', 'index', { kind: 'post', id: post.id, op: 'upsert' }), 'search.index');
  track('post_created', userId, { postType: type });

  const view = (await hydratePosts([post.id], userId, { includeOwnPending: true })).get(post.id);
  if (!view) throw Errors.notFound('Post');
  return view;
}

// ------------------------------------------------------------ read / write --

export async function getPost(postId: string, viewerId: string | null): Promise<PostView> {
  const view = (await hydratePosts([postId], viewerId, { includeOwnPending: true })).get(postId);
  if (!view) throw Errors.notFound('Post');
  return view;
}

export async function updatePost(userId: string, postId: string, input: UpdatePostData): Promise<PostView> {
  const { prisma } = deps;
  // Ownership is part of the query: someone else's post id is simply a 404.
  const post = await prisma.post.findFirst({
    where: { id: postId, authorId: userId, deletedAt: null, status: { not: 'REMOVED' } },
    select: { id: true, content: true, createdAt: true, status: true, communityId: true, poll: { select: { voteCount: true } } },
  });
  if (!post) throw Errors.notFound('Post');
  if (post.communityId && input.visibility !== undefined && input.visibility !== 'PUBLIC') {
    throw Errors.field('visibility', 'A community post is visible to the whole community.');
  }

  const contentChanged = input.content !== undefined && input.content !== post.content;
  let mentionedNew: string[] = [];
  let held = false;

  if (contentChanged) {
    const ageMinutes = (Date.now() - post.createdAt.getTime()) / 60_000;
    if (ageMinutes > limits.post.editWindowMinutes) {
      throw Errors.forbidden(`Posts can only be edited within ${limits.post.editWindowMinutes} minutes of posting.`);
    }
    if (post.poll && post.poll.voteCount > 0) throw Errors.forbidden('A poll cannot be edited once people have voted.');
    await assertNotRestricted(userId, 'post');
    const tags = extractHashtags(input.content!, 100);
    if (tags.length > limits.post.maxHashtags) {
      throw Errors.field('content', `Use at most ${limits.post.maxHashtags} hashtags in a post.`);
    }
    const screening = await screenContent({ kind: 'POST', text: input.content!, authorId: userId });
    held = screening.verdict === 'HOLD';
    const mentioned = await resolveMentions(userId, input.content!);

    await prisma.$transaction(async (tx) => {
      await tx.post.update({
        where: { id: postId },
        data: { content: input.content, editedAt: new Date(), ...(held ? { status: 'HELD' } : {}) },
      });
      await syncHashtags(tx, postId, tags);
      mentionedNew = await syncMentions(tx, postId, mentioned);
    });
    if (screening.hits.length > 0) {
      await recordAutomatedFlags(
        { targetType: 'POST', targetId: postId, targetUserId: userId, snapshot: { content: input.content, edited: true } },
        screening,
      );
    }
  }

  const settings: Prisma.PostUpdateInput = {};
  if (input.visibility !== undefined) settings.visibility = input.visibility;
  if (input.isSensitive !== undefined) settings.isSensitive = input.isSensitive;
  if (input.commentsDisabled !== undefined) settings.commentsDisabled = input.commentsDisabled;
  if (Object.keys(settings).length > 0) await prisma.post.update({ where: { id: postId }, data: settings });

  if (contentChanged && !held && post.status === 'ACTIVE') {
    await announcePost(postId, userId, input.content!, mentionedNew, null);
  }
  enqueueSafely(deps.jobs.enqueue('search', 'index', { kind: 'post', id: postId, op: 'upsert' }), 'search.index');
  return getPost(postId, userId);
}

/** Soft-delete a post and keep every counter that referenced it exact. */
export async function removePostRecord(tx: Tx, postId: string): Promise<void> {
  const post = await tx.post.findUnique({
    where: { id: postId },
    select: { authorId: true, quotedPostId: true, communityId: true, deletedAt: true, hashtags: { select: { hashtagId: true } } },
  });
  if (!post || post.deletedAt) return;
  await tx.post.update({ where: { id: postId }, data: { deletedAt: new Date(), pinnedAt: null } });
  await tx.userProfile.updateMany({ where: { userId: post.authorId, postCount: { gt: 0 } }, data: { postCount: { decrement: 1 } } });
  if (post.communityId) {
    await tx.community.updateMany({ where: { id: post.communityId, postCount: { gt: 0 } }, data: { postCount: { decrement: 1 } } });
  }
  const hashtagIds = post.hashtags.map((h) => h.hashtagId);
  if (hashtagIds.length) {
    await tx.hashtag.updateMany({ where: { id: { in: hashtagIds }, postCount: { gt: 0 } }, data: { postCount: { decrement: 1 } } });
  }
  if (post.quotedPostId) {
    await tx.post.updateMany({ where: { id: post.quotedPostId, quoteCount: { gt: 0 } }, data: { quoteCount: { decrement: 1 } } });
  }
}

export async function deletePost(userId: string, postId: string): Promise<void> {
  const post = await deps.prisma.post.findFirst({ where: { id: postId, authorId: userId, deletedAt: null }, select: { id: true } });
  if (!post) throw Errors.notFound('Post');
  await deps.prisma.$transaction((tx) => removePostRecord(tx, postId));
  enqueueSafely(deps.jobs.enqueue('search', 'index', { kind: 'post', id: postId, op: 'remove' }), 'search.index');
}

// -------------------------------------------------------------- engagement --

export async function likePost(userId: string, postId: string): Promise<{ liked: true; likeCount: number | null }> {
  const post = await requireVisiblePost(postId, userId);
  const { likeCount, created } = await deps.prisma.$transaction(async (tx) => {
    const inserted = await tx.postLike.createMany({ data: [{ postId, userId }], skipDuplicates: true });
    const updated =
      inserted.count === 1
        ? await tx.post.update({ where: { id: postId }, data: { likeCount: { increment: 1 } }, select: { likeCount: true } })
        : await tx.post.findUniqueOrThrow({ where: { id: postId }, select: { likeCount: true } });
    return { likeCount: updated.likeCount, created: inserted.count === 1 };
  });
  if (created) {
    await notify({
      type: 'LIKE',
      recipientId: post.authorId,
      actorId: userId,
      entityType: 'POST',
      entityId: postId,
      data: { excerpt: excerpt(post.content) },
      dedupeKey: dedupe.like(postId, userId),
    });
    recordAffinity(userId, post.authorId, 1, postId);
    track('like', userId, { postId });
  }
  const hidden = post.author.privacy?.hideLikes && post.authorId !== userId;
  return { liked: true, likeCount: hidden ? null : likeCount };
}

export async function unlikePost(userId: string, postId: string): Promise<{ liked: false; likeCount: number | null }> {
  const post = await requireVisiblePost(postId, userId);
  const likeCount = await deps.prisma.$transaction(async (tx) => {
    const removed = await tx.postLike.deleteMany({ where: { postId, userId } });
    if (removed.count === 1) {
      await tx.post.updateMany({ where: { id: postId, likeCount: { gt: 0 } }, data: { likeCount: { decrement: 1 } } });
    }
    return (await tx.post.findUniqueOrThrow({ where: { id: postId }, select: { likeCount: true } })).likeCount;
  });
  await retractNotification(dedupe.like(postId, userId));
  const hidden = post.author.privacy?.hideLikes && post.authorId !== userId;
  return { liked: false, likeCount: hidden ? null : likeCount };
}

export async function setReaction(userId: string, postId: string, type: ReactionType): Promise<{ reaction: ReactionType; reactionCount: number }> {
  const post = await requireVisiblePost(postId, userId);
  const { reactionCount, created } = await deps.prisma.$transaction(async (tx) => {
    const existing = await tx.postReaction.findUnique({ where: { postId_userId: { postId, userId } }, select: { type: true } });
    if (existing) {
      if (existing.type !== type) await tx.postReaction.update({ where: { postId_userId: { postId, userId } }, data: { type } });
      const current = await tx.post.findUniqueOrThrow({ where: { id: postId }, select: { reactionCount: true } });
      return { reactionCount: current.reactionCount, created: false };
    }
    await tx.postReaction.create({ data: { postId, userId, type } });
    const updated = await tx.post.update({ where: { id: postId }, data: { reactionCount: { increment: 1 } }, select: { reactionCount: true } });
    return { reactionCount: updated.reactionCount, created: true };
  });
  if (created) {
    await notify({
      type: 'REACTION',
      recipientId: post.authorId,
      actorId: userId,
      entityType: 'POST',
      entityId: postId,
      data: { reaction: type, excerpt: excerpt(post.content) },
      dedupeKey: dedupe.reaction(postId, userId),
    });
    recordAffinity(userId, post.authorId, 1, postId);
  }
  return { reaction: type, reactionCount };
}

export async function removeReaction(userId: string, postId: string): Promise<{ reaction: null; reactionCount: number }> {
  await requireVisiblePost(postId, userId);
  const reactionCount = await deps.prisma.$transaction(async (tx) => {
    const removed = await tx.postReaction.deleteMany({ where: { postId, userId } });
    if (removed.count === 1) {
      await tx.post.updateMany({ where: { id: postId, reactionCount: { gt: 0 } }, data: { reactionCount: { decrement: 1 } } });
    }
    return (await tx.post.findUniqueOrThrow({ where: { id: postId }, select: { reactionCount: true } })).reactionCount;
  });
  await retractNotification(dedupe.reaction(postId, userId));
  return { reaction: null, reactionCount };
}

export async function repost(userId: string, postId: string): Promise<{ reposted: true; repostCount: number }> {
  await assertNotRestricted(userId, 'post');
  const post = await requireVisiblePost(postId, userId);
  // Reposting widens the audience, so only genuinely public posts qualify.
  const isPublic = post.visibility === 'PUBLIC' && !post.author.privacy?.isPrivate;
  if (!isPublic) throw Errors.forbidden('Only public posts can be reposted.');

  const { repostCount, created } = await deps.prisma.$transaction(async (tx) => {
    const inserted = await tx.repost.createMany({ data: [{ postId, userId }], skipDuplicates: true });
    const updated =
      inserted.count === 1
        ? await tx.post.update({ where: { id: postId }, data: { repostCount: { increment: 1 } }, select: { repostCount: true } })
        : await tx.post.findUniqueOrThrow({ where: { id: postId }, select: { repostCount: true } });
    return { repostCount: updated.repostCount, created: inserted.count === 1 };
  });
  if (created) {
    await notify({
      type: 'REPOST',
      recipientId: post.authorId,
      actorId: userId,
      entityType: 'POST',
      entityId: postId,
      data: { excerpt: excerpt(post.content) },
      dedupeKey: dedupe.repost(postId, userId),
    });
    recordAffinity(userId, post.authorId, 3, postId);
    track('repost', userId, { postId });
  }
  return { reposted: true, repostCount };
}

export async function undoRepost(userId: string, postId: string): Promise<{ reposted: false; repostCount: number }> {
  const repostCount = await deps.prisma.$transaction(async (tx) => {
    const removed = await tx.repost.deleteMany({ where: { postId, userId } });
    if (removed.count === 1) {
      await tx.post.updateMany({ where: { id: postId, repostCount: { gt: 0 } }, data: { repostCount: { decrement: 1 } } });
    }
    const current = await tx.post.findUnique({ where: { id: postId }, select: { repostCount: true } });
    return current?.repostCount ?? 0;
  });
  await retractNotification(dedupe.repost(postId, userId));
  return { reposted: false, repostCount };
}

export async function hidePost(userId: string, postId: string, reason: 'HIDDEN' | 'NOT_INTERESTED'): Promise<void> {
  const post = await requireVisiblePost(postId, userId);
  if (post.authorId === userId) throw Errors.badRequest('You cannot hide your own post. Delete it instead.');
  await deps.prisma.$transaction(async (tx) => {
    const inserted = await tx.postHide.createMany({ data: [{ postId, userId, reason }], skipDuplicates: true });
    if (inserted.count === 1) await tx.post.update({ where: { id: postId }, data: { hideCount: { increment: 1 } } });
  });
}

export async function unhidePost(userId: string, postId: string): Promise<void> {
  await deps.prisma.$transaction(async (tx) => {
    const removed = await tx.postHide.deleteMany({ where: { postId, userId } });
    if (removed.count === 1) {
      await tx.post.updateMany({ where: { id: postId, hideCount: { gt: 0 } }, data: { hideCount: { decrement: 1 } } });
    }
  });
}

export async function sharePost(userId: string | null, postId: string): Promise<{ url: string }> {
  const post = await requireVisiblePost(postId, userId);
  await deps.prisma.post.update({ where: { id: postId }, data: { shareCount: { increment: 1 } } });
  if (userId) {
    recordAffinity(userId, post.authorId, 2, postId);
    track('share', userId, { postId });
  }
  return { url: new URL(`/post/${postId}`, deps.env.APP_URL).toString() };
}

export async function votePoll(userId: string, postId: string, optionId: string): Promise<PostView> {
  await requireVisiblePost(postId, userId);
  const poll = await deps.prisma.poll.findUnique({
    where: { postId },
    select: { id: true, expiresAt: true, options: { select: { id: true } } },
  });
  if (!poll) throw Errors.notFound('Poll');
  if (poll.expiresAt <= new Date()) throw Errors.gone('This poll has closed.');
  if (!poll.options.some((o) => o.id === optionId)) throw Errors.field('optionId', 'That option does not belong to this poll.');

  await deps.prisma.$transaction(async (tx) => {
    // One vote per person, enforced by the (poll_id, user_id) primary key.
    const inserted = await tx.pollVote.createMany({ data: [{ pollId: poll.id, userId, optionId }], skipDuplicates: true });
    if (inserted.count !== 1) throw Errors.conflict('You have already voted in this poll.');
    await tx.pollOption.update({ where: { id: optionId }, data: { voteCount: { increment: 1 } } });
    await tx.poll.update({ where: { id: poll.id }, data: { voteCount: { increment: 1 } } });
  });
  return getPost(postId, userId);
}

const VIEW_BUFFER_KEY = 'post:views:pending';

/**
 * Count impressions. Views are buffered in Redis and flushed to PostgreSQL in
 * batches by the worker, so a busy feed does not turn every scroll into a
 * row update. Each viewer counts at most once per post per hour.
 */
export async function recordViews(viewerId: string, postIds: string[]): Promise<void> {
  const unique = [...new Set(postIds)];
  const guards = deps.redis.pipeline();
  for (const id of unique) guards.set(`pv:${id}:${viewerId}`, '1', 'EX', 3600, 'NX');
  const results = await guards.exec();
  const fresh = unique.filter((_, index) => results?.[index]?.[1] === 'OK');
  if (fresh.length === 0) return;
  const counts = deps.redis.pipeline();
  for (const id of fresh) counts.hincrby(VIEW_BUFFER_KEY, id, 1);
  await counts.exec();
  track('post_viewed', viewerId, { position: fresh.length });
}

/** People who liked a post. Hidden when the author hides like counts. */
export async function assertCanSeeLikers(postId: string, viewerId: string | null): Promise<void> {
  const post = await requireVisiblePost(postId, viewerId);
  if (post.author.privacy?.hideLikes && post.authorId !== viewerId) {
    throw Errors.forbidden('The author has hidden likes on this post.');
  }
}
