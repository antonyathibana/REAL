import { casesQuery, createReportSchema, cursorQuery, decideCaseSchema, moderationRuleSchema, moderationRuleUpdateSchema } from '@app/types';
import { createModuleRouter, idParams, type RouteContext } from '../../core/http';
import {
  assignCase,
  createReport,
  createRule,
  decideCase,
  deleteRule,
  getCase,
  listActions,
  listCases,
  listMyReports,
  listRules,
  updateRule,
} from './moderation.service';

/** The acting staff member. Only valid on routes declared with `permission`. */
export function staffOf(ctx: Pick<RouteContext<unknown, unknown, unknown>, 'admin' | 'userId'>) {
  return { ...ctx.admin!, userId: ctx.userId };
}

// ----------------------------------------------------------------- reports --

const reports = createModuleRouter('reports', '/reports');

reports.route({
  method: 'post',
  path: '',
  summary: 'Report a post, comment, account, message, video or profile',
  description: 'Each person can report a given item once. The report joins the moderation queue.',
  rateLimit: 'report',
  body: createReportSchema,
  status: 201,
  handler: ({ userId, body, meta }) => createReport(userId, body, meta),
});

reports.route({
  method: 'get',
  path: '/mine',
  summary: 'Reports you have filed and their status',
  query: cursorQuery,
  handler: ({ userId, query }) => listMyReports(userId, query),
});

// -------------------------------------------------------------- moderation --
// Every route below requires a staff permission, checked against the database.

const moderation = createModuleRouter('moderation', '/moderation');

moderation.route({
  method: 'get',
  path: '/cases',
  summary: 'Moderation queue (highest priority first)',
  permission: 'moderation.review',
  query: casesQuery,
  handler: (ctx) => listCases(staffOf(ctx), ctx.query),
});

moderation.route({
  method: 'get',
  path: '/cases/:id',
  summary: 'One case with its reports, automated flags and action history',
  permission: 'moderation.review',
  params: idParams,
  handler: ({ params }) => getCase(params.id),
});

moderation.route({
  method: 'post',
  path: '/cases/:id/assign',
  summary: 'Take a case for review',
  permission: 'moderation.review',
  params: idParams,
  handler: (ctx) => assignCase(staffOf(ctx), ctx.params.id, ctx.meta),
});

moderation.route({
  method: 'post',
  path: '/cases/:id/decide',
  summary: 'Record a decision and apply enforcement actions',
  description:
    'Actions: WARNING, CONTENT_REMOVAL, COMMENT_RESTRICTION, ACCOUNT_RESTRICTION, TEMPORARY_SUSPENSION, ' +
    'PERMANENT_SUSPENSION, USER_BAN. The decision, its effects and the audit entry commit atomically.',
  permission: 'moderation.review',
  params: idParams,
  body: decideCaseSchema,
  handler: (ctx) => decideCase(staffOf(ctx), ctx.params.id, ctx.body, ctx.meta),
});

moderation.route({
  method: 'get',
  path: '/actions',
  summary: 'History of enforcement actions',
  permission: 'moderation.review',
  query: cursorQuery,
  handler: ({ query }) => listActions(query),
});

moderation.route({
  method: 'get',
  path: '/rules',
  summary: 'Automated moderation rules',
  permission: 'moderation.review',
  handler: () => listRules(),
});

moderation.route({
  method: 'post',
  path: '/rules',
  summary: 'Create an automated moderation rule',
  permission: 'moderation.rules',
  body: moderationRuleSchema,
  status: 201,
  handler: (ctx) => createRule(staffOf(ctx), ctx.body, ctx.meta),
});

moderation.route({
  method: 'patch',
  path: '/rules/:id',
  summary: 'Change or disable a moderation rule',
  permission: 'moderation.rules',
  params: idParams,
  body: moderationRuleUpdateSchema,
  handler: (ctx) => updateRule(staffOf(ctx), ctx.params.id, ctx.body, ctx.meta),
});

moderation.route({
  method: 'delete',
  path: '/rules/:id',
  summary: 'Delete a moderation rule',
  permission: 'moderation.rules',
  params: idParams,
  handler: async (ctx) => {
    await deleteRule(staffOf(ctx), ctx.params.id, ctx.meta);
    return { deleted: true };
  },
});

export const reportsRouter = reports.router;
export const moderationRouter = moderation.router;
