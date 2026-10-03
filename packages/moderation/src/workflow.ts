import { moderationConfig } from '@app/config/limits';
import type { EnforcementAction, ModerationActionType, ReportReason } from '@app/types';

/**
 * Pure decision logic for the moderation workflow:
 *
 *   User report -> Moderation queue -> Automated checks -> Human review
 *     -> Decision -> Action -> Audit log
 */

/** How urgently each report reason needs a human. */
export const REASON_SEVERITY: Record<ReportReason, number> = {
  VIOLENCE: 5,
  HATE: 5,
  SEXUAL_CONTENT: 4,
  HARASSMENT: 4,
  FRAUD: 4,
  IMPERSONATION: 3,
  MISINFORMATION: 3,
  COPYRIGHT: 2,
  SPAM: 2,
  OTHER: 1,
};

export interface PriorityInput {
  reasons: ReportReason[];
  /** Distinct reporters. */
  reportCount: number;
  /** 0..1 from the rule engine. */
  autoScore: number;
  /** Reach of the reported account: wider reach = more potential harm. */
  targetFollowers: number;
}

/**
 * Queue priority, 0..100. Higher is reviewed first. Driven by the worst
 * reason reported, how many people reported it, the automated score and reach.
 */
export function casePriority(input: PriorityInput): number {
  const worst = input.reasons.reduce((max, r) => Math.max(max, REASON_SEVERITY[r]), 0);
  const severity = (worst / 5) * 45;
  const volume = Math.min(1, Math.log2(1 + input.reportCount) / Math.log2(1 + 16)) * 25;
  const automated = Math.max(0, Math.min(1, input.autoScore)) * 20;
  const reach = Math.min(1, Math.log10(1 + input.targetFollowers) / 6) * 10;
  return Math.round(severity + volume + automated + reach);
}

/** Content with this many distinct reports is hidden until a human reviews it. */
export function shouldAutoHide(reportCount: number, autoVerdict: 'ALLOW' | 'FLAG' | 'HOLD' | 'REJECT'): boolean {
  if (autoVerdict === 'HOLD' || autoVerdict === 'REJECT') return true;
  return reportCount >= moderationConfig.autoHideAtReports;
}

export interface EnforcementRequest {
  type: EnforcementAction;
  durationDays?: number;
}

/** A concrete, validated effect to apply. */
export type EnforcementStep =
  | { kind: 'WARN'; actionType: 'WARNING' }
  | { kind: 'REMOVE_CONTENT'; actionType: 'CONTENT_REMOVAL' }
  | { kind: 'RESTRICT'; actionType: 'COMMENT_RESTRICTION' | 'ACCOUNT_RESTRICTION'; restriction: 'COMMENT' | 'ACCOUNT'; days: number }
  | {
      kind: 'SUSPEND';
      actionType: 'TEMPORARY_SUSPENSION' | 'PERMANENT_SUSPENSION' | 'USER_BAN';
      suspension: 'TEMPORARY' | 'PERMANENT' | 'BAN';
      days: number | null;
    };

export class EnforcementError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EnforcementError';
  }
}

/** Order effects so the least reversible happens last. */
const ORDER: Record<EnforcementStep['kind'], number> = { REMOVE_CONTENT: 0, WARN: 1, RESTRICT: 2, SUSPEND: 3 };

/**
 * Turn the reviewer's chosen actions into an ordered, validated plan.
 * Rejects contradictory combinations (e.g. two different suspensions).
 */
export function planEnforcement(
  requests: EnforcementRequest[],
  target: { hasContent: boolean; hasUser: boolean },
): EnforcementStep[] {
  const steps: EnforcementStep[] = [];
  for (const req of requests) {
    switch (req.type) {
      case 'WARNING':
        steps.push({ kind: 'WARN', actionType: 'WARNING' });
        break;
      case 'CONTENT_REMOVAL':
        if (!target.hasContent) throw new EnforcementError('This case has no content to remove');
        steps.push({ kind: 'REMOVE_CONTENT', actionType: 'CONTENT_REMOVAL' });
        break;
      case 'COMMENT_RESTRICTION':
      case 'ACCOUNT_RESTRICTION':
        steps.push({
          kind: 'RESTRICT',
          actionType: req.type,
          restriction: req.type === 'COMMENT_RESTRICTION' ? 'COMMENT' : 'ACCOUNT',
          days: req.durationDays ?? moderationConfig.defaultRestrictionDays,
        });
        break;
      case 'TEMPORARY_SUSPENSION':
        steps.push({
          kind: 'SUSPEND',
          actionType: 'TEMPORARY_SUSPENSION',
          suspension: 'TEMPORARY',
          days: req.durationDays ?? moderationConfig.defaultTempSuspensionDays,
        });
        break;
      case 'PERMANENT_SUSPENSION':
        steps.push({ kind: 'SUSPEND', actionType: 'PERMANENT_SUSPENSION', suspension: 'PERMANENT', days: null });
        break;
      case 'USER_BAN':
        steps.push({ kind: 'SUSPEND', actionType: 'USER_BAN', suspension: 'BAN', days: null });
        break;
    }
  }

  if (steps.some((s) => s.kind !== 'REMOVE_CONTENT') && !target.hasUser) {
    throw new EnforcementError('This case has no account to act against');
  }
  if (steps.filter((s) => s.kind === 'SUSPEND').length > 1) {
    throw new EnforcementError('Choose only one of: temporary suspension, permanent suspension, ban');
  }
  return steps.sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);
}

/** Action types that count as a strike against an account. */
export const STRIKE_ACTIONS: readonly ModerationActionType[] = [
  'WARNING',
  'CONTENT_REMOVAL',
  'COMMENT_RESTRICTION',
  'ACCOUNT_RESTRICTION',
  'TEMPORARY_SUSPENSION',
];

/** Advisory only: what a reviewer might consider given the user's history. */
export function suggestEscalation(priorStrikes: number): EnforcementAction | null {
  if (priorStrikes >= moderationConfig.strikesForSuspension + 2) return 'PERMANENT_SUSPENSION';
  if (priorStrikes >= moderationConfig.strikesForSuspension) return 'TEMPORARY_SUSPENSION';
  if (priorStrikes >= 1) return 'ACCOUNT_RESTRICTION';
  return null;
}
