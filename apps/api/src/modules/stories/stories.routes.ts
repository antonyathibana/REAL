import type { z } from 'zod';
import { limits } from '@app/config';
import type { Prisma } from '@app/database';
import { toMediaView } from '@app/storage';
import {
  createStorySchema,
  cursorQuery,
  storyHiddenUsersSchema,
  storyReactionSchema,
  storyReplySchema,
  type Page,
  type StoryItemView,
  type StoryTrayEntry,
  type StoryViewerView,
  type UserSummary,
} from '@app/types';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';
import { createModuleRouter, idParams, usernameParams } from '../../core/http';
import { decodeKeyset, encodeKeyset, toPage } from '../../core/pagination';
import {
  assertNotRestricted,
  canViewContent,
  isBlockedEitherWay,
  loadUserSummaries,
  requireVisibleUser,
  toUserSummary,
  userSummarySelect,
} from '../../core/users';
import { openDirectConversation, sendMessage } from '../messages/messages.service';
import { screenContent } from '../moderation/screening';
import { dedupe, notify } from '../notifications/notify';

/**
 * Stories: image, video or text posts that disappear after 24 hours.
 * Audience = the author's followers (or anyone who can see the account, for
 * PUBLIC stories), minus anyone on the author's "hide my story from" list.
 */

const { router, route } = createModuleRouter('stories', '/stories');

const storySelect = {
  id: true,
  authorId: true,
  type: true,
  text: true,
  background: true,
  visibility: true,
  status: true,
  viewCount: true,
  expiresAt: true,
  createdAt: true,
  media: { select: { media: true } },
} satisfies Prisma.StorySelect;

type StoryRow = Prisma.StoryGetPayload<{ select: typeof storySelect }>;

const liveStory = (): Prisma.StoryWhereInput => ({ deletedAt: null, status: 'ACTIVE', expiresAt: { gt: new Date() } });

async function toStoryItems(rows: StoryRow[], viewerId: string): Promise<StoryItemView[]> {
  const ids = rows.map((r) => r.id);
  const [views, reactions] = await Promise.all([
    deps.prisma.storyView.findMany({ where: { viewerId, storyId: { in: ids } }, select: { storyId: true } }),
    deps.prisma.storyReaction.findMany({ where: { userId: viewerId, storyId: { in: ids } }, select: { storyId: true, emoji: true } }),
  ]);
  const seen = new Set(views.map((v) => v.storyId));
  const mine = new Map(reactions.map((r) => [r.storyId, r.emoji]));
  return Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      type: r.type,
      text: r.text,
      background: r.background,
      media: r.media ? await toMediaView(deps.storage, r.media.media) : null,
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
      seen: r.authorId === viewerId || seen.has(r.id),
      // Only the author learns how many people watched.
      viewCount: r.authorId === viewerId ? r.viewCount : null,
      myReaction: mine.get(r.id) ?? null,
    })),
  );
}

/** May this viewer see this author's stories at all? */
async function canSeeStoriesOf(viewerId: string, authorId: string): Promise<{ allowed: boolean; follows: boolean }> {
  if (viewerId === authorId) return { allowed: true, follows: true };
  if (await isBlockedEitherWay(viewerId, authorId)) return { allowed: false, follows: false };
  const [hidden, follow] = await Promise.all([
    deps.prisma.storyHiddenUser.findUnique({
      where: { ownerId_hiddenUserId: { ownerId: authorId, hiddenUserId: viewerId } },
      select: { ownerId: true },
    }),
    deps.prisma.follow.findUnique({
      where: { followerId_followingId: { followerId: viewerId, followingId: authorId } },
      select: { followerId: true },
    }),
  ]);
  if (hidden) return { allowed: false, follows: Boolean(follow) };
  return { allowed: Boolean(follow) || (await canViewContent(viewerId, authorId)), follows: Boolean(follow) };
}

/** A live story the viewer is allowed to open, or 404. */
async function requireViewableStory(storyId: string, viewerId: string): Promise<StoryRow> {
  const story = await deps.prisma.story.findFirst({ where: { id: storyId, ...liveStory() }, select: storySelect });
  if (!story) throw Errors.notFound('Story');
  const access = await canSeeStoriesOf(viewerId, story.authorId);
  if (!access.allowed || (story.visibility === 'FOLLOWERS' && !access.follows)) throw Errors.notFound('Story');
  return story;
}

route({
  method: 'get',
  path: '/feed',
  summary: 'Story tray: live stories from you and the accounts you follow',
  handler: async ({ userId }): Promise<StoryTrayEntry[]> => {
    const stories = await deps.prisma.story.findMany({
      where: {
        ...liveStory(),
        OR: [
          { authorId: userId },
          {
            author: {
              status: 'ACTIVE',
              followers: { some: { followerId: userId } },
              mutesReceived: { none: { muterId: userId } },
              blocksMade: { none: { blockedId: userId } },
              blocksReceived: { none: { blockerId: userId } },
              storyHiddenFrom: { none: { hiddenUserId: userId } },
            },
          },
        ],
      },
      orderBy: { createdAt: 'asc' },
      take: 500,
      select: storySelect,
    });
    if (stories.length === 0) return [];

    const items = await toStoryItems(stories, userId);
    const authors = await loadUserSummaries(stories.map((s) => s.authorId));
    const grouped = new Map<string, StoryItemView[]>();
    stories.forEach((story, index) => {
      const list = grouped.get(story.authorId) ?? [];
      list.push(items[index]!);
      grouped.set(story.authorId, list);
    });

    const tray: StoryTrayEntry[] = [];
    for (const [authorId, list] of grouped) {
      const author = authors.get(authorId);
      if (!author) continue;
      tray.push({ author, hasUnseen: list.some((s) => !s.seen), latestAt: list[list.length - 1]!.createdAt, stories: list });
    }
    // Your own story first, then unseen before seen, newest first within each.
    return tray.sort((a, b) => {
      if (a.author.id === userId) return -1;
      if (b.author.id === userId) return 1;
      if (a.hasUnseen !== b.hasUnseen) return a.hasUnseen ? -1 : 1;
      return b.latestAt.localeCompare(a.latestAt);
    });
  },
});

route({
  method: 'post',
  path: '',
  summary: 'Post a story (image, video or text). It expires after 24 hours.',
  verified: true,
  rateLimit: 'createPost',
  body: createStorySchema,
  status: 201,
  handler: async ({ userId, body }): Promise<StoryItemView> => {
    const input = body as z.output<typeof createStorySchema>;
    await assertNotRestricted(userId, 'post');

    let pending = false;
    if (input.type !== 'TEXT') {
      const media = await deps.prisma.mediaAsset.findFirst({
        where: { id: input.mediaId, ownerId: userId, purpose: 'STORY', deletedAt: null },
        select: { kind: true, status: true, storyMedia: { select: { id: true }, take: 1 } },
      });
      if (!media || media.storyMedia.length > 0) throw Errors.field('mediaId', 'That attachment could not be used.');
      const expected = input.type === 'VIDEO' ? 'VIDEO' : 'IMAGE';
      if (media.kind !== expected) throw Errors.field('mediaId', `A ${input.type.toLowerCase()} story needs a ${expected.toLowerCase()}.`);
      if (media.status === 'PENDING_UPLOAD' || media.status === 'FAILED' || media.status === 'REJECTED') {
        throw Errors.field('mediaId', 'That attachment is not ready.');
      }
      pending = media.status !== 'READY';
    }
    if (input.text) {
      const screening = await screenContent({ kind: 'POST', text: input.text, authorId: userId });
      if (screening.verdict === 'HOLD') throw Errors.contentRejected('This breaks our community rules and cannot be posted.');
    }

    const story = await deps.prisma.story.create({
      data: {
        authorId: userId,
        type: input.type,
        text: input.text ?? null,
        background: input.type === 'TEXT' ? (input.background ?? 'marigold') : null,
        visibility: input.visibility,
        // Published by the worker once the media has been processed.
        status: pending ? 'PROCESSING' : 'ACTIVE',
        expiresAt: new Date(Date.now() + limits.story.ttlHours * 3600_000),
        media: input.type !== 'TEXT' && input.mediaId ? { create: { mediaId: input.mediaId } } : undefined,
      },
      select: storySelect,
    });

    if (pending && input.mediaId) {
      // The worker may have finished between our status read and the insert
      // above, in which case it found no story to publish. Settle it here;
      // the compare-and-set makes this safe alongside the worker.
      const media = await deps.prisma.mediaAsset.findUnique({ where: { id: input.mediaId }, select: { status: true } });
      if (media?.status === 'READY') {
        await deps.prisma.story.updateMany({ where: { id: story.id, status: 'PROCESSING' }, data: { status: 'ACTIVE' } });
      } else if (media?.status === 'FAILED' || media?.status === 'REJECTED') {
        await deps.prisma.story.updateMany({ where: { id: story.id, deletedAt: null }, data: { deletedAt: new Date() } });
        throw Errors.field('mediaId', 'That attachment could not be processed. Try a different file.');
      }
      const fresh = await deps.prisma.story.findUniqueOrThrow({ where: { id: story.id }, select: storySelect });
      return (await toStoryItems([fresh], userId))[0]!;
    }
    return (await toStoryItems([story], userId))[0]!;
  },
});

route({
  method: 'get',
  path: '/hidden-users',
  summary: 'Accounts your stories are hidden from',
  handler: async ({ userId }): Promise<UserSummary[]> => {
    const rows = await deps.prisma.storyHiddenUser.findMany({
      where: { ownerId: userId },
      orderBy: { createdAt: 'desc' },
      select: { hidden: { select: userSummarySelect } },
    });
    return rows.map((r) => toUserSummary(r.hidden));
  },
});

route({
  method: 'put',
  path: '/hidden-users',
  summary: 'Replace the list of accounts your stories are hidden from',
  body: storyHiddenUsersSchema,
  handler: async ({ userId, body }) => {
    const ids = [...new Set(body.userIds)].filter((id) => id !== userId);
    const existing = ids.length
      ? await deps.prisma.user.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true } })
      : [];
    await deps.prisma.$transaction([
      deps.prisma.storyHiddenUser.deleteMany({ where: { ownerId: userId } }),
      deps.prisma.storyHiddenUser.createMany({ data: existing.map((u) => ({ ownerId: userId, hiddenUserId: u.id })) }),
    ]);
    return { count: existing.length };
  },
});

route({
  method: 'get',
  path: '/user/:username',
  summary: "One account's live stories",
  params: usernameParams,
  handler: async ({ userId, params }): Promise<StoryTrayEntry | null> => {
    const target = await requireVisibleUser({ username: params.username }, userId);
    const access = await canSeeStoriesOf(userId, target.id);
    if (!access.allowed) return null;
    const stories = await deps.prisma.story.findMany({
      where: { authorId: target.id, ...liveStory(), ...(access.follows ? {} : { visibility: 'PUBLIC' }) },
      orderBy: { createdAt: 'asc' },
      select: storySelect,
    });
    if (stories.length === 0) return null;
    const items = await toStoryItems(stories, userId);
    const author = (await loadUserSummaries([target.id])).get(target.id)!;
    return { author, hasUnseen: items.some((s) => !s.seen), latestAt: items[items.length - 1]!.createdAt, stories: items };
  },
});

route({
  method: 'post',
  path: '/:id/view',
  summary: 'Mark a story as seen',
  params: idParams,
  handler: async ({ userId, params }) => {
    const story = await requireViewableStory(params.id, userId);
    if (story.authorId !== userId) {
      await deps.prisma.$transaction(async (tx) => {
        const inserted = await tx.storyView.createMany({ data: [{ storyId: story.id, viewerId: userId }], skipDuplicates: true });
        if (inserted.count === 1) await tx.story.update({ where: { id: story.id }, data: { viewCount: { increment: 1 } } });
      });
    }
    return { seen: true };
  },
});

route({
  method: 'get',
  path: '/:id/viewers',
  summary: 'Who viewed your story, with their reactions (author only)',
  params: idParams,
  query: cursorQuery,
  handler: async ({ userId, params, query }): Promise<Page<StoryViewerView>> => {
    // Scoped to the author: for anyone else this story's viewers do not exist.
    const story = await deps.prisma.story.findFirst({ where: { id: params.id, authorId: userId, deletedAt: null }, select: { id: true } });
    if (!story) throw Errors.notFound('Story');
    const cursor = decodeKeyset(query.cursor);
    const rows = await deps.prisma.storyView.findMany({
      where: {
        storyId: story.id,
        ...(cursor ? { OR: [{ viewedAt: { lt: cursor.createdAt } }, { viewedAt: cursor.createdAt, viewerId: { lt: cursor.id } }] } : {}),
      },
      orderBy: [{ viewedAt: 'desc' }, { viewerId: 'desc' }],
      take: query.limit + 1,
      select: { viewedAt: true, viewerId: true, viewer: { select: userSummarySelect } },
    });
    const reactions = await deps.prisma.storyReaction.findMany({
      where: { storyId: story.id, userId: { in: rows.map((r) => r.viewerId) } },
      select: { userId: true, emoji: true },
    });
    const byUser = new Map(reactions.map((r) => [r.userId, r.emoji]));
    return toPage(
      rows,
      query.limit,
      (r) => encodeKeyset({ createdAt: r.viewedAt, id: r.viewerId }),
      (r) => ({ user: toUserSummary(r.viewer), viewedAt: r.viewedAt.toISOString(), reaction: byUser.get(r.viewerId) ?? null }),
    );
  },
});

route({
  method: 'put',
  path: '/:id/reaction',
  summary: 'React to a story',
  verified: true,
  rateLimit: 'writeContent',
  params: idParams,
  body: storyReactionSchema,
  handler: async ({ userId, params, body }) => {
    const story = await requireViewableStory(params.id, userId);
    await deps.prisma.storyReaction.upsert({
      where: { storyId_userId: { storyId: story.id, userId } },
      create: { storyId: story.id, userId, emoji: body.emoji },
      update: { emoji: body.emoji },
    });
    await notify({
      type: 'STORY_REACTION',
      recipientId: story.authorId,
      actorId: userId,
      entityType: 'STORY',
      entityId: story.id,
      data: { emoji: body.emoji },
      dedupeKey: dedupe.storyReaction(story.id, userId),
    });
    return { emoji: body.emoji };
  },
});

route({
  method: 'post',
  path: '/:id/reply',
  summary: 'Reply to a story (delivered as a direct message)',
  verified: true,
  rateLimit: 'message',
  params: idParams,
  body: storyReplySchema,
  handler: async ({ userId, params, body }) => {
    const story = await requireViewableStory(params.id, userId);
    if (story.authorId === userId) throw Errors.badRequest('You cannot reply to your own story.');
    const conversation = await openDirectConversation(userId, story.authorId);
    const message = await sendMessage(
      userId,
      conversation.id,
      { content: body.content, mediaIds: [] },
      { storyId: story.id, type: 'STORY_REPLY' },
    );
    return { conversationId: conversation.id, message };
  },
});

route({
  method: 'delete',
  path: '/:id',
  summary: 'Delete your story',
  params: idParams,
  handler: async ({ userId, params }) => {
    const removed = await deps.prisma.story.updateMany({
      where: { id: params.id, authorId: userId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    if (removed.count !== 1) throw Errors.notFound('Story');
    return { deleted: true };
  },
});

export const storiesRouter = router;
