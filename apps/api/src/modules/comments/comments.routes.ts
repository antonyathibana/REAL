import { createCommentSchema, cursorQuery, updateCommentSchema } from '@app/types';
import { createModuleRouter, idParams } from '../../core/http';
import {
  createComment,
  deleteComment,
  likeComment,
  listComments,
  listReplies,
  unlikeComment,
  updateComment,
} from './comments.service';

const { router, route } = createModuleRouter('comments');

route({
  method: 'get',
  path: '/posts/:id/comments',
  summary: 'Top-level comments on a post, newest first',
  params: idParams,
  query: cursorQuery,
  handler: ({ params, query, viewerId }) => listComments(params.id, viewerId, query),
});

route({
  method: 'post',
  path: '/posts/:id/comments',
  summary: 'Comment on a post, or reply to a comment',
  verified: true,
  rateLimit: 'writeContent',
  params: idParams,
  body: createCommentSchema,
  status: 201,
  handler: ({ userId, params, body }) => createComment(userId, params.id, body),
});

route({
  method: 'get',
  path: '/comments/:id/replies',
  summary: 'Replies to a comment, oldest first',
  params: idParams,
  query: cursorQuery,
  handler: ({ params, query, viewerId }) => listReplies(params.id, viewerId, query),
});

route({
  method: 'patch',
  path: '/comments/:id',
  summary: 'Edit your comment',
  verified: true,
  rateLimit: 'writeContent',
  params: idParams,
  body: updateCommentSchema,
  handler: ({ userId, params, body }) => updateComment(userId, params.id, body.content),
});

route({
  method: 'delete',
  path: '/comments/:id',
  summary: 'Delete a comment (its author, or the author of the post)',
  params: idParams,
  handler: async ({ userId, params }) => {
    await deleteComment(userId, params.id);
    return { deleted: true };
  },
});

route({
  method: 'post',
  path: '/comments/:id/like',
  summary: 'Like a comment',
  verified: true,
  rateLimit: 'writeContent',
  params: idParams,
  handler: ({ userId, params }) => likeComment(userId, params.id),
});

route({
  method: 'delete',
  path: '/comments/:id/like',
  summary: 'Remove your like from a comment',
  params: idParams,
  handler: ({ userId, params }) => unlikeComment(userId, params.id),
});

export const commentsRouter = router;
