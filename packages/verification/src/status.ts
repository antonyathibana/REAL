import type { VerificationStatus, VerificationType } from '@app/types';
import type { ProviderOutcome } from './provider';

/**
 * Pure status logic for a verification track, kept free of I/O so it can be
 * unit-tested exhaustively.
 */

export interface TrackSnapshot {
  status: VerificationStatus;
  expiresAt: Date | null;
}

/** Statuses from which a user may begin (or restart) a verification. */
const STARTABLE: ReadonlySet<VerificationStatus> = new Set(['NOT_STARTED', 'FAILED', 'EXPIRED', 'RETRY_REQUIRED']);

export function canStartVerification(status: VerificationStatus): boolean {
  return STARTABLE.has(status);
}

/** A VERIFIED record whose expiry has passed is reported as EXPIRED. */
export function effectiveStatus(snapshot: TrackSnapshot | null, now = new Date()): VerificationStatus {
  if (!snapshot) return 'NOT_STARTED';
  if (snapshot.status === 'VERIFIED' && snapshot.expiresAt && snapshot.expiresAt <= now) return 'EXPIRED';
  return snapshot.status;
}

/** Whether the public badge should be shown for this track right now. */
export function isBadgeActive(snapshot: TrackSnapshot | null, now = new Date()): boolean {
  return effectiveStatus(snapshot, now) === 'VERIFIED';
}

export type OutcomeTransition =
  | { next: 'PENDING' }
  | { next: 'VERIFIED' }
  | { next: 'FAILED' | 'RETRY_REQUIRED' | 'EXPIRED'; failureCode: string };

/** Map a provider outcome onto our user-facing status. */
export function transitionFor(outcome: ProviderOutcome): OutcomeTransition {
  switch (outcome.status) {
    case 'PENDING':
      return { next: 'PENDING' };
    case 'VERIFIED':
      return { next: 'VERIFIED' };
    case 'FAILED':
      return { next: outcome.retryable ? 'RETRY_REQUIRED' : 'FAILED', failureCode: outcome.failureCode };
    case 'CANCELLED':
      return { next: 'RETRY_REQUIRED', failureCode: 'CANCELLED_BY_USER' };
    case 'EXPIRED':
      return { next: 'EXPIRED', failureCode: 'SESSION_EXPIRED' };
  }
}

const TRACK_LABEL: Record<VerificationType, string> = {
  IDENTITY: 'identity verification',
  BUSINESS: 'business verification',
  CREATOR: 'creator verification',
};

const FAILURE_MESSAGES: Record<string, string> = {
  DUPLICATE_IDENTITY:
    'This identity has already been used to verify another account. Each person can verify one personal account.',
  CANCELLED_BY_USER: 'You cancelled before finishing. You can start again whenever you are ready.',
  SESSION_EXPIRED: 'The verification session timed out. Please start again.',
  PROVIDER_UNAVAILABLE: 'The verification service is temporarily unavailable. Please try again later.',
  REJECTED_BY_REVIEW: 'Your application was reviewed and not approved.',
};

/** User-facing guidance. Never includes provider references or KYC details. */
export function statusMessage(type: VerificationType, status: VerificationStatus, failureCode?: string | null): string {
  const label = TRACK_LABEL[type];
  switch (status) {
    case 'NOT_STARTED':
      return type === 'IDENTITY'
        ? 'Verify your identity to earn the Verified Identity badge.'
        : `You have not applied for ${label}.`;
    case 'PENDING':
      return type === 'IDENTITY'
        ? 'Your verification is in progress. This usually takes a few minutes.'
        : `Your ${label} application is being reviewed.`;
    case 'VERIFIED':
      return type === 'IDENTITY' ? 'Your identity is verified.' : `Your ${label} is approved.`;
    case 'EXPIRED':
      return (failureCode && FAILURE_MESSAGES[failureCode]) || `Your ${label} has expired. Please verify again.`;
    case 'RETRY_REQUIRED':
      return (failureCode && FAILURE_MESSAGES[failureCode]) || 'We could not complete verification. Please try again.';
    case 'FAILED':
      return (failureCode && FAILURE_MESSAGES[failureCode]) || `Your ${label} was not successful.`;
  }
}
