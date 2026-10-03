import { z } from 'zod';
import {
  changeAccountTypeSchema,
  changeUsernameSchema,
  cursorQuery,
  deactivateAccountSchema,
  deleteAccountSchema,
  profilePostsQuery,
  pushSubscriptionSchema,
  updatePrivacySchema,
  updateProfileSchema,
  updateSettingsSchema,
} from '@app/types';
import { clearSessionCookies } from '../../core/cookies';
import { createModuleRouter, idParams, usernameParams } from '../../core/http';
import {
  block,
  follow,
  listBlocked,
  listConnections,
  listFollowRequests,
  listMutuals,
  listMuted,
  listRestricted,
  mute,
  removeFollower,
  respondToFollowRequest,
  restrict,
  suggestUsers,
  unblock,
  unfollow,
  unmute,
  unrestrict,
} from '../graph/graph.service';
import {
  cancelAccountDeletion,
  changeAccountType,
  changeUsername,
  deactivateAccount,
  getInsights,
  getPrivacy,
  getProfile,
  getSettings,
  listDataExports,
  listProfilePosts,
  removePushSubscription,
  requestAccountDeletion,
  requestDataExport,
  savePushSubscription,
  updatePrivacy,
  updateProfile,
  updateSettings,
} from './users.service';

// ---- /users/me/* — the signed-in account ------------------------------------
// Declared before /users/:username so "me" is never parsed as a username.

const me = createModuleRouter('users', '/users/me');

me.route({
  method: 'patch',
  path: '/profile',
  summary: 'Update your public profile',
  rateLimit: 'writeContent',
  body: updateProfileSchema,
  handler: ({ userId, body }) => updateProfile(userId, body),
});

me.route({
  method: 'patch',
  path: '/username',
  summary: 'Change your username (once every 14 days)',
  body: changeUsernameSchema,
  handler: ({ userId, body, meta }) => changeUsername(userId, body.username, meta),
});

me.route({
  method: 'patch',
  path: '/account-type',
  summary: 'Switch between personal, creator, business and organisation accounts',
  body: changeAccountTypeSchema,
  handler: ({ userId, body, meta }) => changeAccountType(userId, body.accountType, meta),
});

me.route({ method: 'get', path: '/settings', summary: 'Your app settings', handler: ({ userId }) => getSettings(userId) });

me.route({
  method: 'patch',
  path: '/settings',
  summary: 'Update app settings and notification preferences',
  body: updateSettingsSchema,
  handler: ({ userId, body }) => updateSettings(userId, body),
});

me.route({ method: 'get', path: '/privacy', summary: 'Your privacy settings', handler: ({ userId }) => getPrivacy(userId) });

me.route({
  method: 'patch',
  path: '/privacy',
  summary: 'Update privacy settings',
  body: updatePrivacySchema,
  handler: ({ userId, body, meta }) => updatePrivacy(userId, body, meta),
});

me.route({
  method: 'get',
  path: '/insights',
  summary: 'Your reach and engagement over the last 28 days',
  handler: ({ userId }) => getInsights(userId),
});

me.route({ method: 'get', path: '/blocks', summary: 'Accounts you have blocked', query: cursorQuery, handler: ({ userId, query }) => listBlocked(userId, query) });
me.route({ method: 'get', path: '/mutes', summary: 'Accounts you have muted', query: cursorQuery, handler: ({ userId, query }) => listMuted(userId, query) });
me.route({ method: 'get', path: '/restricted', summary: 'Accounts you have restricted', query: cursorQuery, handler: ({ userId, query }) => listRestricted(userId, query) });

me.route({
  method: 'post',
  path: '/export',
  summary: 'Request an export of your data',
  description: 'The archive is built asynchronously and made available as a short-lived signed download.',
  status: 202,
  handler: ({ userId, meta }) => requestDataExport(userId, meta),
});

me.route({ method: 'get', path: '/exports', summary: 'Your data export requests', handler: ({ userId }) => listDataExports(userId) });

me.route({
  method: 'post',
  path: '/deactivate',
  summary: 'Deactivate your account (reversible: sign in again to reactivate)',
  description: 'Hides the profile and its content from everyone and signs out every device. Nothing is deleted.',
  body: deactivateAccountSchema,
  handler: async ({ userId, body, meta, res }) => {
    await deactivateAccount(userId, body.password, meta);
    clearSessionCookies(res);
    return { deactivated: true };
  },
});

me.route({
  method: 'post',
  path: '/delete',
  summary: 'Schedule your account for deletion',
  description: 'The account is hidden immediately and permanently erased after the grace period unless cancelled.',
  body: deleteAccountSchema,
  handler: ({ userId, body, meta }) => requestAccountDeletion(userId, body.password, meta),
});

me.route({
  method: 'post',
  path: '/delete/cancel',
  summary: 'Cancel a scheduled account deletion',
  handler: async ({ userId, meta }) => {
    await cancelAccountDeletion(userId, meta);
    return { cancelled: true };
  },
});

me.route({
  method: 'put',
  path: '/push-subscription',
  summary: 'Register this device for web push notifications',
  body: pushSubscriptionSchema,
  handler: async ({ userId, auth, body }) => {
    await savePushSubscription(userId, auth!.sessionId, body);
    return { subscribed: true };
  },
});

me.route({
  method: 'delete',
  path: '/push-subscription',
  summary: 'Stop web push notifications on this device',
  handler: async ({ userId, auth }) => {
    await removePushSubscription(userId, auth!.sessionId);
    return { subscribed: false };
  },
});

// ---- follow requests & suggestions -------------------------------------------

const graph = createModuleRouter('follows');

graph.route({
  method: 'get',
  path: '/follow-requests',
  summary: 'Pending requests to follow your private account',
  query: cursorQuery,
  handler: ({ userId, query }) => listFollowRequests(userId, query),
});

graph.route({
  method: 'post',
  path: '/follow-requests/:id/accept',
  summary: 'Approve a follow request',
  params: idParams,
  handler: async ({ userId, params }) => {
    await respondToFollowRequest(userId, params.id, true);
    return { accepted: true };
  },
});

graph.route({
  method: 'post',
  path: '/follow-requests/:id/reject',
  summary: 'Decline a follow request',
  params: idParams,
  handler: async ({ userId, params }) => {
    await respondToFollowRequest(userId, params.id, false);
    return { accepted: false };
  },
});

graph.route({
  method: 'get',
  path: '/suggestions/users',
  summary: 'Accounts you may want to follow',
  query: z.object({ limit: z.coerce.number().int().min(1).max(30).default(10) }),
  handler: ({ viewerId, query }) => suggestUsers(viewerId, query.limit),
});

const actions: { verb: string; summary: string; undo: string; run: (a: string, b: string) => Promise<unknown>; revert: (a: string, b: string) => Promise<unknown> }[] = [
  { verb: 'block', summary: 'Block an account', undo: 'Unblock an account', run: block, revert: unblock },
  { verb: 'mute', summary: 'Mute an account (hide its posts without unfollowing)', undo: 'Unmute an account', run: mute, revert: unmute },
  { verb: 'restrict', summary: 'Restrict an account (its comments become visible only to itself)', undo: 'Remove a restriction', run: restrict, revert: unrestrict },
];

graph.route({
  method: 'post',
  path: '/users/:id/follow',
  summary: 'Follow an account (sends a request if it is private)',
  verified: true,
  rateLimit: 'follow',
  params: idParams,
  handler: ({ userId, params }) => follow(userId, params.id),
});

graph.route({
  method: 'delete',
  path: '/users/:id/follow',
  summary: 'Unfollow, or withdraw a pending follow request',
  params: idParams,
  handler: ({ userId, params }) => unfollow(userId, params.id),
});

graph.route({
  method: 'delete',
  path: '/users/:id/follower',
  summary: 'Remove an account from your followers',
  params: idParams,
  handler: async ({ userId, params }) => {
    await removeFollower(userId, params.id);
    return { removed: true };
  },
});

for (const action of actions) {
  graph.route({
    method: 'post',
    path: `/users/:id/${action.verb}`,
    summary: action.summary,
    params: idParams,
    handler: async ({ userId, params }) => {
      await action.run(userId, params.id);
      return { [action.verb]: true };
    },
  });
  graph.route({
    method: 'delete',
    path: `/users/:id/${action.verb}`,
    summary: action.undo,
    params: idParams,
    handler: async ({ userId, params }) => {
      await action.revert(userId, params.id);
      return { [action.verb]: false };
    },
  });
}

// ---- /users/:username — public profiles --------------------------------------

const profiles = createModuleRouter('profiles', '/users');

profiles.route({
  method: 'get',
  path: '/:username',
  summary: 'Public profile of an account',
  params: usernameParams,
  handler: ({ params, viewerId }) => getProfile(params.username, viewerId),
});

profiles.route({
  method: 'get',
  path: '/:username/posts',
  summary: "An account's posts, media, reposts, or (owner only) likes",
  params: usernameParams,
  query: profilePostsQuery,
  handler: ({ params, query, viewerId }) => listProfilePosts(params.username, viewerId, query),
});

profiles.route({
  method: 'get',
  path: '/:username/followers',
  summary: "An account's followers",
  params: usernameParams,
  query: cursorQuery,
  handler: ({ params, query, viewerId }) => listConnections(params.username, 'followers', viewerId, query),
});

profiles.route({
  method: 'get',
  path: '/:username/following',
  summary: 'Accounts an account follows',
  params: usernameParams,
  query: cursorQuery,
  handler: ({ params, query, viewerId }) => listConnections(params.username, 'following', viewerId, query),
});

profiles.route({
  method: 'get',
  path: '/:username/mutuals',
  summary: 'People you follow who also follow this account',
  params: usernameParams,
  query: z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) }),
  handler: ({ params, query, userId }) => listMutuals(params.username, userId, query.limit),
});

export const usersMeRouter = me.router;
export const graphRouter = graph.router;
export const profilesRouter = profiles.router;
