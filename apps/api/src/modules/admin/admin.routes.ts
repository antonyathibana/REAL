import { z } from 'zod';
import { hasPermission, permissionsFor } from '@app/auth';
import {
  adminAnalyticsQuery,
  adminConfigSchema,
  adminHashtagSchema,
  adminListQuery,
  adminReasonSchema,
  adminStaffSchema,
  adminStaffUpdateSchema,
  adminSuspendSchema,
  adminVerificationDecisionSchema,
} from '@app/types';
import { audit } from '../../core/audit';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';
import { createModuleRouter, idParams } from '../../core/http';
import { listConfig, setConfig } from '../../core/runtime-config';
import { invalidateTrendingHashtags } from '../discovery/hashtags.service';
import { staffOf } from '../moderation/moderation.routes';
import { liftSuspension, listSuspensions, setContentStatusByStaff, suspendUser } from '../moderation/moderation.service';
import { decideApplication, revokeVerification } from '../verification/verification.service';
import {
  addStaff,
  getAnalytics,
  getMessageMetadata,
  getOverview,
  getSystemHealth,
  getUser,
  listAuditLogs,
  listComments,
  listHashtags,
  listPosts,
  listReports,
  listStaff,
  listUsers,
  listVerifications,
  updateStaff,
} from './admin.service';

/**
 * Admin API. Every route declares the permission it needs; the route layer
 * loads the caller's staff record from the database and checks it before the
 * handler runs. The web admin UI hides what a role cannot use, but that is
 * cosmetic — authorisation lives here.
 */
const { router, route } = createModuleRouter('admin', '/admin');

route({
  method: 'get',
  path: '/me',
  summary: 'Your staff role and permissions',
  permission: 'dashboard.view',
  handler: async ({ admin }) => {
    await deps.prisma.adminUser.update({ where: { id: admin!.id }, data: { lastActiveAt: new Date() } });
    return { role: admin!.role, permissions: permissionsFor(admin!.role) };
  },
});

route({ method: 'get', path: '/overview', summary: 'Dashboard metrics', permission: 'dashboard.view', handler: () => getOverview() });

// ------------------------------------------------------------------- users --

route({
  method: 'get',
  path: '/users',
  summary: 'Search and list accounts',
  description: 'Email and phone are returned only to roles with `users.view_contact`.',
  permission: 'users.view',
  query: adminListQuery,
  handler: ({ query, admin }) => listUsers(query, hasPermission(admin!.role, 'users.view_contact')),
});

route({
  method: 'get',
  path: '/users/:id',
  summary: 'One account, with moderation history summary',
  permission: 'users.view',
  params: idParams,
  handler: ({ params, admin }) => getUser(params.id, hasPermission(admin!.role, 'users.view_contact')),
});

route({
  method: 'post',
  path: '/users/:id/suspend',
  summary: 'Suspend or ban an account',
  permission: 'users.suspend',
  params: idParams,
  body: adminSuspendSchema,
  handler: async (ctx) => {
    await suspendUser(staffOf(ctx), ctx.params.id, ctx.body, ctx.meta);
    return { suspended: true };
  },
});

// ------------------------------------------------------------- suspensions --

route({
  method: 'get',
  path: '/suspensions',
  summary: 'Suspensions and bans',
  permission: 'suspensions.view',
  query: adminListQuery,
  handler: ({ query }) => listSuspensions(query),
});

route({
  method: 'post',
  path: '/suspensions/:id/lift',
  summary: 'Lift a suspension',
  permission: 'suspensions.lift',
  params: idParams,
  body: adminReasonSchema,
  handler: async (ctx) => {
    await liftSuspension(staffOf(ctx), ctx.params.id, ctx.body.reason, ctx.meta);
    return { lifted: true };
  },
});

// ------------------------------------------------------------ verification --

route({
  method: 'get',
  path: '/verification',
  summary: 'Verification records and pending business / creator applications',
  description: 'Shows status, provider and method only. Provider references and KYC data are never exposed.',
  permission: 'verification.view',
  query: adminListQuery.extend({ type: z.string().max(20).optional() }),
  handler: ({ query }) => listVerifications(query),
});

route({
  method: 'post',
  path: '/verification/:id/decide',
  summary: 'Approve or reject a business / creator verification application',
  permission: 'verification.decide',
  params: idParams,
  body: adminVerificationDecisionSchema,
  handler: async ({ params, body, userId, meta }) => {
    await decideApplication(userId, params.id, body.approve, body.reason, meta);
    return { decided: true };
  },
});

route({
  method: 'post',
  path: '/verification/:id/revoke',
  summary: 'Revoke a verified badge',
  permission: 'verification.decide',
  params: idParams,
  body: adminReasonSchema,
  handler: async ({ params, body, userId, meta }) => {
    await revokeVerification(userId, params.id, body.reason, meta);
    return { revoked: true };
  },
});

// ----------------------------------------------------------------- content --

route({ method: 'get', path: '/posts', summary: 'Browse posts', permission: 'content.view', query: adminListQuery, handler: ({ query }) => listPosts(query) });
route({ method: 'get', path: '/comments', summary: 'Browse comments', permission: 'content.view', query: adminListQuery, handler: ({ query }) => listComments(query) });
route({ method: 'get', path: '/reports', summary: 'All user reports', permission: 'reports.view', query: adminListQuery, handler: ({ query }) => listReports(query) });

for (const kind of ['POST', 'COMMENT'] as const) {
  const segment = kind === 'POST' ? 'posts' : 'comments';
  route({
    method: 'post',
    path: `/${segment}/:id/remove`,
    summary: `Remove a ${kind.toLowerCase()} for a policy violation`,
    permission: 'content.remove',
    params: idParams,
    body: adminReasonSchema,
    handler: async (ctx) => {
      await setContentStatusByStaff(staffOf(ctx), kind, ctx.params.id, 'REMOVED', ctx.body.reason, ctx.meta);
      return { status: 'REMOVED' };
    },
  });
  route({
    method: 'post',
    path: `/${segment}/:id/restore`,
    summary: `Restore a removed or held ${kind.toLowerCase()}`,
    permission: 'content.remove',
    params: idParams,
    body: adminReasonSchema,
    handler: async (ctx) => {
      await setContentStatusByStaff(staffOf(ctx), kind, ctx.params.id, 'ACTIVE', ctx.body.reason, ctx.meta);
      return { status: 'ACTIVE' };
    },
  });
}

// -------------------------------------------------- messages (metadata only) --

route({
  method: 'get',
  path: '/messages/metadata',
  summary: 'Aggregate messaging statistics',
  description: 'Volumes only. There is no admin endpoint that returns message content or participants.',
  permission: 'messages.metadata',
  handler: () => getMessageMetadata(),
});

// --------------------------------------------------------------- analytics --

route({
  method: 'get',
  path: '/analytics',
  summary: 'Daily product metrics, event counts and storage use',
  permission: 'analytics.view',
  query: adminAnalyticsQuery,
  handler: ({ query }) => getAnalytics(query.days),
});

// ---------------------------------------------------------------- hashtags --

route({ method: 'get', path: '/hashtags', summary: 'Browse hashtags', permission: 'hashtags.manage', query: adminListQuery, handler: ({ query }) => listHashtags(query) });

route({
  method: 'patch',
  path: '/hashtags/:id',
  summary: 'Block or unblock a hashtag (blocked tags never trend or appear in search)',
  permission: 'hashtags.manage',
  params: idParams,
  body: adminHashtagSchema,
  handler: async ({ params, body, userId, meta }) => {
    const updated = await deps.prisma.hashtag.updateMany({ where: { id: params.id }, data: { isBlocked: body.isBlocked } });
    if (updated.count !== 1) throw Errors.notFound('Hashtag');
    await invalidateTrendingHashtags();
    await audit({ actorType: 'ADMIN', actorId: userId, action: body.isBlocked ? 'admin.hashtag.block' : 'admin.hashtag.unblock', entityType: 'HASHTAG', entityId: params.id, meta });
    return { isBlocked: body.isBlocked };
  },
});

// ------------------------------------------------------------------ system --

route({ method: 'get', path: '/system/health', summary: 'Dependency health and queue depths', permission: 'system.health', handler: () => getSystemHealth() });

route({
  method: 'get',
  path: '/audit-logs',
  summary: 'Audit trail of privileged and security-relevant actions',
  permission: 'audit.view',
  query: adminListQuery.extend({ action: z.string().max(60).optional() }),
  handler: ({ query }) => listAuditLogs(query),
});

route({ method: 'get', path: '/config', summary: 'Runtime configuration', permission: 'config.view', handler: () => listConfig() });

route({
  method: 'put',
  path: '/config/:key',
  summary: 'Change a runtime configuration value',
  permission: 'config.edit',
  params: z.object({ key: z.string().max(60) }),
  body: adminConfigSchema,
  handler: async ({ params, body, userId, meta }) => {
    const entry = await setConfig(params.key, body.value, userId);
    await audit({ actorType: 'ADMIN', actorId: userId, action: 'admin.config.update', entityType: 'CONFIG', entityId: params.key, metadata: { value: body.value }, meta });
    return entry;
  },
});

// ------------------------------------------------------------------- staff --

route({ method: 'get', path: '/staff', summary: 'Staff members and their roles', permission: 'staff.manage', handler: () => listStaff() });

route({
  method: 'post',
  path: '/staff',
  summary: 'Grant a staff role to an account',
  permission: 'staff.manage',
  body: adminStaffSchema,
  status: 201,
  handler: (ctx) => addStaff(staffOf(ctx), ctx.body.username, ctx.body.role, ctx.meta),
});

route({
  method: 'patch',
  path: '/staff/:id',
  summary: 'Change a staff member’s role, or deactivate them',
  permission: 'staff.manage',
  params: idParams,
  body: adminStaffUpdateSchema,
  handler: (ctx) => updateStaff(staffOf(ctx), ctx.params.id, ctx.body, ctx.meta),
});

export const adminRouter = router;
