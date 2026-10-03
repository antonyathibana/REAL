import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS, permissionsFor } from '@app/auth';
import { moderationConfig } from '@app/config';
import type {
  AdminOverview,
  AdminUserView,
  AuditLogView,
  CommentView,
  ModerationCaseView,
  ModerationRuleView,
  NotificationView,
  Page,
  PostView,
  ReportView,
  SuspensionView,
  SystemHealthView,
} from '@app/types';
import { PASSWORD, anonymous, deps, eventually, follow, outbox, signedIn, startApp, stopApp, type Client, type TestContext, stranger } from './support/harness';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await startApp();
});
afterAll(stopApp);

const post = (client: Client, content: string) => client.must<PostView>('post', '/posts', { content });
const report = (client: Client, targetType: string, targetId: string, reason = 'SPAM', details?: string) =>
  client.post<ReportView>('/reports', { targetType, targetId, reason, details });

async function caseFor(staff: Client, targetId: string): Promise<ModerationCaseView> {
  return eventually(async () => {
    const queue = (await staff.get<Page<ModerationCaseView>>('/moderation/cases?limit=50')).data;
    return queue.items.find((c) => c.targetId === targetId);
  }, `a moderation case for ${targetId}`);
}

describe('reporting', () => {
  it('accepts reports on every target type and every reason, once per reporter', async () => {
    const author = await signedIn(ctx);
    const reporter = await signedIn(ctx);
    await follow(reporter, author.user);
    await follow(author, reporter.user);
    const target = await post(author, 'a reportable post');
    const comment = await author.must<CommentView>('post', `/posts/${target.id}/comments`, { content: 'a reportable comment' });
    const conversation = await author.must<{ id: string }>('post', '/conversations', { type: 'DIRECT', userIds: [reporter.user.id] });
    const message = await author.must<{ id: string }>('post', `/conversations/${conversation.id}/messages`, { content: 'a reportable message' });

    const targets: [string, string][] = [
      ['POST', target.id],
      ['COMMENT', comment.id],
      ['ACCOUNT', author.user.id],
      ['PROFILE', author.user.id],
      ['MESSAGE', message.id],
    ];
    for (const [type, id] of targets) {
      const res = await report(reporter, type, id, 'HARASSMENT', 'Please review.');
      expect(res.status, type).toBe(201);
      expect(res.data).toMatchObject({ targetType: type, targetId: id, reason: 'HARASSMENT', status: 'OPEN' });
      // The reporter's identity is never echoed back in the report view they get.
      expect(res.data.reporter ?? null).toBeNull();
    }
    for (const reason of ['SPAM', 'HATE', 'VIOLENCE', 'SEXUAL_CONTENT', 'IMPERSONATION', 'FRAUD', 'MISINFORMATION', 'COPYRIGHT', 'OTHER']) {
      const fresh = await post(author, `reason coverage ${reason}`);
      expect((await report(reporter, 'POST', fresh.id, reason)).status, reason).toBe(201);
    }

    // Duplicate, self-report, unknown target and bad input.
    expect((await report(reporter, 'POST', target.id)).status).toBe(409);
    expect((await report(author, 'POST', target.id)).status).toBe(400);
    expect((await report(reporter, 'POST', '00000000-0000-7000-8000-000000000000')).status).toBe(404);
    expect((await report(reporter, 'POST', target.id, 'BORING')).status).toBe(400);
    expect((await report(reporter, 'PLANET', target.id)).status).toBe(400);
    expect((await report(anonymous(ctx), 'POST', target.id)).status).toBe(401);

    // A message can only be reported by someone who can read it.
    const outsider = await signedIn(ctx);
    expect((await report(outsider, 'MESSAGE', message.id)).status).toBe(404);

    const mine = (await reporter.get<Page<ReportView>>('/reports/mine?limit=50')).data;
    expect(mine.items.length).toBeGreaterThanOrEqual(14);
    expect((await author.get<Page<ReportView>>('/reports/mine')).data.items).toEqual([]);
  });

  it('the reported account is never told who reported it', async () => {
    const author = await signedIn(ctx);
    const reporter = await signedIn(ctx);
    const target = await post(author, 'quietly reported');
    await report(reporter, 'POST', target.id);
    await new Promise((r) => setTimeout(r, 300));
    const notes = (await author.get<Page<NotificationView>>('/notifications')).data.items;
    expect(JSON.stringify(notes)).not.toContain(reporter.user.id);
    expect(JSON.stringify(notes)).not.toContain(reporter.user.username);
  });
});

describe('moderation workflow: report -> queue -> review -> decision -> action -> audit', () => {
  it('removes content, warns the author, resolves the reports and records everything', async () => {
    const author = await signedIn(ctx);
    const reporter = await signedIn(ctx);
    const moderator = await signedIn(ctx, { adminRole: 'MODERATOR' });
    const target = await post(author, 'this post breaks the rules');
    const filed = (await report(reporter, 'POST', target.id, 'HATE', 'This is abusive.')).data;

    const queued = await caseFor(moderator, target.id);
    expect(queued).toMatchObject({ targetType: 'POST', status: 'QUEUED', source: 'USER_REPORT', reportCount: 1 });
    expect(queued.targetUser?.id).toBe(author.user.id);

    const detail = (await moderator.get<ModerationCaseView>(`/moderation/cases/${queued.id}`)).data;
    expect(detail.reports).toHaveLength(1);
    expect(detail.reports![0]).toMatchObject({ reason: 'HATE', details: 'This is abusive.' });
    expect(detail.snapshot).toMatchObject({ content: 'this post breaks the rules' });

    const assigned = (await moderator.post<ModerationCaseView>(`/moderation/cases/${queued.id}/assign`)).data;
    expect(assigned).toMatchObject({ status: 'IN_REVIEW' });
    expect(assigned.assignedTo?.id).toBe(moderator.user.id);

    // A decision needs a reason and consistent actions.
    expect((await moderator.post(`/moderation/cases/${queued.id}/decide`, { decision: 'VIOLATION', reason: 'x', actions: [{ type: 'WARNING' }] })).status).toBe(400);
    expect((await moderator.post(`/moderation/cases/${queued.id}/decide`, { decision: 'VIOLATION', reason: 'Hate speech.', actions: [] })).status).toBe(400);
    expect((await moderator.post(`/moderation/cases/${queued.id}/decide`, { decision: 'NO_VIOLATION', reason: 'Fine.', actions: [{ type: 'WARNING' }] })).status).toBe(400);

    const decided = await moderator.must<ModerationCaseView>('post', `/moderation/cases/${queued.id}/decide`, {
      decision: 'VIOLATION',
      reason: 'Hate speech against a group.',
      actions: [{ type: 'CONTENT_REMOVAL' }, { type: 'WARNING' }],
    });
    expect(decided).toMatchObject({ status: 'RESOLVED', decision: 'VIOLATION' });
    expect(decided.actions!.map((a) => a.type).sort()).toEqual(['CONTENT_REMOVAL', 'WARNING']);

    // Effect: the post is gone for everyone but still explains itself to its author.
    expect((await (await stranger(ctx)).get(`/posts/${target.id}`)).status).toBe(404);
    expect((await reporter.get(`/posts/${target.id}`)).status).toBe(404);
    expect((await deps.prisma.post.findUniqueOrThrow({ where: { id: target.id } })).status).toBe('REMOVED');

    // The report is resolved, the author is notified, the reporter is not exposed.
    const mine = (await reporter.get<Page<ReportView>>('/reports/mine')).data.items.find((r) => r.id === filed.id)!;
    expect(mine.status).toBe('RESOLVED');
    const notice = await eventually(async () => {
      const list = (await author.get<Page<NotificationView>>('/notifications')).data;
      return list.items.find((n) => n.type === 'MODERATION');
    }, 'moderation notice');
    expect(JSON.stringify(notice)).not.toContain(reporter.user.id);

    // Audit: who did what, to what, when.
    const actions = (await moderator.get<Page<{ type: string; performedBy: { id: string } | null; caseId: string | null }>>('/moderation/actions?limit=50')).data;
    const forCase = actions.items.filter((a) => a.caseId === queued.id);
    expect(forCase.map((a) => a.type).sort()).toEqual(['CONTENT_REMOVAL', 'WARNING']);
    expect(forCase.every((a) => a.performedBy?.id === moderator.user.id)).toBe(true);
    const logs = await deps.prisma.auditLog.findMany({ where: { entityType: 'CASE', entityId: queued.id } });
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.every((l) => l.actorType === 'ADMIN')).toBe(true);

    // A decided case cannot be decided again.
    expect((await moderator.post(`/moderation/cases/${queued.id}/decide`, { decision: 'NO_VIOLATION', reason: 'Second thoughts.' })).status).toBe(409);
  });

  it('dismisses a report with no violation and leaves the content alone', async () => {
    const author = await signedIn(ctx);
    const reporter = await signedIn(ctx);
    const moderator = await signedIn(ctx, { adminRole: 'MODERATOR' });
    const target = await post(author, 'a perfectly fine post');
    const filed = (await report(reporter, 'POST', target.id)).data;
    const queued = await caseFor(moderator, target.id);
    const decided = await moderator.must<ModerationCaseView>('post', `/moderation/cases/${queued.id}/decide`, { decision: 'NO_VIOLATION', reason: 'Nothing wrong here.' });
    expect(decided.status).toBe('DISMISSED');
    expect((await (await stranger(ctx)).get(`/posts/${target.id}`)).status).toBe(200);
    expect((await reporter.get<Page<ReportView>>('/reports/mine')).data.items.find((r) => r.id === filed.id)!.status).toBe('DISMISSED');
    expect((await author.get<Page<NotificationView>>('/notifications')).data.items.filter((n) => n.type === 'MODERATION')).toEqual([]);
  });

  it('escalates with more reporters and auto-hides at the threshold, pending human review', async () => {
    const author = await signedIn(ctx);
    const moderator = await signedIn(ctx, { adminRole: 'MODERATOR' });
    const target = await post(author, 'a post many people report');
    let previous = -1;
    for (let i = 0; i < moderationConfig.autoHideAtReports; i += 1) {
      await report(await signedIn(ctx), 'POST', target.id, 'SPAM');
      if (i === 0 || i === moderationConfig.escalateAtReports - 1) {
        const current = await caseFor(moderator, target.id);
        expect(current.priority).toBeGreaterThan(previous);
        previous = current.priority;
      }
    }
    const escalated = await caseFor(moderator, target.id);
    expect(escalated.reportCount).toBe(moderationConfig.autoHideAtReports);
    // Hidden from the public, but not removed: a person still decides.
    expect((await (await stranger(ctx)).get(`/posts/${target.id}`)).status).toBe(404);
    expect((await deps.prisma.post.findUniqueOrThrow({ where: { id: target.id } })).status).toBe('HELD');
    expect((await author.get(`/posts/${target.id}`)).status).toBe(200);

    await moderator.must('post', `/moderation/cases/${escalated.id}/decide`, { decision: 'NO_VIOLATION', reason: 'Coordinated false reports.' });
    expect((await (await stranger(ctx)).get(`/posts/${target.id}`)).status).toBe(200);
  });

  it('applies comment restriction, account restriction, temporary suspension and ban', async () => {
    const moderator = await signedIn(ctx, { adminRole: 'ADMIN' });
    const reporter = await signedIn(ctx);

    const decide = async (author: Client & { user: { id: string } }, actions: Record<string, unknown>[]) => {
      const target = await post(author, `offending post ${Math.random()}`);
      await report(reporter, 'POST', target.id, 'HARASSMENT');
      const queued = await caseFor(moderator, target.id);
      return moderator.must<ModerationCaseView>('post', `/moderation/cases/${queued.id}/decide`, { decision: 'VIOLATION', reason: 'Repeated harassment.', actions });
    };
    const someonesPost = await post(reporter, 'a post to comment on');

    // Comment restriction: can still post, cannot comment.
    const commenter = await signedIn(ctx);
    await decide(commenter, [{ type: 'COMMENT_RESTRICTION', durationDays: 3 }]);
    const blockedComment = await commenter.post(`/posts/${someonesPost.id}/comments`, { content: 'still talking' });
    expect(blockedComment.status).toBe(403);
    expect(blockedComment.error.code).toBe('RESTRICTED');
    expect((await commenter.post('/posts', { content: 'posting is still allowed' })).status).toBe(201);

    // Account restriction: no posting, commenting or messaging.
    const restricted = await signedIn(ctx);
    await decide(restricted, [{ type: 'ACCOUNT_RESTRICTION', durationDays: 3 }]);
    expect((await restricted.post('/posts', { content: 'nope' })).status).toBe(403);
    expect((await restricted.post(`/posts/${someonesPost.id}/comments`, { content: 'nope' })).status).toBe(403);
    expect((await restricted.get('/feed/trending')).status).toBe(200);

    // Restrictions end on schedule.
    await deps.prisma.userRestriction.updateMany({ where: { userId: restricted.user.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await deps.redis.del(`user:restr:${restricted.user.id}`);
    expect((await restricted.post('/posts', { content: 'back again' })).status).toBe(201);

    // Temporary suspension: signed out everywhere, cannot sign in, profile hidden.
    const suspended = await signedIn(ctx);
    await decide(suspended, [{ type: 'TEMPORARY_SUSPENSION', durationDays: 7 }]);
    expect((await suspended.get('/auth/me')).status).toBe(401);
    const login = await anonymous(ctx).post('/auth/login', { identifier: suspended.user.username, password: PASSWORD });
    expect(login.status).toBe(403);
    expect(login.error.code).toBe('ACCOUNT_SUSPENDED');
    // Signed out, so it cannot read an in-app notice: it is told by email.
    const notice = await outbox(ctx, suspended.user.email, 'moderation-notice');
    expect(notice.body).toMatch(/suspended until \d{4}-\d{2}-\d{2}/);
    expect((await (await stranger(ctx)).get(`/users/${suspended.user.username}`)).status).toBe(404);

    const suspensions = (await moderator.get<Page<SuspensionView>>('/admin/suspensions?limit=50')).data;
    const row = suspensions.items.find((s) => s.user.id === suspended.user.id)!;
    expect(row).toMatchObject({ type: 'TEMPORARY', active: true });
    await moderator.must('post', `/admin/suspensions/${row.id}/lift`, { reason: 'Appeal accepted.' });
    expect((await anonymous(ctx).post('/auth/login', { identifier: suspended.user.username, password: PASSWORD })).status).toBe(200);
    expect((await (await stranger(ctx)).get(`/users/${suspended.user.username}`)).status).toBe(200);

    // A suspension that simply runs out also ends by itself.
    const timed = await signedIn(ctx);
    await decide(timed, [{ type: 'TEMPORARY_SUSPENSION', durationDays: 1 }]);
    await deps.prisma.suspension.updateMany({ where: { userId: timed.user.id }, data: { endsAt: new Date(Date.now() - 1000) } });
    expect((await anonymous(ctx).post('/auth/login', { identifier: timed.user.username, password: PASSWORD })).status).toBe(200);

    // Ban: permanent.
    const banned = await signedIn(ctx);
    await decide(banned, [{ type: 'USER_BAN' }]);
    const bannedLogin = await anonymous(ctx).post('/auth/login', { identifier: banned.user.username, password: PASSWORD });
    expect(bannedLogin.status).toBe(403);
    expect(bannedLogin.error.message).toMatch(/banned/i);
    expect((await deps.prisma.user.findUniqueOrThrow({ where: { id: banned.user.id } })).status).toBe('BANNED');
  });

  it('staff can suspend directly and remove or restore content, each with a reason on record', async () => {
    const admin = await signedIn(ctx, { adminRole: 'ADMIN' });
    const author = await signedIn(ctx);
    const target = await post(author, 'removed directly by staff');
    const comment = await author.must<CommentView>('post', `/posts/${target.id}/comments`, { content: 'and its comment' });

    expect((await admin.post(`/admin/posts/${target.id}/remove`, {})).status).toBe(400);
    await admin.must('post', `/admin/posts/${target.id}/remove`, { reason: 'Policy violation found on patrol.' });
    expect((await (await stranger(ctx)).get(`/posts/${target.id}`)).status).toBe(404);
    await admin.must('post', `/admin/posts/${target.id}/restore`, { reason: 'Removed in error.' });
    expect((await (await stranger(ctx)).get(`/posts/${target.id}`)).status).toBe(200);
    await admin.must('post', `/admin/comments/${comment.id}/remove`, { reason: 'Abusive comment.' });
    expect(((await (await stranger(ctx)).get<Page<CommentView>>(`/posts/${target.id}/comments`)).data.items).map((c) => c.id)).not.toContain(comment.id);

    expect((await admin.post(`/admin/users/${author.user.id}/suspend`, { type: 'TEMPORARY', reason: 'Spam wave.' })).status).toBe(400);
    await admin.must('post', `/admin/users/${author.user.id}/suspend`, { type: 'TEMPORARY', reason: 'Spam wave.', durationDays: 2 });
    expect((await author.get('/auth/me')).status).toBe(401);
    const view = (await admin.get<AdminUserView>(`/admin/users/${author.user.id}`)).data;
    expect(view.status).toBe('SUSPENDED');
    expect(view.activeSuspension).toMatchObject({ type: 'TEMPORARY', reason: 'Spam wave.' });

    const logs = (await (await signedIn(ctx, { adminRole: 'SUPER_ADMIN' })).get<Page<AuditLogView>>('/admin/audit-logs?limit=50')).data;
    const actions = logs.items.map((l) => l.action);
    expect(actions.some((a) => a.includes('suspend'))).toBe(true);
    expect(actions.some((a) => a.includes('remove') || a.includes('content'))).toBe(true);
    expect(logs.items.filter((l) => l.actorType === 'ADMIN').every((l) => l.actor !== null)).toBe(true);
  });
});

describe('automated checks', () => {
  it('holds content that matches a HOLD rule and sends it to the queue', async () => {
    const admin = await signedIn(ctx, { adminRole: 'ADMIN' });
    const rule = await admin.must<ModerationRuleView>('post', '/moderation/rules', {
      name: 'Integration scam phrase',
      type: 'KEYWORD',
      config: { terms: ['zzscamphrasezz'], wholeWord: false },
      action: 'HOLD',
      severity: 4,
      appliesTo: ['POST', 'COMMENT'],
    });
    expect(rule.enabled).toBe(true);

    const author = await signedIn(ctx);
    const res = await author.post<PostView>('/posts', { content: 'Totally legit ZZscamphraseZZ offer' });
    expect(res.status).toBe(201);
    expect(res.data.status).toBe('HELD');
    // Held content is visible to its author only.
    expect((await (await stranger(ctx)).get(`/posts/${res.data.id}`)).status).toBe(404);
    expect((await author.get(`/posts/${res.data.id}`)).status).toBe(200);

    const queued = await caseFor(admin, res.data.id);
    expect(queued.source).toBe('AUTOMATED');
    expect(queued.autoFlags.map((f) => f.name)).toContain('Integration scam phrase');

    // Disabling the rule stops it applying — and changes nothing else about it.
    const disabled = await admin.must<ModerationRuleView>('patch', `/moderation/rules/${rule.id}`, { enabled: false });
    expect(disabled).toMatchObject({ enabled: false, action: 'HOLD', severity: 4, appliesTo: ['POST', 'COMMENT'], config: { terms: ['zzscamphrasezz'] } });
    expect((await admin.patch(`/moderation/rules/${rule.id}`, {})).status).toBe(400);
    expect((await author.post<PostView>('/posts', { content: 'zzscamphrasezz again' })).data.status).toBe('ACTIVE');
    await admin.must('delete', `/moderation/rules/${rule.id}`);
    expect((await admin.get<ModerationRuleView[]>('/moderation/rules')).data.map((r) => r.id)).not.toContain(rule.id);
  });

  it('rejects an unsafe or invalid rule definition', async () => {
    const admin = await signedIn(ctx, { adminRole: 'ADMIN' });
    const base = { name: 'Bad rule', action: 'FLAG', severity: 1, appliesTo: ['POST'] };
    expect((await admin.post('/moderation/rules', { ...base, type: 'REGEX', config: { pattern: '(' } })).status).toBe(400);
    expect((await admin.post('/moderation/rules', { ...base, type: 'KEYWORD', config: { terms: [] } })).status).toBe(400);
    expect((await admin.post('/moderation/rules', { ...base, type: 'LINK_LIMIT', config: { max: -1 } })).status).toBe(400);
  });
});

describe('admin authorization (server-side RBAC)', () => {
  const adminGets = [
    '/admin/me',
    '/admin/overview',
    '/admin/users',
    '/admin/suspensions',
    '/admin/verification',
    '/admin/posts',
    '/admin/comments',
    '/admin/reports',
    '/admin/messages/metadata',
    '/admin/analytics',
    '/admin/hashtags',
    '/admin/system/health',
    '/admin/audit-logs',
    '/admin/config',
    '/admin/staff',
    '/moderation/cases',
    '/moderation/actions',
    '/moderation/rules',
  ];

  it('gives ordinary members 403 on every admin endpoint, and visitors 401', async () => {
    const member = await signedIn(ctx);
    for (const path of adminGets) {
      const res = await member.get(path);
      expect(res.status, path).toBe(403);
      expect(res.error.code, path).toBe('FORBIDDEN');
      expect((await anonymous(ctx).get(path)).status, path).toBe(401);
    }
    const victim = await signedIn(ctx);
    const target = await post(victim, 'not yours to moderate');
    const writes: [string, string, Record<string, unknown>][] = [
      ['post', `/admin/users/${victim.user.id}/suspend`, { type: 'BAN', reason: 'because I can' }],
      ['post', `/admin/posts/${target.id}/remove`, { reason: 'because I can' }],
      ['put', '/admin/config/registration.open', { value: false }],
      ['post', '/admin/staff', { username: member.user.username, role: 'SUPER_ADMIN' }],
      ['post', '/moderation/rules', { name: 'mine', type: 'LINK_LIMIT', config: { max: 1 } }],
    ];
    for (const [method, path, body] of writes) {
      const res = await (member as unknown as Record<string, (p: string, b: unknown) => Promise<{ status: number }>>)[method]!(path, body);
      expect(res.status, path).toBe(403);
    }
    expect((await (await stranger(ctx)).get(`/posts/${target.id}`)).status).toBe(200);
    expect((await deps.prisma.user.findUniqueOrThrow({ where: { id: victim.user.id } })).status).toBe('ACTIVE');
    expect(await deps.prisma.adminUser.count({ where: { userId: member.user.id } })).toBe(0);
  });

  it('gives each staff role exactly its permissions', async () => {
    const pathFor: Record<string, string> = {
      'dashboard.view': '/admin/overview',
      'analytics.view': '/admin/analytics',
      'users.view': '/admin/users',
      'verification.view': '/admin/verification',
      'content.view': '/admin/posts',
      'reports.view': '/admin/reports',
      'moderation.review': '/moderation/cases',
      'suspensions.view': '/admin/suspensions',
      'messages.metadata': '/admin/messages/metadata',
      'hashtags.manage': '/admin/hashtags',
      'system.health': '/admin/system/health',
      'audit.view': '/admin/audit-logs',
      'config.view': '/admin/config',
      'staff.manage': '/admin/staff',
    };
    for (const role of ['SUPER_ADMIN', 'ADMIN', 'MODERATOR', 'SUPPORT', 'ANALYST'] as const) {
      const staff = await signedIn(ctx, { adminRole: role });
      const me = (await staff.get<{ role: string; permissions: string[] }>('/admin/me')).data;
      expect(me.role).toBe(role);
      expect([...me.permissions].sort()).toEqual([...permissionsFor(role)].sort());
      for (const [permission, path] of Object.entries(pathFor)) {
        const allowed = permissionsFor(role).includes(permission as (typeof PERMISSIONS)[number]);
        expect((await staff.get(path)).status, `${role} ${path}`).toBe(allowed ? 200 : 403);
      }
    }
  });

  it('only shows contact details to roles allowed to see them', async () => {
    const target = await signedIn(ctx, { username: 'contact_probe' });
    const moderator = await signedIn(ctx, { adminRole: 'MODERATOR' });
    const support = await signedIn(ctx, { adminRole: 'SUPPORT' });
    const asModerator = (await moderator.get<AdminUserView>(`/admin/users/${target.user.id}`)).data;
    const asSupport = (await support.get<AdminUserView>(`/admin/users/${target.user.id}`)).data;
    expect(asModerator.email).toBeNull();
    expect(asSupport.email).toBe(target.user.email);
    expect(JSON.stringify(asSupport)).not.toMatch(/passwordHash|argon2/);
    const found = (await support.get<Page<AdminUserView>>('/admin/users?q=contact_probe')).data;
    expect(found.items.map((u) => u.id)).toContain(target.user.id);
  });

  it('revoking or deactivating a staff role takes effect on the very next request', async () => {
    const owner = await signedIn(ctx, { adminRole: 'SUPER_ADMIN' });
    const recruit = await signedIn(ctx);
    expect((await recruit.get('/admin/overview')).status).toBe(403);

    const added = await owner.must<{ id: string; role: string }>('post', '/admin/staff', { username: recruit.user.username, role: 'MODERATOR' });
    expect((await recruit.get('/admin/overview')).status).toBe(200);
    expect((await recruit.get('/admin/staff')).status).toBe(403);

    await owner.must('patch', `/admin/staff/${added.id}`, { isActive: false });
    expect((await recruit.get('/admin/overview')).status).toBe(403);
    await owner.must('patch', `/admin/staff/${added.id}`, { isActive: true, role: 'ANALYST' });
    expect((await recruit.get('/admin/analytics')).status).toBe(200);
    expect((await recruit.get('/moderation/cases')).status).toBe(403);

    // An admin cannot promote someone to their own level or above, or edit a peer.
    const admin = await signedIn(ctx, { adminRole: 'ADMIN' });
    expect((await admin.post('/admin/staff', { username: (await signedIn(ctx)).user.username, role: 'ADMIN' })).status).toBe(403);
    // A suspended staff member loses access even with the role intact.
    await owner.must('post', `/admin/users/${recruit.user.id}/suspend`, { type: 'TEMPORARY', reason: 'Under investigation.', durationDays: 1 });
    expect((await recruit.get('/admin/analytics')).status).toBe(401);
  });

  it('reports real dashboard numbers, system health and validated configuration', async () => {
    const owner = await signedIn(ctx, { adminRole: 'SUPER_ADMIN' });
    await deps.redis.del('admin:overview'); // the dashboard is cached briefly
    const overview = (await owner.get<AdminOverview>('/admin/overview')).data;
    expect(overview.totals.users).toBe(await deps.prisma.user.count({ where: { deletedAt: null } }));
    expect(overview.totals.posts).toBe(await deps.prisma.post.count({ where: { deletedAt: null } }));

    const health = (await owner.get<SystemHealthView>('/admin/system/health')).data;
    expect(health.status).toBe('ok');
    expect(Object.keys(health.checks).sort()).toEqual(expect.arrayContaining(['database', 'redis']));
    expect(health.queues.map((q) => q.name)).toEqual(expect.arrayContaining(['media', 'email', 'notifications']));

    const entries = (await owner.get<{ key: string; value: unknown }[]>('/admin/config')).data;
    expect(entries.map((e) => e.key)).toContain('registration.open');
    expect((await owner.put('/admin/config/registration.open', { value: 'maybe' })).status).toBe(400);
    expect((await owner.put('/admin/config/not.a.real.key', { value: true })).status).toBe(404);
    await owner.must('put', '/admin/config/maintenance.banner', { value: 'Scheduled maintenance at 02:00 IST' });
    expect((await anonymous(ctx).get('/config/public')).data.maintenanceBanner).toBe('Scheduled maintenance at 02:00 IST');
    await owner.must('put', '/admin/config/maintenance.banner', { value: '' });
    expect((await anonymous(ctx).get('/config/public')).data.maintenanceBanner).toBeNull();
    // An ADMIN can read configuration but not change it.
    const admin = await signedIn(ctx, { adminRole: 'ADMIN' });
    expect((await admin.get('/admin/config')).status).toBe(200);
    expect((await admin.put('/admin/config/maintenance.banner', { value: 'hi' })).status).toBe(403);

    // Message oversight is aggregate only: volumes, never content or participants.
    const metadata = (await owner.get('/admin/messages/metadata')).data;
    expect(JSON.stringify(metadata)).not.toMatch(/content|senderId|username/);
  });
});
