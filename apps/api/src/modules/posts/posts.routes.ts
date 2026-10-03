import {
  createPostSchema,
  cursorQuery,
  hidePostSchema,
  pollVoteSchema,
  postViewsSchema,
  reactionSchema,
  updatePostSchema,
} from '@app/types';
import { deps } from '../../core/deps';
import { createModuleRouter, idParams } from '../../core/http';
import { decodeKeyset, encodeKeyset, keysetOrder, keysetWhere, toPage } from '../../core/pagination';
import { toUserListItems, userListSelect } from '../../core/users';
import { visiblePostWhere } from '@app/database';
import { hydrateOrdered } from './post.view';
import {
  assertCanSeeLikers,
  createPost,
  deletePost,
  getPost,
  hidePost,
  likePost,
  recordViews,
  removeReaction,
  repost,
  requireVisiblePost,
  setReaction,
  sharePost,
  undoRepost,
  unhidePost,
  unlikePost,
  updatePost,
  votePoll,
} from './posts.service';

const { router, route } = createModuleRouter('posts', '/posts');

route({
  method: 'post',
  path: '',
  summary: 'Create a post (text, media, link, poll, quote or reel)',
  verified: true,
  rateLimit: 'createPost',
  body: createPostSchema,
  status: 201,
  handler: ({ userId, body }) => createPost(userId, body),
});

route({
  method: 'post',
  path: '/views',
  summary: 'Record that posts were seen (batched impressions)',
  body: postViewsSchema,
  handler: async ({ userId, body }) => {
    await recordViews(userId, body.postIds);
    return { recorded: true };
  },
});

route({
  method: 'get',
  path: '/:id',
  summary: 'Get one post',
  params: idParams,
  handler: ({ params, viewerId }) => getPost(params.id, viewerId),
});

route({
  method: 'patch',
  path: '/:id',
  summary: 'Edit your post',
  description: 'Text is editable for a limited window after posting; audience and comment settings at any time.',
  verified: true,
  rateLimit: 'writeContent',
  params: idParams,
  body: updatePostSchema,
  handler: ({ userId, params, body }) => updatePost(userId, params.id, body),
});

route({
  method: 'delete',
  path: '/:id',
  summary: 'Delete your post',
  params: idParams,
  handler: async ({ userId, params }) => {
    await deletePost(userId, params.id);
    return { deleted: true };
  },
});

route({
  method: 'post',
  path: '/:id/like',
  summary: 'Like a post',
  verified: true,
  rateLimit: 'writeContent',
  params: idParams,
  handler: ({ userId, params }) => likePost(userId, params.id),
});

route({
  method: 'delete',
  path: '/:id/like',
  summary: 'Remove your like',
  params: idParams,
  handler: ({ userId, params }) => unlikePost(userId, params.id),
});

route({
  method: 'get',
  path: '/:id/likes',
  summary: 'People who liked a post',
  params: idParams,
  query: cursorQuery,
  handler: async ({ params, query, viewerId }) => {
    await assertCanSeeLikers(params.id, viewerId);
    const cursor = decodeKeyset(query.cursor);
    const rows = await deps.prisma.postLike.findMany({
      where: {
        postId: params.id,
        user: { status: 'ACTIVE' },
        ...(cursor
          ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, userId: { lt: cursor.id } }] }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { userId: 'desc' }],
      take: query.limit + 1,
      select: { createdAt: true, userId: true, user: { select: userListSelect } },
    });
    const page = toPage(
      rows,
      query.limit,
      (r) => encodeKeyset({ createdAt: r.createdAt, id: r.userId }),
      (r) => r.user,
    );
    return { items: await toUserListItems(page.items, viewerId), nextCursor: page.nextCursor };
  },
});

route({
  method: 'put',
  path: '/:id/reaction',
  summary: 'React to a post (one reaction per person)',
  verified: true,
  rateLimit: 'writeContent',
  params: idParams,
  body: reactionSchema,
  handler: ({ userId, params, body }) => setReaction(userId, params.id, body.type),
});

route({
  method: 'delete',
  path: '/:id/reaction',
  summary: 'Remove your reaction',
  params: idParams,
  handler: ({ userId, params }) => removeReaction(userId, params.id),
});

route({
  method: 'post',
  path: '/:id/repost',
  summary: 'Repost a public post',
  verified: true,
  rateLimit: 'writeContent',
  params: idParams,
  handler: ({ userId, params }) => repost(userId, params.id),
});

route({
  method: 'delete',
  path: '/:id/repost',
  summary: 'Undo your repost',
  params: idParams,
  handler: ({ userId, params }) => undoRepost(userId, params.id),
});

route({
  method: 'get',
  path: '/:id/quotes',
  summary: 'Posts that quote this post',
  params: idParams,
  query: cursorQuery,
  handler: async ({ params, query, viewerId }) => {
    await requireVisiblePost(params.id, viewerId);
    const rows = await deps.prisma.post.findMany({
      where: { quotedPostId: params.id, ...visiblePostWhere(viewerId), AND: [keysetWhere(decodeKeyset(query.cursor))] },
      orderBy: keysetOrder,
      take: query.limit + 1,
      select: { id: true, createdAt: true },
    });
    const page = toPage(rows, query.limit, encodeKeyset, (r) => r.id);
    return { items: await hydrateOrdered(page.items, viewerId), nextCursor: page.nextCursor };
  },
});

route({
  method: 'post',
  path: '/:id/hide',
  summary: 'Hide a post from your feeds (negative feedback)',
  params: idParams,
  body: hidePostSchema,
  handler: async ({ userId, params, body }) => {
    await hidePost(userId, params.id, body.reason);
    return { hidden: true };
  },
});

route({
  method: 'delete',
  path: '/:id/hide',
  summary: 'Undo hiding a post',
  params: idParams,
  handler: async ({ userId, params }) => {
    await unhidePost(userId, params.id);
    return { hidden: false };
  },
});

route({
  method: 'post',
  path: '/:id/share',
  summary: 'Record a share and get the canonical link',
  rateLimit: 'writeContent',
  params: idParams,
  handler: ({ viewerId, params }) => sharePost(viewerId, params.id),
});

route({
  method: 'post',
  path: '/:id/poll/vote',
  summary: 'Vote in a poll (one vote, cannot be changed)',
  verified: true,
  rateLimit: 'writeContent',
  params: idParams,
  body: pollVoteSchema,
  handler: ({ userId, params, body }) => votePoll(userId, params.id, body.optionId),
});

export const postsRouter = router;
