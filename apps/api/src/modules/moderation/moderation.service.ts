import type { z } from 'zod';
import { Prisma, isUniqueViolation, type AdminRole, type ModerationActionType } from '@app/database';
import {
  EnforcementError,
  STRIKE_ACTIONS,
  RuleConfigError,
  planEnforcement,
  validateRuleConfig,
  type EnforcementStep,
} from '@app/moderation';
import type {
  CreateReportInput,
  ModerationActionView,
  ModerationCaseView,
  ModerationRuleView,
  Page,
  ReportView,
  RuleHitView,
  SuspensionView,
  decideCaseSchema,
  moderationRuleSchema,
} from '@app/types';
import { audit, enqueueSafely, track } from '../../core/audit';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';
import type { RequestMeta } from '../../core/http';
import { decodeKeyset, encodeKeyset, toPage } from '../../core/pagination';
import { clearRestrictionCache, toUserSummary, userSummarySelect } from '../../core/users';
import { revokeAllSessions } from '../auth/sessions';
import { notify } from '../notifications/notify';
import { recomputeCase, resolveTarget, setTargetContentStatus, upsertOpenCase } from './cases';
import { invalidateRuleEngine } from './screening';

type Tx = Prisma.TransactionClient;
type DecideCaseData = z.output<typeof decideCaseSchema>;
type RuleData = z.output<typeof moderationRuleSchema>;

interface Staff {
  /** admin_users.id */
  id: string;
  role: AdminRole;
  /** users.id of the staff member */
  userId: string;
}

// ----------------------------------------------------------------- reports --

/**
 * User report -> moderation queue. The report joins (or opens) the case for
 * its target, the case is re-prioritised, and automated checks are queued.
 */
export async function createReport(reporterId: string, input: CreateReportInput, meta: RequestMeta): Promise<ReportView> {
  const target = await resolveTarget(input.targetType, input.targetId, reporterId);
  if (target.targetUserId === reporterId) throw Errors.badRequest('You cannot report your own content.');

  const { id: caseId } = await upsertOpenCase(target, 'USER_REPORT');
  let report;
  try {
    report = await deps.prisma.report.create({
      data: {
        reporterId,
        targetType: input.targetType,
        targetId: input.targetId,
        targetUserId: target.targetUserId,
        reason: input.reason,
        details: input.details ?? null,
        caseId,
      },
    });
  } catch (err) {
    // One report per person per target: duplicates cannot inflate the count.
    if (isUniqueViolation(err)) throw Errors.conflict('You have already reported this.');
    throw err;
  }
  await recomputeCase(caseId);
  enqueueSafely(
    deps.jobs.enqueue('moderation', 'check', { kind: kindOf(input.targetType), id: input.targetId }, { jobId: `check:${caseId}:${report.id}` }),
    'moderation.check',
  );
  await audit({
    actorType: 'USER',
    actorId: reporterId,
    action: 'report.created',
    entityType: input.targetType,
    entityId: input.targetId,
    metadata: { reason: input.reason, caseId },
    meta,
  });
  track('report_created', reporterId, { targetType: input.targetType });
  return toReportView(report);
}

function kindOf(targetType: CreateReportInput['targetType']): 'POST' | 'COMMENT' | 'MESSAGE' | 'PROFILE' {
  if (targetType === 'POST' || targetType === 'VIDEO') return 'POST';
  if (targetType === 'COMMENT') return 'COMMENT';
  if (targetType === 'MESSAGE') return 'MESSAGE';
  return 'PROFILE';
}

type ReportRow = Prisma.ReportGetPayload<{ include: { reporter: { select: typeof userSummarySelect } } }> | Prisma.ReportGetPayload<object>;

function toReportView(row: ReportRow): ReportView {
  const reporter = 'reporter' in row && row.reporter ? toUserSummary(row.reporter) : undefined;
  return {
    id: row.id,
    targetType: row.targetType,
    targetId: row.targetId,
    reason: row.reason,
    details: row.details,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    ...(reporter ? { reporter } : {}),
  };
}

export async function listMyReports(userId: string, query: { cursor?: string; limit: number }): Promise<Page<ReportView>> {
  const cursor = decodeKeyset(query.cursor);
  const rows = await deps.prisma.report.findMany({
    where: {
      reporterId: userId,
      ...(cursor ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
  });
  return toPage(rows, query.limit, encodeKeyset, toReportView);
}

// ------------------------------------------------------------------- cases --

const caseSelect = {
  id: true,
  targetType: true,
  targetId: true,
  targetUserId: true,
  source: true,
  status: true,
  priority: true,
  reportCount: true,
  autoScore: true,
  autoFlags: true,
  snapshot: true,
  decision: true,
  decisionReason: true,
  decidedAt: true,
  createdAt: true,
  targetUser: { select: userSummarySelect },
  assignedTo: { select: { user: { select: userSummarySelect } } },
} satisfies Prisma.ModerationCaseSelect;

type CaseRow = Prisma.ModerationCaseGetPayload<{ select: typeof caseSelect }>;

function toCaseView(row: CaseRow): ModerationCaseView {
  return {
    id: row.id,
    targetType: row.targetType,
    targetId: row.targetId,
    targetUser: row.targetUser ? toUserSummary(row.targetUser) : null,
    source: row.source,
    status: row.status,
    priority: row.priority,
    reportCount: row.reportCount,
    autoScore: row.autoScore,
    autoFlags: (row.autoFlags ?? []) as unknown as RuleHitView[],
    snapshot: (row.snapshot ?? {}) as Record<string, unknown>,
    assignedTo: row.assignedTo ? toUserSummary(row.assignedTo.user) : null,
    decision: row.decision,
    decisionReason: row.decisionReason,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function countStrikes(userId: string): Promise<number> {
  return deps.prisma.moderationAction.count({
    where: {
      targetUserId: userId,
      type: { in: STRIKE_ACTIONS as ModerationActionType[] },
      createdAt: { gte: new Date(Date.now() - 90 * 86_400_000) },
    },
  });
}

/** The review queue: highest priority first, oldest first within a priority. */
export async function listCases(
  staff: Staff,
  query: { cursor?: string; limit: number; status: 'QUEUED' | 'IN_REVIEW' | 'RESOLVED' | 'DISMISSED' | 'OPEN'; mine?: boolean },
): Promise<Page<ModerationCaseView>> {
  const offset = query.cursor ? Number(Buffer.from(query.cursor, 'base64url').toString('utf8')) : 0;
  if (!Number.isInteger(offset) || offset < 0 || offset > 100_000) throw Errors.badRequest('Invalid pagination cursor.');
  const open = query.status === 'OPEN';
  const rows = await deps.prisma.moderationCase.findMany({
    where: {
      status: query.status === 'OPEN' ? { in: ['QUEUED', 'IN_REVIEW'] } : query.status,
      ...(query.mine ? { assignedToId: staff.id } : {}),
    },
    orderBy: open ? [{ priority: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }] : [{ decidedAt: 'desc' }, { id: 'desc' }],
    skip: offset,
    take: query.limit + 1,
    select: caseSelect,
  });
  const hasMore = rows.length > query.limit;
  return {
    items: rows.slice(0, query.limit).map(toCaseView),
    nextCursor: hasMore ? Buffer.from(String(offset + query.limit)).toString('base64url') : null,
  };
}

const actionSelect = {
  id: true,
  type: true,
  reason: true,
  expiresAt: true,
  caseId: true,
  createdAt: true,
  performedBy: { select: { user: { select: userSummarySelect } } },
  targetUser: { select: userSummarySelect },
} satisfies Prisma.ModerationActionSelect;

type ActionRow = Prisma.ModerationActionGetPayload<{ select: typeof actionSelect }>;

function toActionView(row: ActionRow): ModerationActionView {
  return {
    id: row.id,
    type: row.type,
    reason: row.reason,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    performedBy: row.performedBy ? toUserSummary(row.performedBy.user) : null,
    targetUser: row.targetUser ? toUserSummary(row.targetUser) : null,
    caseId: row.caseId,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function getCase(caseId: string): Promise<ModerationCaseView> {
  const row = await deps.prisma.moderationCase.findUnique({ where: { id: caseId }, select: caseSelect });
  if (!row) throw Errors.notFound('Case');
  const [reports, actions, priorStrikes] = await Promise.all([
    deps.prisma.report.findMany({
      where: { caseId },
      orderBy: { createdAt: 'asc' },
      take: 100,
      include: { reporter: { select: userSummarySelect } },
    }),
    deps.prisma.moderationAction.findMany({ where: { caseId }, orderBy: { createdAt: 'asc' }, select: actionSelect }),
    row.targetUserId ? countStrikes(row.targetUserId) : Promise.resolve(0),
  ]);
  return { ...toCaseView(row), reports: reports.map(toReportView), actions: actions.map(toActionView), priorStrikes };
}

export async function assignCase(staff: Staff, caseId: string, meta: RequestMeta): Promise<ModerationCaseView> {
  const updated = await deps.prisma.moderationCase.updateMany({
    where: { id: caseId, status: { in: ['QUEUED', 'IN_REVIEW'] } },
    data: { assignedToId: staff.id, status: 'IN_REVIEW' },
  });
  if (updated.count !== 1) throw Errors.conflict('This case is closed or does not exist.');
  await deps.prisma.report.updateMany({ where: { caseId, status: 'OPEN' }, data: { status: 'IN_REVIEW' } });
  await audit({ actorType: 'ADMIN', actorId: staff.userId, action: 'moderation.case.assign', entityType: 'CASE', entityId: caseId, meta });
  return getCase(caseId);
}

// ------------------------------------------------------------- enforcement --

const NOTICE: Record<EnforcementStep['kind'], string> = {
  WARN: 'You received a warning for breaking our community rules.',
  REMOVE_CONTENT: 'Your content was removed for breaking our community rules.',
  RESTRICT: 'Some features on your account have been temporarily restricted.',
  SUSPEND: 'Your account has been suspended.',
};

/** Staff accounts can only be actioned by a super admin. */
async function assertCanActOn(staff: Staff, targetUserId: string): Promise<void> {
  if (targetUserId === staff.userId) throw Errors.forbidden('You cannot take moderation action against yourself.');
  const targetStaff = await deps.prisma.adminUser.findUnique({ where: { userId: targetUserId }, select: { isActive: true } });
  if (targetStaff?.isActive && staff.role !== 'SUPER_ADMIN') {
    throw Errors.forbidden('Only a super admin can take action against a staff account.');
  }
}

interface AppliedEffects {
  suspendedUserId: string | null;
  restrictedUserId: string | null;
  notices: { userId: string; kind: EnforcementStep['kind']; expiresAt: Date | null }[];
}

async function applySteps(
  tx: Tx,
  steps: EnforcementStep[],
  ctx: { caseId: string | null; targetType?: CaseRow['targetType']; targetId?: string; targetUserId: string | null; staff: Staff; reason: string },
): Promise<AppliedEffects> {
  const effects: AppliedEffects = { suspendedUserId: null, restrictedUserId: null, notices: [] };

  for (const step of steps) {
    const expiresAt = 'days' in step && step.days ? new Date(Date.now() + step.days * 86_400_000) : null;
    const action = await tx.moderationAction.create({
      data: {
        caseId: ctx.caseId,
        targetUserId: ctx.targetUserId,
        type: step.actionType,
        reason: ctx.reason,
        performedById: ctx.staff.id,
        expiresAt,
        metadata: ctx.targetType ? { targetType: ctx.targetType, targetId: ctx.targetId } : {},
      },
      select: { id: true },
    });

    switch (step.kind) {
      case 'WARN':
        break;
      case 'REMOVE_CONTENT':
        if (ctx.targetType && ctx.targetId) await setTargetContentStatus(ctx.targetType, ctx.targetId, 'REMOVED', tx);
        break;
      case 'RESTRICT':
        await tx.userRestriction.create({
          data: { userId: ctx.targetUserId!, type: step.restriction, reason: ctx.reason, actionId: action.id, expiresAt },
        });
        effects.restrictedUserId = ctx.targetUserId;
        break;
      case 'SUSPEND':
        await tx.suspension.create({
          data: { userId: ctx.targetUserId!, type: step.suspension, reason: ctx.reason, actionId: action.id, endsAt: expiresAt },
        });
        await tx.user.update({
          where: { id: ctx.targetUserId! },
          data: { status: step.suspension === 'BAN' ? 'BANNED' : 'SUSPENDED' },
        });
        effects.suspendedUserId = ctx.targetUserId;
        break;
    }
    if (ctx.targetUserId) effects.notices.push({ userId: ctx.targetUserId, kind: step.kind, expiresAt });
  }
  return effects;
}

async function afterEnforcement(effects: AppliedEffects, caseId: string | null): Promise<void> {
  if (effects.restrictedUserId) await clearRestrictionCache(effects.restrictedUserId);
  // A suspended account is signed out everywhere, immediately.
  if (effects.suspendedUserId) await revokeAllSessions(effects.suspendedUserId, 'ACCOUNT_SUSPENDED');
  for (const notice of effects.notices) {
    await notify({
      type: 'MODERATION',
      recipientId: notice.userId,
      entityType: caseId ? 'CASE' : undefined,
      entityId: caseId,
      data: { message: NOTICE[notice.kind], action: notice.kind, expiresAt: notice.expiresAt?.toISOString() ?? null },
    });
  }
  // A suspended account is signed out and cannot read its in-app notices, so
  // it is also told by email (to a confirmed address only).
  if (effects.suspendedUserId) {
    const user = await deps.prisma.user.findUnique({ where: { id: effects.suspendedUserId }, select: { email: true, emailVerifiedAt: true } });
    const until = effects.notices.find((n) => n.kind === 'SUSPEND')?.expiresAt;
    if (user?.email && user.emailVerifiedAt) {
      enqueueSafely(
        deps.jobs.enqueue('email', 'send', {
          to: user.email,
          template: 'moderation-notice',
          params: {
            message: until
              ? `Your account has been suspended until ${until.toISOString().slice(0, 10)} for breaking our community rules. You will be able to sign in again after that date.`
              : 'Your account has been suspended for breaking our community rules and can no longer be used.',
          },
        }),
        'email.moderation-notice',
      );
    }
  }
}

/**
 * Human review -> decision -> action -> audit log.
 *
 * Everything the decision changes (case, reports, content, restrictions,
 * suspension, audit entry) commits in one transaction; notifications and
 * session revocation follow once it has committed.
 */
export async function decideCase(staff: Staff, caseId: string, input: DecideCaseData, meta: RequestMeta): Promise<ModerationCaseView> {
  const current = await deps.prisma.moderationCase.findUnique({
    where: { id: caseId },
    select: { id: true, status: true, targetType: true, targetId: true, targetUserId: true },
  });
  if (!current) throw Errors.notFound('Case');
  if (current.status === 'RESOLVED' || current.status === 'DISMISSED') throw Errors.conflict('This case has already been decided.');

  const hasContent = current.targetType !== 'ACCOUNT';
  let steps: EnforcementStep[] = [];
  if (input.decision === 'VIOLATION') {
    try {
      steps = planEnforcement(input.actions, { hasContent, hasUser: current.targetUserId !== null });
    } catch (err) {
      if (err instanceof EnforcementError) throw Errors.field('actions', err.message);
      throw err;
    }
    if (current.targetUserId && steps.some((s) => s.kind !== 'REMOVE_CONTENT')) await assertCanActOn(staff, current.targetUserId);
  }

  const violation = input.decision === 'VIOLATION';
  const effects = await deps.prisma.$transaction(async (tx) => {
    // Compare-and-set on status: two reviewers cannot both decide a case.
    const claimed = await tx.moderationCase.updateMany({
      where: { id: caseId, status: { in: ['QUEUED', 'IN_REVIEW'] } },
      data: {
        status: violation ? 'RESOLVED' : 'DISMISSED',
        decision: input.decision,
        decisionReason: input.reason,
        decidedById: staff.id,
        decidedAt: new Date(),
        openKey: null,
      },
    });
    if (claimed.count !== 1) throw Errors.conflict('This case has already been decided.');
    await tx.report.updateMany({ where: { caseId }, data: { status: violation ? 'RESOLVED' : 'DISMISSED' } });

    let applied: AppliedEffects = { suspendedUserId: null, restrictedUserId: null, notices: [] };
    if (violation) {
      applied = await applySteps(tx, steps, {
        caseId,
        targetType: current.targetType,
        targetId: current.targetId,
        targetUserId: current.targetUserId,
        staff,
        reason: input.reason,
      });
      // Content that was auto-held but is not being removed goes back up.
      if (!steps.some((s) => s.kind === 'REMOVE_CONTENT')) {
        await restoreIfHeld(tx, current.targetType, current.targetId);
      }
    } else {
      const restored = await restoreIfHeld(tx, current.targetType, current.targetId);
      await tx.moderationAction.create({
        data: {
          caseId,
          targetUserId: current.targetUserId,
          type: restored ? 'CONTENT_RESTORED' : 'NO_ACTION',
          reason: input.reason,
          performedById: staff.id,
        },
      });
    }

    await audit(
      {
        actorType: 'ADMIN',
        actorId: staff.userId,
        action: 'moderation.case.decide',
        entityType: 'CASE',
        entityId: caseId,
        metadata: { decision: input.decision, actions: steps.map((s) => s.actionType), reason: input.reason },
        meta,
      },
      tx,
    );
    return applied;
  });

  await afterEnforcement(effects, caseId);

  // Close the loop with the people who reported it.
  const reporters = await deps.prisma.report.findMany({ where: { caseId, reporterId: { not: null } }, select: { reporterId: true }, take: 50 });
  for (const r of reporters) {
    await notify({
      type: 'SYSTEM',
      recipientId: r.reporterId!,
      entityType: 'CASE',
      entityId: caseId,
      data: {
        message: violation
          ? 'Thanks for your report. We reviewed it and took action.'
          : 'Thanks for your report. We reviewed it and found it does not break our rules.',
      },
    });
  }
  return getCase(caseId);
}

async function restoreIfHeld(tx: Tx, targetType: CaseRow['targetType'], targetId: string): Promise<boolean> {
  if (targetType === 'POST' || targetType === 'VIDEO') {
    return (await tx.post.updateMany({ where: { id: targetId, status: 'HELD' }, data: { status: 'ACTIVE' } })).count > 0;
  }
  if (targetType === 'COMMENT') {
    return (await tx.comment.updateMany({ where: { id: targetId, status: 'HELD' }, data: { status: 'ACTIVE' } })).count > 0;
  }
  return false;
}

export async function listActions(query: { cursor?: string; limit: number }): Promise<Page<ModerationActionView>> {
  const cursor = decodeKeyset(query.cursor);
  const rows = await deps.prisma.moderationAction.findMany({
    where: cursor ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] } : {},
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    select: actionSelect,
  });
  return toPage(rows, query.limit, encodeKeyset, toActionView);
}

// ------------------------------------------------------------- suspensions --

const suspensionSelect = {
  id: true,
  type: true,
  reason: true,
  startsAt: true,
  endsAt: true,
  liftedAt: true,
  createdAt: true,
  user: { select: userSummarySelect },
} satisfies Prisma.SuspensionSelect;

type SuspensionRow = Prisma.SuspensionGetPayload<{ select: typeof suspensionSelect }>;

function toSuspensionView(row: SuspensionRow): SuspensionView {
  const now = new Date();
  return {
    id: row.id,
    user: toUserSummary(row.user),
    type: row.type,
    reason: row.reason,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt?.toISOString() ?? null,
    liftedAt: row.liftedAt?.toISOString() ?? null,
    active: row.liftedAt === null && (row.endsAt === null || row.endsAt > now),
  };
}

export async function listSuspensions(query: { cursor?: string; limit: number; status?: string }): Promise<Page<SuspensionView>> {
  const cursor = decodeKeyset(query.cursor);
  const now = new Date();
  const rows = await deps.prisma.suspension.findMany({
    where: {
      ...(query.status === 'active' ? { liftedAt: null, OR: [{ endsAt: null }, { endsAt: { gt: now } }] } : {}),
      ...(cursor ? { AND: [{ OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] }] } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    select: suspensionSelect,
  });
  return toPage(rows, query.limit, encodeKeyset, toSuspensionView);
}

/** Suspend or ban an account directly from the admin user screen (no case). */
export async function suspendUser(
  staff: Staff,
  userId: string,
  input: { type: 'TEMPORARY' | 'PERMANENT' | 'BAN'; reason: string; durationDays?: number },
  meta: RequestMeta,
): Promise<void> {
  const user = await deps.prisma.user.findFirst({ where: { id: userId, deletedAt: null }, select: { id: true, status: true } });
  if (!user) throw Errors.notFound('Account');
  if (user.status === 'SUSPENDED' || user.status === 'BANNED') throw Errors.conflict('This account is already suspended.');
  if (input.type === 'TEMPORARY' && !input.durationDays) throw Errors.field('durationDays', 'A temporary suspension needs a duration.');
  await assertCanActOn(staff, userId);

  const step: EnforcementStep =
    input.type === 'TEMPORARY'
      ? { kind: 'SUSPEND', actionType: 'TEMPORARY_SUSPENSION', suspension: 'TEMPORARY', days: input.durationDays! }
      : input.type === 'PERMANENT'
        ? { kind: 'SUSPEND', actionType: 'PERMANENT_SUSPENSION', suspension: 'PERMANENT', days: null }
        : { kind: 'SUSPEND', actionType: 'USER_BAN', suspension: 'BAN', days: null };

  const effects = await deps.prisma.$transaction(async (tx) => {
    const applied = await applySteps(tx, [step], { caseId: null, targetUserId: userId, staff, reason: input.reason });
    await audit(
      { actorType: 'ADMIN', actorId: staff.userId, action: 'admin.user.suspend', entityType: 'USER', entityId: userId, metadata: { type: input.type, reason: input.reason, durationDays: input.durationDays ?? null }, meta },
      tx,
    );
    return applied;
  });
  await afterEnforcement(effects, null);
}

export async function liftSuspension(staff: Staff, suspensionId: string, reason: string, meta: RequestMeta): Promise<void> {
  const suspension = await deps.prisma.suspension.findUnique({ where: { id: suspensionId }, select: { id: true, userId: true, liftedAt: true } });
  if (!suspension) throw Errors.notFound('Suspension');
  if (suspension.liftedAt) throw Errors.conflict('This suspension has already been lifted.');

  await deps.prisma.$transaction(async (tx) => {
    await tx.suspension.update({ where: { id: suspensionId }, data: { liftedAt: new Date(), liftedById: staff.id } });
    const remaining = await tx.suspension.count({
      where: { userId: suspension.userId, liftedAt: null, OR: [{ endsAt: null }, { endsAt: { gt: new Date() } }] },
    });
    if (remaining === 0) {
      await tx.user.updateMany({ where: { id: suspension.userId, status: { in: ['SUSPENDED', 'BANNED'] } }, data: { status: 'ACTIVE' } });
    }
    await tx.moderationAction.create({
      data: { targetUserId: suspension.userId, type: 'SUSPENSION_LIFTED', reason, performedById: staff.id },
    });
    await audit(
      { actorType: 'ADMIN', actorId: staff.userId, action: 'admin.suspension.lift', entityType: 'USER', entityId: suspension.userId, metadata: { suspensionId, reason }, meta },
      tx,
    );
  });
  await notify({ type: 'MODERATION', recipientId: suspension.userId, data: { message: 'Your account suspension has been lifted.', action: 'LIFTED' } });
}

// ------------------------------------------------------------------- rules --

function toRuleView(row: Prisma.ModerationRuleGetPayload<object>): ModerationRuleView {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    type: row.type,
    config: (row.config ?? {}) as Record<string, unknown>,
    action: row.action,
    severity: row.severity,
    appliesTo: row.appliesTo,
    enabled: row.enabled,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listRules(): Promise<ModerationRuleView[]> {
  const rows = await deps.prisma.moderationRule.findMany({ orderBy: [{ enabled: 'desc' }, { severity: 'desc' }, { name: 'asc' }] });
  return rows.map(toRuleView);
}

function checkedConfig(type: RuleData['type'], config: Record<string, unknown>): Prisma.InputJsonValue {
  try {
    return validateRuleConfig(type, config) as Prisma.InputJsonValue;
  } catch (err) {
    if (err instanceof RuleConfigError) throw Errors.field('config', err.message);
    throw err;
  }
}

export async function createRule(staff: Staff, input: RuleData, meta: RequestMeta): Promise<ModerationRuleView> {
  try {
    const row = await deps.prisma.moderationRule.create({ data: { ...input, config: checkedConfig(input.type, input.config) } });
    invalidateRuleEngine();
    await audit({ actorType: 'ADMIN', actorId: staff.userId, action: 'moderation.rule.create', entityType: 'RULE', entityId: row.id, metadata: { name: row.name, type: row.type }, meta });
    return toRuleView(row);
  } catch (err) {
    if (isUniqueViolation(err)) throw Errors.conflict('A rule with that name already exists.', { name: ['Already used.'] });
    throw err;
  }
}

export async function updateRule(staff: Staff, ruleId: string, input: Partial<RuleData>, meta: RequestMeta): Promise<ModerationRuleView> {
  const existing = await deps.prisma.moderationRule.findUnique({ where: { id: ruleId } });
  if (!existing) throw Errors.notFound('Rule');
  const type = input.type ?? existing.type;
  const config =
    input.config !== undefined || input.type !== undefined
      ? checkedConfig(type, (input.config ?? existing.config ?? {}) as Record<string, unknown>)
      : undefined;
  try {
    const { config: _unvalidated, ...fields } = input;
    const row = await deps.prisma.moderationRule.update({ where: { id: ruleId }, data: { ...fields, ...(config !== undefined ? { config } : {}) } });
    invalidateRuleEngine();
    await audit({ actorType: 'ADMIN', actorId: staff.userId, action: 'moderation.rule.update', entityType: 'RULE', entityId: ruleId, metadata: { changed: Object.keys(input) }, meta });
    return toRuleView(row);
  } catch (err) {
    if (isUniqueViolation(err)) throw Errors.conflict('A rule with that name already exists.', { name: ['Already used.'] });
    throw err;
  }
}

export async function deleteRule(staff: Staff, ruleId: string, meta: RequestMeta): Promise<void> {
  const removed = await deps.prisma.moderationRule.deleteMany({ where: { id: ruleId } });
  if (removed.count !== 1) throw Errors.notFound('Rule');
  invalidateRuleEngine();
  await audit({ actorType: 'ADMIN', actorId: staff.userId, action: 'moderation.rule.delete', entityType: 'RULE', entityId: ruleId, meta });
}

/** Staff removal / restoration of a single post or comment outside a case. */
export async function setContentStatusByStaff(
  staff: Staff,
  targetType: 'POST' | 'COMMENT',
  targetId: string,
  status: 'ACTIVE' | 'REMOVED',
  reason: string,
  meta: RequestMeta,
): Promise<void> {
  const target = await resolveTarget(targetType, targetId, null);
  await deps.prisma.$transaction(async (tx) => {
    await setTargetContentStatus(targetType, targetId, status, tx);
    await tx.moderationAction.create({
      data: {
        targetUserId: target.targetUserId,
        type: status === 'REMOVED' ? 'CONTENT_REMOVAL' : 'CONTENT_RESTORED',
        reason,
        performedById: staff.id,
        metadata: { targetType, targetId },
      },
    });
    await audit(
      {
        actorType: 'ADMIN',
        actorId: staff.userId,
        action: status === 'REMOVED' ? 'admin.content.remove' : 'admin.content.restore',
        entityType: targetType,
        entityId: targetId,
        metadata: { reason },
        meta,
      },
      tx,
    );
  });
  if (status === 'REMOVED' && target.targetUserId) {
    await notify({ type: 'MODERATION', recipientId: target.targetUserId, data: { message: NOTICE.REMOVE_CONTENT, action: 'REMOVE_CONTENT' } });
  }
  enqueueSafely(
    deps.jobs.enqueue('search', 'index', { kind: targetType === 'POST' ? 'post' : 'comment', id: targetId, op: status === 'REMOVED' ? 'remove' : 'upsert' }),
    'search.index',
  );
}
