import { moderationConfig } from '@app/config/limits';
import { Prisma, isUniqueViolation, type PrismaClient, type ReportTargetType } from '@app/database';
import type { ReportReason } from '@app/types';
import type { Evaluation } from './rules';
import { casePriority, shouldAutoHide } from './workflow';

/**
 * Persistence for moderation cases, shared by the API (which opens cases when
 * content is screened or reported) and the worker (which runs the automated
 * checks from the queue). One open case exists per target; reports and rule
 * hits both attach to it.
 */

export interface CaseTarget {
  targetType: ReportTargetType;
  targetId: string;
  /** Owner of the content, or the reported account itself. */
  targetUserId: string | null;
  /** What the content looked like when it was reported / flagged. */
  snapshot: Record<string, unknown>;
}

export const openKeyOf = (type: ReportTargetType, id: string) => `${type}:${id}`;

/** Find the open case for a target, or create one. Safe under concurrency. */
export async function upsertOpenCase(
  prisma: PrismaClient,
  target: CaseTarget,
  source: 'USER_REPORT' | 'AUTOMATED',
): Promise<{ id: string; created: boolean }> {
  const openKey = openKeyOf(target.targetType, target.targetId);
  const existing = await prisma.moderationCase.findUnique({ where: { openKey }, select: { id: true } });
  if (existing) return { id: existing.id, created: false };
  try {
    const created = await prisma.moderationCase.create({
      data: {
        targetType: target.targetType,
        targetId: target.targetId,
        targetUserId: target.targetUserId,
        source,
        snapshot: target.snapshot as Prisma.InputJsonValue,
        openKey,
      },
      select: { id: true },
    });
    return { id: created.id, created: true };
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const raced = await prisma.moderationCase.findUnique({ where: { openKey }, select: { id: true } });
    if (!raced) throw err;
    return { id: raced.id, created: false };
  }
}

/**
 * Recalculate a case's priority from everything attached to it, and apply the
 * automatic hold when thresholds are crossed (many distinct reports, or a
 * HOLD / REJECT rule hit). Held content is hidden until a human decides.
 */
export async function recomputeCase(
  prisma: PrismaClient,
  caseId: string,
  autoVerdict: Evaluation['verdict'] = 'ALLOW',
): Promise<void> {
  const current = await prisma.moderationCase.findUnique({
    where: { id: caseId },
    select: {
      targetType: true,
      targetId: true,
      targetUserId: true,
      autoScore: true,
      status: true,
      reports: { select: { reason: true } },
    },
  });
  if (!current || current.status === 'RESOLVED' || current.status === 'DISMISSED') return;

  const followers = current.targetUserId
    ? ((await prisma.userProfile.findUnique({ where: { userId: current.targetUserId }, select: { followersCount: true } }))
        ?.followersCount ?? 0)
    : 0;
  const reasons = current.reports.map((r) => r.reason as ReportReason);
  const reportCount = reasons.length;
  const escalation = reportCount >= moderationConfig.escalateAtReports ? 10 : 0;

  await prisma.moderationCase.update({
    where: { id: caseId },
    data: {
      reportCount,
      priority: Math.min(
        100,
        casePriority({ reasons, reportCount, autoScore: current.autoScore, targetFollowers: followers }) + escalation,
      ),
    },
  });

  if (shouldAutoHide(reportCount, autoVerdict)) {
    if (current.targetType === 'POST' || current.targetType === 'VIDEO') {
      await prisma.post.updateMany({ where: { id: current.targetId, status: 'ACTIVE' }, data: { status: 'HELD' } });
    } else if (current.targetType === 'COMMENT') {
      await prisma.comment.updateMany({ where: { id: current.targetId, status: 'ACTIVE' }, data: { status: 'HELD' } });
    }
  }
}

/** Attach automated rule hits to the target's case (creating it if needed). */
export async function recordAutomatedFlags(
  prisma: PrismaClient,
  target: CaseTarget,
  evaluation: Evaluation,
): Promise<string | null> {
  if (evaluation.hits.length === 0) return null;
  const { id } = await upsertOpenCase(prisma, target, 'AUTOMATED');
  await prisma.moderationCase.update({
    where: { id },
    data: {
      autoScore: evaluation.score,
      autoFlags: evaluation.hits as unknown as Prisma.InputJsonValue,
      autoCheckedAt: new Date(),
    },
  });
  await recomputeCase(prisma, id, evaluation.verdict);
  return id;
}

/** Stamp a case as checked even when no rule fired, so reviewers can tell. */
export async function markAutoChecked(prisma: PrismaClient, caseId: string, evaluation: Evaluation): Promise<void> {
  await prisma.moderationCase.updateMany({
    where: { id: caseId, status: { in: ['QUEUED', 'IN_REVIEW'] } },
    data: {
      autoScore: evaluation.score,
      autoFlags: evaluation.hits as unknown as Prisma.InputJsonValue,
      autoCheckedAt: new Date(),
    },
  });
  await recomputeCase(prisma, caseId, evaluation.verdict);
}
