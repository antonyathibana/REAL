import {
  communityListQuery,
  communityParams,
  communityPostsQuery,
  communityRoleSchema,
  createCommunitySchema,
  createPostSchema,
  cursorQuery,
  idSchema,
  updateCommunitySchema,
} from '@app/types';
import { createModuleRouter } from '../../core/http';
import {
  createCommunity,
  createCommunityPost,
  getCommunity,
  joinCommunity,
  leaveCommunity,
  listCommunities,
  listCommunityPosts,
  listMembers,
  listPinnedPosts,
  removeCommunityPost,
  setMemberRole,
  setPinned,
  updateCommunity,
} from './communities.service';

/**
 * Communities: discussion spaces inside the caller's own college.
 *
 * Every route needs a session and a campus membership. A community is looked
 * up inside the caller's college only, so another college's community is a
 * 404 whatever slug is sent.
 */
const { router, route } = createModuleRouter('communities', '/communities');

const postParams = communityParams.extend({ postId: idSchema });
const memberParams = communityParams.extend({ userId: idSchema });

route({
  method: 'get',
  path: '',
  summary: 'Communities at your college (all, or the ones you joined)',
  description: 'Largest first. `q` filters by name.',
  query: communityListQuery,
  handler: ({ userId, query }) => listCommunities(userId, query),
});

route({
  method: 'post',
  path: '',
  summary: 'Start a community',
  description: 'You become its owner and first member. The college, slug and counters are set by the server.',
  verified: true,
  rateLimit: 'createCommunity',
  body: createCommunitySchema,
  status: 201,
  handler: ({ userId, body, meta }) => createCommunity(userId, body, meta),
});

route({
  method: 'get',
  path: '/:slug',
  summary: 'One community, with your role in it',
  params: communityParams,
  handler: ({ userId, params }) => getCommunity(userId, params.slug),
});

route({
  method: 'patch',
  path: '/:slug',
  summary: 'Change a community’s name, description or category',
  description: 'Owner or college admin only. The slug never changes, so shared links keep working.',
  verified: true,
  rateLimit: 'writeContent',
  params: communityParams,
  body: updateCommunitySchema,
  handler: ({ userId, params, body, meta }) => updateCommunity(userId, params.slug, body, meta),
});

route({
  method: 'post',
  path: '/:slug/join',
  summary: 'Join a community',
  rateLimit: 'follow',
  params: communityParams,
  handler: ({ userId, params }) => joinCommunity(userId, params.slug),
});

route({
  method: 'delete',
  path: '/:slug/join',
  summary: 'Leave a community',
  description: 'When the owner leaves, ownership passes to the longest-serving moderator, or else the longest-standing member.',
  rateLimit: 'follow',
  params: communityParams,
  handler: ({ userId, params, meta }) => leaveCommunity(userId, params.slug, meta),
});

route({
  method: 'get',
  path: '/:slug/pinned',
  summary: 'Pinned posts, newest pin first',
  params: communityParams,
  handler: ({ userId, params }) => listPinnedPosts(userId, params.slug),
});

route({
  method: 'get',
  path: '/:slug/posts',
  summary: 'Discussions in a community (pinned posts excluded)',
  description: '`new`: latest first. `top`: most discussed in the last 30 days.',
  params: communityParams,
  query: communityPostsQuery,
  handler: ({ userId, params, query }) => listCommunityPosts(userId, params.slug, query),
});

route({
  method: 'post',
  path: '/:slug/posts',
  summary: 'Post in a community (members only)',
  description: 'A discussion, question, poll, link or photo. Always visible to the whole community; reels are not allowed.',
  verified: true,
  rateLimit: 'createPost',
  params: communityParams,
  body: createPostSchema,
  status: 201,
  handler: ({ userId, params, body }) => createCommunityPost(userId, params.slug, body),
});

route({
  method: 'post',
  path: '/:slug/posts/:postId/pin',
  summary: 'Pin a post to the top of the community (moderators)',
  rateLimit: 'writeContent',
  params: postParams,
  handler: ({ userId, params, meta }) => setPinned(userId, params.slug, params.postId, true, meta),
});

route({
  method: 'delete',
  path: '/:slug/posts/:postId/pin',
  summary: 'Unpin a post (moderators)',
  rateLimit: 'writeContent',
  params: postParams,
  handler: ({ userId, params, meta }) => setPinned(userId, params.slug, params.postId, false, meta),
});

route({
  method: 'delete',
  path: '/:slug/posts/:postId',
  summary: 'Remove a post from the community (moderators)',
  description: 'Hides the post everywhere, records the action in the audit log and tells the author.',
  rateLimit: 'writeContent',
  params: postParams,
  handler: async ({ userId, params, meta }) => {
    await removeCommunityPost(userId, params.slug, params.postId, meta);
    return { removed: true };
  },
});

route({
  method: 'get',
  path: '/:slug/members',
  summary: 'Members, owner and moderators first',
  params: communityParams,
  query: cursorQuery,
  handler: ({ userId, params, query }) => listMembers(userId, params.slug, query),
});

route({
  method: 'put',
  path: '/:slug/members/:userId/role',
  summary: 'Appoint or stand down a moderator (owner or college admin)',
  rateLimit: 'writeContent',
  params: memberParams,
  body: communityRoleSchema,
  handler: ({ userId, params, body, meta }) => setMemberRole(userId, params.slug, params.userId, body.role, meta),
});

export { router as communitiesRouter };
