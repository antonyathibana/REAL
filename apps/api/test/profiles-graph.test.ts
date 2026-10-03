import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FollowRequestView, FollowResult, Page, PostView, PrivacyView, ProfileView, SettingsView, UserListItem } from '@app/types';
import { anonymous, deps, eventually, follow, signedIn, startApp, stopApp, type TestContext, stranger } from './support/harness';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await startApp();
});
afterAll(stopApp);

describe('profile', () => {
  it('lets a member edit their profile and exposes only public fields to others', async () => {
    const me = await signedIn(ctx, { username: 'profile_owner' });
    const updated = await me.patch<ProfileView>('/users/me/profile', {
      displayName: '  Meera   Rao ',
      bio: 'Maker of things.\n\n\n\nLover of चाय.',
      website: 'example.org/meera',
      location: 'Kochi, India',
    });
    expect(updated.status).toBe(200);
    expect(updated.data).toMatchObject({ displayName: 'Meera Rao', website: 'https://example.org/meera', location: 'Kochi, India', isSelf: true });
    expect(updated.data.bio).toContain('चाय');

    const publicView = (await (await stranger(ctx)).get<ProfileView>('/users/profile_owner')).data;
    expect(publicView).toMatchObject({
      username: 'profile_owner',
      displayName: 'Meera Rao',
      isSelf: false,
      relationship: { following: false, followedBy: false, blocking: false, blockedBy: false },
    });
    // A profile is for signed-in students: a visitor gets nothing.
    expect((await anonymous(ctx).get('/users/profile_owner')).status).toBe(401);
    // Contact details and account internals are never part of anyone else's view of a profile.
    const serialized = JSON.stringify(publicView);
    expect(serialized).not.toContain(me.user.email);
    expect(publicView).not.toHaveProperty('email');
    expect(publicView).not.toHaveProperty('phone');
    expect(publicView).not.toHaveProperty('status');
  });

  it('rejects script URLs and over-long fields', async () => {
    const me = await signedIn(ctx);
    expect((await me.patch('/users/me/profile', { website: 'javascript:alert(1)' })).status).toBe(400);
    expect((await me.patch('/users/me/profile', { bio: 'x'.repeat(301) })).status).toBe(400);
    expect((await me.patch('/users/me/profile', { displayName: '' })).status).toBe(400);
  });

  it('changes a username once, keeps it unique and rejects reserved names', async () => {
    const me = await signedIn(ctx);
    const other = await signedIn(ctx);
    expect((await me.patch('/users/me/username', { username: other.user.username })).status).toBe(409);
    expect((await me.patch('/users/me/username', { username: 'settings' })).status).toBe(400);
    expect((await me.patch('/users/me/username', { username: 'Fresh_Handle' })).data).toEqual({ username: 'fresh_handle' });
    expect((await (await stranger(ctx)).get('/users/fresh_handle')).status).toBe(200);
    expect((await (await stranger(ctx)).get(`/users/${me.user.username}`)).status).toBe(404);
    // Rate limited to protect people from impersonation by handle-swapping.
    expect((await me.patch('/users/me/username', { username: 'second_change' })).status).toBe(409);
  });

  it('returns 404 for unknown and malformed usernames', async () => {
    expect((await (await stranger(ctx)).get('/users/nobody_at_all')).status).toBe(404);
    expect((await (await stranger(ctx)).get('/users/%27%20OR%201=1')).status).toBe(400);
  });

  it('persists app settings and notification preferences', async () => {
    const me = await signedIn(ctx);
    const res = await me.patch<SettingsView>('/users/me/settings', {
      theme: 'dark',
      autoplayVideos: false,
      notificationPrefs: { LIKE: { inApp: false, push: false, email: false } },
    });
    expect(res.data).toMatchObject({ theme: 'dark', autoplayVideos: false });
    expect((await me.get<SettingsView>('/users/me/settings')).data.notificationPrefs.LIKE).toEqual({ inApp: false, push: false, email: false });
    expect((await me.patch('/users/me/settings', { theme: 'neon' })).status).toBe(400);
  });

  it('switches account type', async () => {
    const me = await signedIn(ctx);
    expect((await me.patch('/users/me/account-type', { accountType: 'CREATOR' })).data).toEqual({ accountType: 'CREATOR' });
    expect((await me.get<ProfileView>(`/users/${me.user.username}`)).data.accountType).toBe('CREATOR');
    expect((await me.patch('/users/me/account-type', { accountType: 'GOVERNMENT' })).status).toBe(400);
  });
});

describe('following', () => {
  it('follows and unfollows with accurate counts and a notification', async () => {
    const a = await signedIn(ctx);
    const b = await signedIn(ctx);
    expect((await a.post<FollowResult>(`/users/${b.user.id}/follow`)).data.state).toBe('FOLLOWING');
    // Idempotent: a second follow does not double count.
    await a.post(`/users/${b.user.id}/follow`);

    const profile = (await a.get<ProfileView>(`/users/${b.user.username}`)).data;
    expect(profile.followersCount).toBe(1);
    expect(profile.relationship).toMatchObject({ following: true, followedBy: false });
    expect((await b.get<ProfileView>(`/users/${a.user.username}`)).data.relationship).toMatchObject({ followedBy: true });
    expect((await a.get<ProfileView>(`/users/${a.user.username}`)).data.followingCount).toBe(1);

    const followers = (await (await stranger(ctx)).get<Page<UserListItem>>(`/users/${b.user.username}/followers`)).data;
    expect(followers.items.map((u) => u.id)).toEqual([a.user.id]);
    const following = (await (await stranger(ctx)).get<Page<UserListItem>>(`/users/${a.user.username}/following`)).data;
    expect(following.items.map((u) => u.id)).toEqual([b.user.id]);

    const notification = await eventually(async () => {
      const list = (await b.get('/notifications')).data as Page<{ type: string; actor: { id: string } | null }>;
      return list.items.find((n) => n.type === 'FOLLOW' && n.actor?.id === a.user.id);
    }, 'follow notification');
    expect(notification).toBeTruthy();

    expect((await a.delete<FollowResult>(`/users/${b.user.id}/follow`)).data.state).toBe('NONE');
    expect((await a.get<ProfileView>(`/users/${b.user.username}`)).data.followersCount).toBe(0);
    await a.delete(`/users/${b.user.id}/follow`);
    expect((await a.get<ProfileView>(`/users/${b.user.username}`)).data.followersCount).toBe(0);
  });

  it('cannot follow yourself or a missing account, and needs a verified contact', async () => {
    const a = await signedIn(ctx);
    expect((await a.post(`/users/${a.user.id}/follow`)).status).toBe(400);
    expect((await a.post('/users/00000000-0000-7000-8000-000000000000/follow')).status).toBe(404);
    expect((await a.post('/users/not-a-uuid/follow')).status).toBe(400);
    const unverified = await signedIn(ctx, { verified: false });
    const res = await unverified.post(`/users/${a.user.id}/follow`);
    expect(res.status).toBe(403);
    expect(res.error.code).toBe('CONTACT_NOT_VERIFIED');
    expect((await anonymous(ctx).post(`/users/${a.user.id}/follow`)).status).toBe(401);
  });

  it('removes a follower', async () => {
    const a = await signedIn(ctx);
    const fan = await signedIn(ctx);
    await follow(fan, a.user);
    expect((await a.delete(`/users/${fan.user.id}/follower`)).data).toEqual({ removed: true });
    expect((await a.get<ProfileView>(`/users/${a.user.username}`)).data.followersCount).toBe(0);
    expect((await fan.get<ProfileView>(`/users/${a.user.username}`)).data.relationship?.following).toBe(false);
  });

  it('paginates connection lists with a cursor and no duplicates', async () => {
    const star = await signedIn(ctx);
    for (let i = 0; i < 5; i += 1) await follow(await signedIn(ctx), star.user);
    const first = (await (await stranger(ctx)).get<Page<UserListItem>>(`/users/${star.user.username}/followers?limit=2`)).data;
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).toBeTruthy();
    const seen = new Set(first.items.map((u) => u.id));
    let cursor = first.nextCursor;
    while (cursor) {
      const page = (await (await stranger(ctx)).get<Page<UserListItem>>(`/users/${star.user.username}/followers?limit=2&cursor=${encodeURIComponent(cursor)}`)).data;
      for (const u of page.items) {
        expect(seen.has(u.id)).toBe(false);
        seen.add(u.id);
      }
      cursor = page.nextCursor;
    }
    expect(seen.size).toBe(5);
    expect((await (await stranger(ctx)).get(`/users/${star.user.username}/followers?limit=500`)).status).toBe(400);
  });
});

describe('private accounts', () => {
  it('hides content until a follow request is approved', async () => {
    const owner = await signedIn(ctx, { isPrivate: true });
    const fan = await signedIn(ctx);
    const post = (await owner.post<PostView>('/posts', { content: 'followers only by default of a private account' })).data;

    // Stranger sees the profile shell but none of the content.
    const shell = (await fan.get<ProfileView>(`/users/${owner.user.username}`)).data;
    expect(shell).toMatchObject({ isPrivate: true, canViewContent: false });
    expect((await fan.get<Page<PostView>>(`/users/${owner.user.username}/posts`)).data.items).toEqual([]);
    expect((await fan.get(`/posts/${post.id}`)).status).toBe(404);
    expect((await (await stranger(ctx)).get(`/posts/${post.id}`)).status).toBe(404);
    expect((await fan.get(`/users/${owner.user.username}/followers`)).status).toBe(403);
    expect((await (await stranger(ctx)).get(`/users/${owner.user.username}/following`)).status).toBe(403);

    expect((await fan.post<FollowResult>(`/users/${owner.user.id}/follow`)).data.state).toBe('REQUESTED');
    expect((await fan.get<ProfileView>(`/users/${owner.user.username}`)).data.relationship).toMatchObject({ requested: true, following: false });
    expect((await fan.get(`/posts/${post.id}`)).status).toBe(404);

    const requests = (await owner.get<Page<FollowRequestView>>('/follow-requests')).data.items;
    expect(requests.map((r) => r.requester.id)).toEqual([fan.user.id]);

    // Only the target of a request can answer it.
    const outsider = await signedIn(ctx);
    expect((await outsider.post(`/follow-requests/${requests[0]!.id}/accept`)).status).toBe(404);
    expect((await owner.post(`/follow-requests/${requests[0]!.id}/accept`)).data).toEqual({ accepted: true });

    expect((await fan.get<ProfileView>(`/users/${owner.user.username}`)).data).toMatchObject({ canViewContent: true, followersCount: 1 });
    expect((await fan.get(`/posts/${post.id}`)).status).toBe(200);
    expect((await fan.get<Page<PostView>>(`/users/${owner.user.username}/posts`)).data.items.map((p) => p.id)).toEqual([post.id]);
  });

  it('rejecting or withdrawing a request leaves no follow', async () => {
    const owner = await signedIn(ctx, { isPrivate: true });
    const fan = await signedIn(ctx);
    await fan.post(`/users/${owner.user.id}/follow`);
    const [request] = (await owner.get<Page<FollowRequestView>>('/follow-requests')).data.items;
    expect((await owner.post(`/follow-requests/${request!.id}/reject`)).data).toEqual({ accepted: false });
    expect((await fan.get<ProfileView>(`/users/${owner.user.username}`)).data.relationship).toMatchObject({ requested: false, following: false });

    await fan.post(`/users/${owner.user.id}/follow`);
    expect((await fan.delete<FollowResult>(`/users/${owner.user.id}/follow`)).data.state).toBe('NONE');
    expect((await owner.get<Page<FollowRequestView>>('/follow-requests')).data.items).toEqual([]);
  });

  it('going public approves the pending requests', async () => {
    const owner = await signedIn(ctx, { isPrivate: true });
    const fan = await signedIn(ctx);
    await fan.post(`/users/${owner.user.id}/follow`);
    expect((await owner.patch<PrivacyView>('/users/me/privacy', { isPrivate: false })).data.isPrivate).toBe(false);
    expect((await fan.get<ProfileView>(`/users/${owner.user.username}`)).data.relationship?.following).toBe(true);
  });

  it('honours the hidden follower list setting', async () => {
    const owner = await signedIn(ctx);
    const fan = await signedIn(ctx);
    await follow(fan, owner.user);
    await owner.patch('/users/me/privacy', { hideFollowerList: true });
    expect((await fan.get(`/users/${owner.user.username}/followers`)).status).toBe(403);
    expect((await fan.get(`/users/${owner.user.username}/following`)).status).toBe(403);
    expect((await owner.get<Page<UserListItem>>(`/users/${owner.user.username}/followers`)).data.items).toHaveLength(1);
  });
});

describe('block, mute and restrict', () => {
  it('block severs the relationship both ways and hides each side from the other', async () => {
    const a = await signedIn(ctx);
    const b = await signedIn(ctx);
    await follow(a, b.user);
    await follow(b, a.user);
    const post = (await a.post<PostView>('/posts', { content: 'a public post from the blocker' })).data;

    expect((await a.post(`/users/${b.user.id}/block`)).data).toEqual({ block: true });

    // Follows are removed in both directions and counters are corrected.
    const [aProfile, bProfile] = await Promise.all([
      deps.prisma.userProfile.findUniqueOrThrow({ where: { userId: a.user.id } }),
      deps.prisma.userProfile.findUniqueOrThrow({ where: { userId: b.user.id } }),
    ]);
    expect([aProfile.followersCount, aProfile.followingCount, bProfile.followersCount, bProfile.followingCount]).toEqual([0, 0, 0, 0]);

    // The blocked account cannot see the blocker at all (indistinguishable from "does not exist").
    expect((await b.get(`/users/${a.user.username}`)).status).toBe(404);
    expect((await b.get(`/posts/${post.id}`)).status).toBe(404);
    expect((await b.post(`/users/${a.user.id}/follow`)).status).toBe(404);
    expect((await b.post(`/posts/${post.id}/like`)).status).toBe(404);
    expect((await b.post(`/posts/${post.id}/comments`, { content: 'hi' })).status).toBe(404);
    expect((await b.post('/conversations', { type: 'DIRECT', userIds: [a.user.id] })).status).toBeGreaterThanOrEqual(400);

    // The blocker can still open the profile (to unblock) but sees no content from them.
    const seen = (await a.get<ProfileView>(`/users/${b.user.username}`)).data;
    expect(seen.relationship).toMatchObject({ blocking: true, following: false });
    expect(seen.canViewContent).toBe(false);
    expect((await a.get<Page<UserListItem>>('/users/me/blocks')).data.items.map((u) => u.id)).toEqual([b.user.id]);

    // Neither appears in the other's search.
    const search = (await b.get(`/search?q=${a.user.username}&type=users`)).data as { users: Page<UserListItem> };
    expect(search.users.items.map((u) => u.id)).not.toContain(a.user.id);

    expect((await a.delete(`/users/${b.user.id}/block`)).data).toEqual({ block: false });
    expect((await b.get(`/users/${a.user.username}`)).status).toBe(200);
  });

  it('mute hides posts from feeds without telling the muted account', async () => {
    const a = await signedIn(ctx);
    const b = await signedIn(ctx);
    await follow(a, b.user);
    const post = (await b.post<PostView>('/posts', { content: 'a post that will be muted' })).data;
    expect((await a.get<Page<PostView>>('/feed/following')).data.items.map((p) => p.id)).toContain(post.id);

    await a.post(`/users/${b.user.id}/mute`);
    expect((await a.get<Page<PostView>>('/feed/following')).data.items.map((p) => p.id)).not.toContain(post.id);
    // Still following, and the muted account sees nothing different.
    expect((await a.get<ProfileView>(`/users/${b.user.username}`)).data.relationship).toMatchObject({ following: true, muting: true });
    expect((await b.get<ProfileView>(`/users/${a.user.username}`)).data.relationship).toMatchObject({ followedBy: true, muting: false });
    expect((await a.get<Page<UserListItem>>('/users/me/mutes')).data.items).toHaveLength(1);

    await a.delete(`/users/${b.user.id}/mute`);
    expect((await a.get<Page<PostView>>('/feed/following')).data.items.map((p) => p.id)).toContain(post.id);
  });

  it('restrict makes the restricted account’s comments visible only to itself', async () => {
    const owner = await signedIn(ctx);
    const troll = await signedIn(ctx);
    const bystander = await signedIn(ctx);
    const post = (await owner.post<PostView>('/posts', { content: 'a post that attracts a restricted commenter' })).data;
    await owner.post(`/users/${troll.user.id}/restrict`);

    const comment = await troll.post(`/posts/${post.id}/comments`, { content: 'restricted words' });
    expect(comment.status).toBe(201);
    const idsSeenBy = async (client: typeof owner) => ((await client.get(`/posts/${post.id}/comments`)).data as Page<{ id: string }>).items.map((c) => c.id);
    expect(await idsSeenBy(troll)).toContain(comment.data.id);
    expect(await idsSeenBy(bystander)).not.toContain(comment.data.id);
    expect((await owner.get<Page<UserListItem>>('/users/me/restricted')).data.items).toHaveLength(1);

    await owner.delete(`/users/${troll.user.id}/restrict`);
    expect((await owner.get<Page<UserListItem>>('/users/me/restricted')).data.items).toHaveLength(0);
  });

  it('the block / mute / restrict lists belong to their owner only', async () => {
    expect((await anonymous(ctx).get('/users/me/blocks')).status).toBe(401);
    expect((await anonymous(ctx).get('/users/me/mutes')).status).toBe(401);
  });
});

describe('suggestions', () => {
  it('suggests real accounts, never ones already followed, blocked or hidden from discovery', async () => {
    const me = await signedIn(ctx);
    const followed = await signedIn(ctx);
    const blocked = await signedIn(ctx);
    const hidden = await signedIn(ctx);
    await follow(me, followed.user);
    await me.post(`/users/${blocked.user.id}/block`);
    await hidden.patch('/users/me/privacy', { searchVisible: false });

    const items = (await me.get<UserListItem[]>('/suggestions/users?limit=30')).data;
    const ids = items.map((u) => u.id);
    expect(ids).not.toContain(me.user.id);
    expect(ids).not.toContain(followed.user.id);
    expect(ids).not.toContain(blocked.user.id);
    expect(ids).not.toContain(hidden.user.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
    // Every suggestion is a real, active account with no relationship yet.
    const rows = await deps.prisma.user.findMany({ where: { id: { in: ids } }, select: { status: true } });
    expect(rows).toHaveLength(ids.length);
    expect(rows.every((r) => r.status === 'ACTIVE')).toBe(true);
    expect(items.every((u) => u.relationship?.following === false)).toBe(true);
  });
});
