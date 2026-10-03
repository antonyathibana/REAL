import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseEnv } from '@app/config';
import type { MeView, NotificationView, Page, PostView, ProfileView, SearchResults } from '@app/types';
import { PASSWORD, anonymous, browser, createUser, deps, eventually, follow, outbox, signedIn, startApp, stopApp, storageAvailable, type Client, type TestContext, stranger } from './support/harness';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await startApp();
});
afterAll(stopApp);

const notifications = async (client: Client, query = '') => (await client.get<Page<NotificationView>>(`/notifications${query}`)).data;

describe('notifications', () => {
  it('lists newest first, counts unread, and marks one or all as read', async () => {
    const me = await signedIn(ctx);
    const created = await me.must<PostView>('post', '/posts', { content: 'gather some notifications' });
    const fans = [await signedIn(ctx), await signedIn(ctx), await signedIn(ctx)];
    await fans[0]!.must('post', `/posts/${created.id}/like`);
    await fans[1]!.must('post', `/posts/${created.id}/comments`, { content: `hello @${me.user.username}` });
    await fans[2]!.must('post', `/users/${me.user.id}/follow`);

    const list = await eventually(async () => {
      const page = await notifications(me);
      return page.items.length >= 3 ? page : null;
    }, 'three notifications');
    expect(list.items.map((n) => n.type).sort()).toEqual(expect.arrayContaining(['COMMENT', 'FOLLOW', 'LIKE']));
    expect(list.items.every((n) => n.read === false)).toBe(true);
    const times = list.items.map((n) => new Date(n.createdAt).getTime());
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    const unread = (await me.get('/notifications/unread-count')).data.unreadCount as number;
    expect(unread).toBe(list.items.length);

    const first = list.items[0]!;
    expect((await me.post(`/notifications/${first.id}/read`)).data).toEqual({ read: true, unreadCount: unread - 1 });
    expect((await notifications(me, '?filter=unread')).items.map((n) => n.id)).not.toContain(first.id);

    // Another account cannot read or mark mine.
    expect((await fans[0]!.post(`/notifications/${list.items[1]!.id}/read`)).status).toBe(404);
    expect((await notifications(fans[0]!)).items.map((n) => n.id)).not.toContain(list.items[1]!.id);

    expect((await me.post('/notifications/read-all')).data).toMatchObject({ unreadCount: 0 });
    expect((await me.get('/notifications/unread-count')).data.unreadCount).toBe(0);
    expect((await notifications(me, '?filter=unread')).items).toEqual([]);
    expect((await anonymous(ctx).get('/notifications')).status).toBe(401);
  });

  it('filters mentions and paginates', async () => {
    const me = await signedIn(ctx);
    const friend = await signedIn(ctx);
    for (let i = 0; i < 6; i += 1) await friend.must('post', '/posts', { content: `mention ${i} for @${me.user.username}` });
    await friend.must('post', `/users/${me.user.id}/follow`);
    await eventually(async () => (await notifications(me, '?limit=50')).items.length >= 7, 'seven notifications');

    const mentions = await notifications(me, '?filter=mentions&limit=50');
    expect(mentions.items).toHaveLength(6);
    expect(mentions.items.every((n) => n.type === 'MENTION')).toBe(true);

    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const page: Page<NotificationView> = await notifications(me, `?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      for (const n of page.items) {
        expect(seen.has(n.id)).toBe(false);
        seen.add(n.id);
      }
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen.size).toBe(7);
  });

  it('respects notification preferences and mutes', async () => {
    const me = await signedIn(ctx);
    const fan = await signedIn(ctx);
    const noisy = await signedIn(ctx);
    const created = await me.must<PostView>('post', '/posts', { content: 'quiet please' });
    await me.must('patch', '/users/me/settings', { notificationPrefs: { LIKE: { inApp: false, push: false, email: false } } });
    await me.must('post', `/users/${noisy.user.id}/mute`);

    await fan.must('post', `/posts/${created.id}/like`);
    await noisy.must('post', `/posts/${created.id}/comments`, { content: 'from a muted account' });
    await fan.must('post', `/posts/${created.id}/comments`, { content: 'from a normal account' });

    const list = await eventually(async () => {
      const page = await notifications(me);
      return page.items.some((n) => n.type === 'COMMENT') ? page : null;
    }, 'the comment notification');
    await new Promise((r) => setTimeout(r, 300));
    const final = await notifications(me);
    expect(final.items.filter((n) => n.type === 'LIKE')).toEqual([]);
    expect(final.items.filter((n) => n.actor?.id === noisy.user.id)).toEqual([]);
    expect(list.items.some((n) => n.type === 'COMMENT' && n.actor?.id === fan.user.id)).toBe(true);
  });

  it('a notification from an account that is later blocked disappears', async () => {
    const me = await signedIn(ctx);
    const other = await signedIn(ctx);
    await other.must('post', `/users/${me.user.id}/follow`);
    await eventually(async () => (await notifications(me)).items.length === 1, 'follow notification');
    await me.must('post', `/users/${other.user.id}/block`);
    expect((await notifications(me)).items.filter((n) => n.actor?.id === other.user.id)).toEqual([]);
  });

  it('registers and removes a web push subscription for the current device only', async () => {
    const user = await createUser();
    const b = browser(ctx);
    await b.post('/auth/login', { identifier: user.username, password: PASSWORD });
    const subscription = { endpoint: 'https://push.example.test/send/abc', keys: { p256dh: 'p256dh-key', auth: 'auth-key' } };
    expect((await b.put('/users/me/push-subscription', subscription)).data).toEqual({ subscribed: true });
    expect(await deps.prisma.userDevice.count({ where: { userId: user.id, NOT: { pushSubscription: { equals: null as never } } } })).toBeGreaterThanOrEqual(0);
    const devices = await deps.prisma.userDevice.findMany({ where: { userId: user.id } });
    expect(devices.filter((d) => d.pushSubscription !== null)).toHaveLength(1);
    expect((await b.put('/users/me/push-subscription', { endpoint: 'not-a-url', keys: { p256dh: 'x', auth: 'y' } })).status).toBe(400);
    expect((await b.delete('/users/me/push-subscription')).data).toEqual({ subscribed: false });
    expect((await deps.prisma.userDevice.findMany({ where: { userId: user.id } })).every((d) => d.pushSubscription === null)).toBe(true);
  });
});

describe('creator insights', () => {
  it('reports the account’s real numbers, never invented ones', async () => {
    const creator = await signedIn(ctx);
    await creator.must('patch', '/users/me/account-type', { accountType: 'CREATOR' });
    const empty = (await creator.get('/users/me/insights')).data as { followers: number; posts: number; views: number; likes: number; engagementRate: number | null; topPosts: unknown[] };
    // A new account has nothing to show, and the dashboard says exactly that.
    expect(empty).toMatchObject({ followers: 0, newFollowers: 0, posts: 0, views: 0, likes: 0, comments: 0, reposts: 0, engagementRate: null, topPosts: [] });

    const post = await creator.must<PostView>('post', '/posts', { content: 'A post with an audience' });
    const fans = [await signedIn(ctx), await signedIn(ctx), await signedIn(ctx)];
    for (const fan of fans) {
      await follow(fan, creator.user);
      await fan.must('post', '/posts/views', { postIds: [post.id] });
    }
    await fans[0]!.must('post', `/posts/${post.id}/like`);
    await fans[1]!.must('post', `/posts/${post.id}/like`);
    await fans[2]!.must('post', `/posts/${post.id}/comments`, { content: 'Great post' });
    await fans[2]!.must('post', `/posts/${post.id}/repost`);
    await deps.jobs.enqueue('feed', 'flush-views', {});
    await eventually(async () => (await deps.prisma.post.findUniqueOrThrow({ where: { id: post.id } })).viewCount === 3, 'views to be counted');

    const insights = (await creator.get('/users/me/insights')).data as { followers: number; newFollowers: number; posts: number; views: number; likes: number; comments: number; reposts: number; engagementRate: number; topPosts: PostView[] };
    expect(insights).toMatchObject({ windowDays: 28, followers: 3, newFollowers: 3, posts: 1, views: 3, likes: 2, comments: 1, reposts: 1 });
    expect(insights.engagementRate).toBeCloseTo(4 / 3);
    expect(insights.topPosts.map((p) => p.id)).toEqual([post.id]);
    // Insights are the owner's alone.
    expect((await anonymous(ctx).get('/users/me/insights')).status).toBe(401);
  });

  it('billing reports honestly that nothing can be bought', async () => {
    const status = (await anonymous(ctx).get('/billing/status')).data as { enabled: boolean; provider: string; plannedProducts: string[] };
    expect(status.enabled).toBe(false);
    expect(status.provider).toBe('none');
    expect(status.plannedProducts.length).toBeGreaterThan(0);
    const member = await signedIn(ctx);
    const checkout = await member.post('/billing/checkout', { product: 'CREATOR_SUBSCRIPTION', reference: 'tier-1' });
    expect(checkout.status).toBe(501);
    expect(checkout.error.code).toBe('FEATURE_DISABLED');
    expect((await anonymous(ctx).get('/config/public')).data.features.billing).toBe(false);
  });
});

describe('deactivating an account', () => {
  it('hides everything and signs out, then signing in again restores it', async () => {
    const user = await createUser({ username: 'deactivate_me' });
    const b = browser(ctx);
    await b.post('/auth/login', { identifier: user.username, password: PASSWORD });
    const fan = await signedIn(ctx);
    await follow(fan, user);
    const created = (await b.post<PostView>('/posts', { content: 'here today deactivateword' })).data;

    expect((await b.post('/users/me/deactivate', { password: 'wrong-password-1' })).status).toBe(400);
    expect((await b.post('/users/me/deactivate', {})).status).toBe(400);
    expect((await b.post('/users/me/deactivate', { password: PASSWORD })).data).toEqual({ deactivated: true });

    // Signed out everywhere.
    expect(b.cookie('real_at')).toBeUndefined();
    expect((await b.get('/auth/me')).status).toBe(401);
    // Invisible: profile, posts, feeds, search.
    expect((await fan.get(`/users/${user.username}`)).status).toBe(404);
    expect((await fan.get(`/posts/${created.id}`)).status).toBe(404);
    expect((await fan.get<Page<PostView>>('/feed/following')).data.items.map((p) => p.id)).not.toContain(created.id);
    const search = (await fan.get<SearchResults>('/search?q=deactivate_me')).data;
    expect(search.users.items.map((u) => u.id)).not.toContain(user.id);
    expect((await fan.get<SearchResults>('/search?q=deactivateword&type=posts')).data.posts.items).toEqual([]);
    // Nothing was erased.
    expect(await deps.prisma.post.count({ where: { authorId: user.id, deletedAt: null } })).toBe(1);
    expect(await deps.prisma.follow.count({ where: { followingId: user.id } })).toBe(1);

    // The wrong password does not reactivate.
    expect((await anonymous(ctx).post('/auth/login', { identifier: user.username, password: 'wrong-password-1' })).status).toBe(401);
    expect((await fan.get(`/users/${user.username}`)).status).toBe(404);

    const back = await b.post<{ user: MeView }>('/auth/login', { identifier: user.username, password: PASSWORD });
    expect(back.status).toBe(200);
    expect(back.data.user.status).toBe('ACTIVE');
    expect((await fan.get<ProfileView>(`/users/${user.username}`)).data).toMatchObject({ followersCount: 1, postCount: 1 });
    expect((await fan.get(`/posts/${created.id}`)).status).toBe(200);
    const audits = await deps.prisma.auditLog.findMany({ where: { actorId: user.id, action: { in: ['user.deactivated', 'user.reactivated'] } } });
    expect(audits.map((a) => a.action).sort()).toEqual(['user.deactivated', 'user.reactivated']);
  });
});

describe('deleting an account', () => {
  it('needs the password and typed confirmation, hides the account at once, and can be cancelled in the grace period', async () => {
    const user = await createUser();
    const b = browser(ctx);
    await b.post('/auth/login', { identifier: user.username, password: PASSWORD });
    const created = (await b.post<PostView>('/posts', { content: 'soon to be deleted' })).data;

    expect((await b.post('/users/me/delete', { password: PASSWORD })).status).toBe(400);
    expect((await b.post('/users/me/delete', { password: PASSWORD, confirm: 'delete' })).status).toBe(400);
    expect((await b.post('/users/me/delete', { password: 'wrong-password-1', confirm: 'DELETE' })).status).toBe(400);
    const scheduled = (await b.post('/users/me/delete', { password: PASSWORD, confirm: 'DELETE' })).data as { scheduledFor: string };
    const days = (new Date(scheduled.scheduledFor).getTime() - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(deps.env.ACCOUNT_DELETION_GRACE_DAYS);

    expect((await b.get<MeView>('/auth/me')).data).toMatchObject({ status: 'PENDING_DELETION', deletionScheduledAt: scheduled.scheduledFor });
    expect((await (await stranger(ctx)).get(`/users/${user.username}`)).status).toBe(404);
    expect((await (await stranger(ctx)).get(`/posts/${created.id}`)).status).toBe(404);
    await outbox(ctx, user.email, 'account-deletion-scheduled');

    expect((await b.post('/users/me/delete/cancel')).data).toEqual({ cancelled: true });
    expect((await b.post('/users/me/delete/cancel')).status).toBe(409);
    expect((await (await stranger(ctx)).get(`/users/${user.username}`)).status).toBe(200);
    expect((await (await stranger(ctx)).get(`/posts/${created.id}`)).status).toBe(200);
  });

  it('erases the account and its personal data once the grace period has passed', async () => {
    const user = await createUser({ username: 'erase_me_now' });
    const b = browser(ctx);
    await b.post('/auth/login', { identifier: user.username, password: PASSWORD });
    const friend = await signedIn(ctx);
    await follow(friend, user);
    const created = (await b.post<PostView>('/posts', { content: 'my last post' })).data;
    await friend.must('post', `/posts/${created.id}/like`);
    await friend.must('post', `/posts/${created.id}/comments`, { content: 'goodbye' });
    await b.post('/users/me/delete', { password: PASSWORD, confirm: 'DELETE' });

    // Not yet due: the job leaves it alone.
    await deps.jobs.enqueue('maintenance', 'process-account-deletions', {});
    await new Promise((r) => setTimeout(r, 400));
    expect(await deps.prisma.user.count({ where: { id: user.id } })).toBe(1);

    await deps.prisma.user.update({ where: { id: user.id }, data: { deletionScheduledAt: new Date(Date.now() - 1000) } });
    await deps.jobs.enqueue('maintenance', 'process-account-deletions', {});
    await eventually(async () => {
      const row = await deps.prisma.user.findUnique({ where: { id: user.id }, select: { email: true, deletedAt: true } });
      return row === null || (row.deletedAt !== null && row.email === null);
    }, 'account erasure', 30_000);

    // No personal data or content remains reachable, and the handle is free again.
    expect(await deps.prisma.user.count({ where: { OR: [{ email: user.email }, { username: 'erase_me_now' }] } })).toBe(0);
    expect(await deps.prisma.post.count({ where: { id: created.id, deletedAt: null } })).toBe(0);
    expect(await deps.prisma.userSession.count({ where: { userId: user.id, revokedAt: null } })).toBe(0);
    expect((await anonymous(ctx).post('/auth/login', { identifier: user.email, password: PASSWORD })).status).toBe(401);
    expect((await b.get('/auth/me')).status).toBe(401);
    expect((await friend.get<ProfileView>(`/users/${friend.user.username}`)).data.followingCount).toBe(0);
  });
});

describe('data export', () => {
  it.runIf(storageAvailable())('builds an archive of the member’s own data behind a short-lived link', async () => {
    const me = await signedIn(ctx, { username: 'export_owner' });
    const friend = await signedIn(ctx, { username: 'export_friend' });
    await follow(me, friend.user);
    await me.must('post', '/posts', { content: 'exported post body' });
    const theirs = await friend.must<PostView>('post', '/posts', { content: 'someone else’s post' });
    await me.must('post', `/posts/${theirs.id}/comments`, { content: 'exported comment body' });

    const requested = await me.post('/users/me/export');
    expect(requested.status).toBe(202);
    expect((await me.post('/users/me/export')).status).toBe(409);

    const ready = await eventually(async () => {
      const list = (await me.get('/users/me/exports')).data as { id: string; status: string; downloadUrl: string | null }[];
      return list.find((e) => e.status === 'READY' && e.downloadUrl);
    }, 'export to be ready', 30_000);
    await outbox(ctx, me.user.email, 'data-export-ready');

    const response = await fetch(ready.downloadUrl!);
    expect(response.status).toBe(200);
    const archive = JSON.parse(gunzipSync(Buffer.from(await response.arrayBuffer())).toString('utf8')) as Record<string, unknown>;
    const text = JSON.stringify(archive);
    expect(text).toContain('export_owner');
    expect(text).toContain(me.user.email);
    expect(text).toContain('exported post body');
    expect(text).toContain('exported comment body');
    // It is the member's own data: no credentials, and nobody else's private details.
    expect(text).not.toMatch(/argon2|passwordHash|refreshTokenHash|tokenHash/i);
    expect(text).not.toContain(friend.user.email);
    // The archive lives in the private bucket: no signature, no download.
    expect((await fetch(ready.downloadUrl!.split('?')[0]!)).status).toBe(403);
    // And another account cannot list it.
    expect(((await friend.get('/users/me/exports')).data as unknown[]).length).toBe(0);
  });
});

describe('email-only deployments (SMS_PROVIDER=none)', () => {
  it('switches mobile-number features off and says so', async () => {
    const realFeatures = deps.env.features;
    deps.env.features = { ...realFeatures, phone: false };
    try {
      expect((await anonymous(ctx).get('/auth/providers')).data.phone).toBe(false);
      expect((await anonymous(ctx).get('/config/public')).data.features.phone).toBe(false);

      // A mobile number cannot be added to an account…
      const me = await signedIn(ctx);
      const refused = await me.put('/auth/phone', { phone: '+919812345671' });
      expect(refused.status).toBe(501);
      expect(refused.error.code).toBe('FEATURE_DISABLED');
      expect(refused.error.details?.phone).toBeTruthy();
      expect((await deps.prisma.user.findUniqueOrThrow({ where: { id: me.user.id } })).phone).toBeNull();
      // …and was never a way to create one: sign-up is by college email only,
      // and the open registration endpoint no longer exists.
      const legacy = await anonymous(ctx).post('/auth/register', { phone: '+919812345670', username: 'sms_off_user', displayName: 'SMS Off', password: PASSWORD, acceptTerms: true });
      expect(legacy.status).toBe(404);
      expect(await deps.prisma.user.count({ where: { username: 'sms_off_user' } })).toBe(0);
    } finally {
      deps.env.features = realFeatures;
    }
  });

  it('refuses document attachments where uploads cannot be scanned', async () => {
    const realFeatures = deps.env.features;
    deps.env.features = { ...realFeatures, fileAttachments: false };
    try {
      const me = await signedIn(ctx);
      const res = await me.post('/media/uploads', { kind: 'FILE', purpose: 'MESSAGE', mimeType: 'application/pdf', sizeBytes: 1200 });
      expect(res.status).toBe(501);
      expect((await anonymous(ctx).get('/config/public')).data.features.fileAttachments).toBe(false);
      // Photos are re-encoded, so they are still accepted.
      expect((await me.post('/media/uploads', { kind: 'IMAGE', purpose: 'MESSAGE', mimeType: 'image/jpeg', sizeBytes: 1200 })).status).toBe(201);
    } finally {
      deps.env.features = realFeatures;
    }
  });

  it('derives those switches from configuration', () => {
    const base = {
      DATABASE_URL: 'postgresql://app:pw@db:5432/app',
      REDIS_URL: 'redis://redis:6379',
      JWT_SECRET: 'j'.repeat(48),
      SESSION_SECRET: 's'.repeat(48),
      IDENTITY_FINGERPRINT_PEPPER: 'p'.repeat(48),
      STORAGE_ACCESS_KEY: 'access',
      STORAGE_SECRET_KEY: 'secret-value',
      CDN_URL: 'https://cdn.example.org',
    };
    expect(parseEnv({ ...base, SMS_PROVIDER: 'none', VERIFICATION_PROVIDER: 'none' }).features).toMatchObject({ phone: false, identityVerification: false });
    expect(parseEnv(base).features).toMatchObject({ phone: true, identityVerification: true, fileAttachments: true });
  });
});
