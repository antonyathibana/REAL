import { hashToken, randomToken, safeEqual } from '@app/auth';
import { verificationConfig } from '@app/config';
import { isUniqueViolation, type Prisma, type VerificationType } from '@app/database';
import type { VerificationOverview, VerificationStartResult, VerificationTrackView } from '@app/types';
import {
  ProviderNotConfiguredError,
  canStartVerification,
  effectiveStatus,
  identityFingerprint,
  isMockProvider,
  redactSensitive,
  statusMessage,
  transitionFor,
  type MockOutcome,
  type MockPersona,
  type ProviderOutcome,
} from '@app/verification';
import { audit, enqueueSafely, track } from '../../core/audit';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';
import type { RequestMeta } from '../../core/http';
import { notify } from '../notifications/notify';
import { syncBadges } from './badges';

/**
 * Verification Service.
 *
 *   User -> Verification request -> Provider adapter -> KYC provider
 *        -> Verification result -> minimal metadata stored -> badge
 *
 * What this service stores about a verified identity: status, provider name,
 * the provider's opaque reference, method, timestamps and an HMAC fingerprint
 * for duplicate detection. It never receives, stores or logs an Aadhaar
 * number, OTP, document, biometric or any KYC attribute — those stay with the
 * provider.
 */

/** Minimum followers before a creator account may apply for creator verification. */
export const CREATOR_MIN_FOLLOWERS = 100;
/** Provider name recorded for tracks decided by staff review rather than a KYC provider. */
const MANUAL_PROVIDER = 'manual-review';

type AuditWriter = Prisma.TransactionClient | typeof deps.prisma;

async function writeAudit(
  db: AuditWriter,
  entry: {
    userId: string;
    attemptId?: string | null;
    type: VerificationType;
    action: string;
    actorType: 'USER' | 'SYSTEM' | 'ADMIN' | 'PROVIDER';
    actorId?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<string> {
  const row = await db.verificationAudit.create({
    data: {
      userId: entry.userId,
      attemptId: entry.attemptId ?? null,
      type: entry.type,
      action: entry.action,
      actorType: entry.actorType,
      actorId: entry.actorId ?? null,
      // Redacted on the way in: nothing identity-shaped can be persisted here.
      metadata: redactSensitive(entry.metadata ?? {}) as Prisma.InputJsonValue,
    },
    select: { id: true },
  });
  return row.id;
}

// ---------------------------------------------------------------- overview --

function toTrackView(
  type: VerificationType,
  row: { status: VerificationTrackView['status']; method: string | null; verifiedAt: Date | null; expiresAt: Date | null; failureCode: string | null } | null,
  eligible: boolean,
  ineligibleMessage?: string,
): VerificationTrackView {
  const status = effectiveStatus(row);
  const canStart = eligible && canStartVerification(status);
  return {
    type,
    status,
    method: status === 'VERIFIED' ? (row?.method ?? null) : null,
    verifiedAt: row?.verifiedAt?.toISOString() ?? null,
    expiresAt: row?.expiresAt?.toISOString() ?? null,
    failureCode: row?.failureCode ?? null,
    message: !eligible && status === 'NOT_STARTED' && ineligibleMessage ? ineligibleMessage : statusMessage(type, status, row?.failureCode),
    canStart,
  };
}

export async function getOverview(userId: string): Promise<VerificationOverview> {
  const user = await deps.prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      email: true,
      phone: true,
      emailVerifiedAt: true,
      phoneVerifiedAt: true,
      accountType: true,
      profile: { select: { followersCount: true } },
      verifications: { select: { type: true, status: true, method: true, verifiedAt: true, expiresAt: true, failureCode: true } },
    },
  });
  const row = (type: VerificationType) => user.verifications.find((v) => v.type === type) ?? null;
  const contactVerified = Boolean(user.emailVerifiedAt || user.phoneVerifiedAt);
  const identityVerified = effectiveStatus(row('IDENTITY')) === 'VERIFIED';
  const isBusiness = user.accountType === 'BUSINESS' || user.accountType === 'ORGANIZATION';
  const isCreator = user.accountType === 'CREATOR';
  const followers = user.profile?.followersCount ?? 0;
  const provider = deps.verification;
  // Business and creator applications normally build on a verified identity.
  // Where no identity provider is configured that step cannot be required;
  // a confirmed contact and the staff review are then the gate.
  const identityOk = provider.available ? identityVerified : contactVerified;
  const identityFirst = provider.available ? 'Verify your identity first.' : 'Verify your email address or mobile number first.';

  return {
    contact: {
      email: user.email,
      emailVerified: user.emailVerifiedAt !== null,
      phone: user.phone,
      phoneVerified: user.phoneVerifiedAt !== null,
    },
    identity: toTrackView(
      'IDENTITY',
      row('IDENTITY'),
      contactVerified && provider.available,
      provider.available ? 'Verify your email address or mobile number first.' : 'Identity verification is not available yet.',
    ),
    business: toTrackView(
      'BUSINESS',
      row('BUSINESS'),
      isBusiness && identityOk,
      !isBusiness
        ? 'Switch to a business or organisation account to apply.'
        : provider.available
          ? 'Verify your identity first; an accountable person must stand behind a business account.'
          : identityFirst,
    ),
    creator: toTrackView(
      'CREATOR',
      row('CREATOR'),
      isCreator && identityOk && followers >= CREATOR_MIN_FOLLOWERS,
      !isCreator
        ? 'Switch to a creator account to apply.'
        : !identityOk
          ? identityFirst
          : `Creator verification opens at ${CREATOR_MIN_FOLLOWERS} followers.`,
    ),
    provider: {
      name: provider.name,
      environment: provider.environment,
      developmentOnly: provider.available && provider.environment === 'development',
      available: provider.available,
    },
    consentVersion: verificationConfig.consentVersion,
  };
}

// ------------------------------------------------------- identity: start --

export async function startIdentityVerification(
  userId: string,
  consentVersion: string,
  meta: RequestMeta,
): Promise<VerificationStartResult> {
  const { prisma, verification: provider } = deps;
  // No provider configured: say so before recording consent or an attempt.
  if (!provider.available) throw Errors.featureDisabled('Identity verification is not available yet. Please check back later.');
  if (consentVersion !== verificationConfig.consentVersion) {
    throw Errors.field('consentVersion', 'The consent notice has changed. Please review it and try again.');
  }

  const existing = await prisma.userVerification.findUnique({
    where: { userId_type: { userId, type: 'IDENTITY' } },
    select: { status: true, expiresAt: true },
  });
  const status = effectiveStatus(existing);
  if (status === 'VERIFIED') throw Errors.conflict('Your identity is already verified.');

  const dayAgo = new Date(Date.now() - 86_400_000);
  const attemptsToday = await prisma.verificationAttempt.count({ where: { userId, type: 'IDENTITY', startedAt: { gte: dayAgo } } });
  if (attemptsToday >= verificationConfig.maxAttemptsPerDay) {
    throw Errors.rateLimited(3600);
  }

  // Supersede any attempt still in flight; only the newest can complete.
  await prisma.verificationAttempt.updateMany({
    where: { userId, type: 'IDENTITY', status: { in: ['CREATED', 'REDIRECTED'] } },
    data: { status: 'CANCELLED', completedAt: new Date(), failureCode: 'SUPERSEDED' },
  });

  const state = randomToken(24);
  const expiresAt = new Date(Date.now() + verificationConfig.attemptTtlMinutes * 60_000);
  const attempt = await prisma.$transaction(async (tx) => {
    // Consent is recorded before anything is sent to the provider.
    const consent = await tx.consentRecord.create({
      data: { userId, purpose: 'IDENTITY_VERIFICATION', version: consentVersion, ip: meta.ip, userAgent: meta.userAgent },
      select: { id: true },
    });
    const created = await tx.verificationAttempt.create({
      data: { userId, type: 'IDENTITY', provider: provider.name, stateHash: hashToken(state), consentId: consent.id, expiresAt },
      select: { id: true },
    });
    await writeAudit(tx, { userId, attemptId: created.id, type: 'IDENTITY', action: 'CONSENT_GRANTED', actorType: 'USER', actorId: userId, metadata: { consentVersion } });
    await writeAudit(tx, { userId, attemptId: created.id, type: 'IDENTITY', action: 'STARTED', actorType: 'USER', actorId: userId, metadata: { provider: provider.name } });
    return created;
  });

  const returnUrl = new URL('/settings/verification/callback', deps.env.APP_URL);
  returnUrl.searchParams.set('attempt', attempt.id);
  returnUrl.searchParams.set('state', state);

  let session;
  try {
    session = await provider.createSession({ attemptId: attempt.id, type: 'IDENTITY', returnUrl: returnUrl.toString(), locale: 'en-IN' });
  } catch (err) {
    const notConfigured = err instanceof ProviderNotConfiguredError;
    await prisma.verificationAttempt.update({
      where: { id: attempt.id },
      data: { status: 'FAILED', completedAt: new Date(), failureCode: notConfigured ? 'PROVIDER_NOT_CONFIGURED' : 'PROVIDER_UNAVAILABLE' },
    });
    await writeAudit(prisma, {
      userId,
      attemptId: attempt.id,
      type: 'IDENTITY',
      action: 'PROVIDER_ERROR',
      actorType: 'SYSTEM',
      metadata: { provider: provider.name, notConfigured },
    });
    deps.logger.error({ err, provider: provider.name }, 'verification provider failed to create a session');
    if (notConfigured) throw Errors.featureDisabled('Identity verification is not available yet. Please check back later.');
    throw Errors.provider('The verification service is temporarily unavailable. Please try again later.');
  }

  await prisma.$transaction(async (tx) => {
    await tx.verificationAttempt.update({
      where: { id: attempt.id },
      data: { providerSessionId: session.providerSessionId, status: 'REDIRECTED', expiresAt: session.expiresAt },
    });
    await tx.userVerification.upsert({
      where: { userId_type: { userId, type: 'IDENTITY' } },
      create: { userId, type: 'IDENTITY', status: 'PENDING', provider: provider.name },
      update: { status: 'PENDING', provider: provider.name, failureCode: null },
    });
    await writeAudit(tx, { userId, attemptId: attempt.id, type: 'IDENTITY', action: 'REDIRECTED', actorType: 'SYSTEM', metadata: { provider: provider.name } });
  });
  track('verification_started', userId, { method: provider.name });

  return { attemptId: attempt.id, redirectUrl: session.redirectUrl, expiresAt: session.expiresAt.toISOString() };
}

// ------------------------------------------------------ identity: settle --

async function failTrack(
  userId: string,
  attemptId: string,
  next: 'FAILED' | 'RETRY_REQUIRED' | 'EXPIRED',
  failureCode: string,
  action: string,
  attemptStatus: 'FAILED' | 'EXPIRED' | 'CANCELLED',
): Promise<void> {
  await deps.prisma.$transaction(async (tx) => {
    const auditId = await writeAudit(tx, { userId, attemptId, type: 'IDENTITY', action, actorType: 'PROVIDER', metadata: { failureCode } });
    await tx.verificationAttempt.update({ where: { id: attemptId }, data: { status: attemptStatus, completedAt: new Date(), failureCode } });
    await tx.userVerification.update({
      where: { userId_type: { userId, type: 'IDENTITY' } },
      data: { status: next, failureCode, auditId },
    });
  });
  await syncBadges(userId);
  await notify({ type: 'VERIFICATION', recipientId: userId, entityType: 'VERIFICATION', data: { track: 'IDENTITY', status: next } });
}

/**
 * Apply a provider outcome to an attempt. Idempotent: the browser callback
 * and a provider webhook may both arrive, in either order.
 */
async function settleOutcome(
  attempt: { id: string; userId: string; status: string; provider: string },
  outcome: ProviderOutcome,
): Promise<void> {
  const { prisma } = deps;
  const { userId } = attempt;
  if (attempt.status === 'COMPLETED' || attempt.status === 'FAILED' || attempt.status === 'CANCELLED') return;

  const transition = transitionFor(outcome);
  if (transition.next === 'PENDING') return;

  if (outcome.status !== 'VERIFIED') {
    const failure = transition as { next: 'FAILED' | 'RETRY_REQUIRED' | 'EXPIRED'; failureCode: string };
    await failTrack(
      userId,
      attempt.id,
      failure.next,
      failure.failureCode,
      outcome.status === 'CANCELLED' ? 'CANCELLED' : outcome.status === 'EXPIRED' ? 'EXPIRED' : 'FAILED',
      outcome.status === 'CANCELLED' ? 'CANCELLED' : outcome.status === 'EXPIRED' ? 'EXPIRED' : 'FAILED',
    );
    return;
  }

  // ---- one person, one verified personal account ---------------------------
  // The provider's identity token is HMAC'd immediately and never stored.
  const fingerprint = outcome.identityToken
    ? identityFingerprint(deps.env.IDENTITY_FINGERPRINT_PEPPER, attempt.provider, outcome.identityToken)
    : null;

  if (fingerprint) {
    const owner = await prisma.verificationIdentityLink.findUnique({ where: { fingerprint }, select: { userId: true } });
    if (owner && owner.userId !== userId) {
      await failTrack(userId, attempt.id, 'FAILED', 'DUPLICATE_IDENTITY', 'DUPLICATE_IDENTITY', 'FAILED');
      await audit({ actorType: 'SYSTEM', action: 'verification.duplicate_identity_blocked', entityType: 'USER', entityId: userId });
      return;
    }
  }

  const expiresAt = outcome.expiresAt ?? new Date(Date.now() + verificationConfig.identityValidityDays * 86_400_000);
  try {
    await prisma.$transaction(async (tx) => {
      if (fingerprint) {
        // The unique index on `fingerprint` is the real guarantee; the lookup
        // above only produces a friendlier message for the common case.
        await tx.verificationIdentityLink.upsert({
          where: { userId },
          create: { userId, provider: attempt.provider, fingerprint },
          update: { provider: attempt.provider, fingerprint },
        });
      }
      const auditId = await writeAudit(tx, {
        userId,
        attemptId: attempt.id,
        type: 'IDENTITY',
        action: 'VERIFIED',
        actorType: 'PROVIDER',
        metadata: { provider: attempt.provider, method: outcome.method, uniquenessChecked: Boolean(fingerprint) },
      });
      await tx.verificationAttempt.update({ where: { id: attempt.id }, data: { status: 'COMPLETED', completedAt: new Date() } });
      await tx.userVerification.update({
        where: { userId_type: { userId, type: 'IDENTITY' } },
        data: {
          status: 'VERIFIED',
          provider: attempt.provider,
          referenceId: outcome.referenceId,
          method: outcome.method,
          verifiedAt: outcome.verifiedAt,
          expiresAt,
          failureCode: null,
          auditId,
        },
      });
    });
  } catch (err) {
    if (isUniqueViolation(err, 'fingerprint')) {
      // Lost a race with another account verifying the same identity.
      await failTrack(userId, attempt.id, 'FAILED', 'DUPLICATE_IDENTITY', 'DUPLICATE_IDENTITY', 'FAILED');
      return;
    }
    throw err;
  }

  await syncBadges(userId);
  await notify({ type: 'VERIFICATION', recipientId: userId, entityType: 'VERIFICATION', data: { track: 'IDENTITY', status: 'VERIFIED' } });
  track('verification_completed', userId, { method: outcome.method });
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, emailVerifiedAt: true } });
  if (user?.email && user.emailVerifiedAt) {
    enqueueSafely(
      deps.jobs.enqueue('email', 'send', { to: user.email, template: 'verification-result', params: { status: 'verified' } }),
      'email.verification-result',
    );
  }
}

async function fetchAndSettle(attempt: { id: string; userId: string; status: string; provider: string; providerSessionId: string | null }): Promise<void> {
  if (!attempt.providerSessionId) return;
  let outcome: ProviderOutcome;
  try {
    // Always ask the provider server-to-server; nothing the browser says about
    // the result is trusted.
    outcome = await deps.verification.getResult(attempt.providerSessionId);
  } catch (err) {
    deps.logger.error({ err, attemptId: attempt.id }, 'verification provider failed to return a result');
    throw Errors.provider('The verification service is temporarily unavailable. Your attempt is still pending.');
  }
  await settleOutcome(attempt, outcome);
}

/** Called by the web app when the provider redirects the user back. */
export async function completeAttempt(userId: string, attemptId: string, state: string): Promise<VerificationOverview> {
  const attempt = await deps.prisma.verificationAttempt.findFirst({
    where: { id: attemptId, userId, type: 'IDENTITY' },
    select: { id: true, userId: true, status: true, provider: true, providerSessionId: true, stateHash: true, expiresAt: true },
  });
  // The attempt must belong to the caller, and the state must match the one
  // we generated — this stops an attacker completing someone else's attempt.
  if (!attempt || !safeEqual(attempt.stateHash, hashToken(state))) throw Errors.notFound('Verification attempt');

  if ((attempt.status === 'CREATED' || attempt.status === 'REDIRECTED') && attempt.expiresAt <= new Date()) {
    await failTrack(userId, attempt.id, 'EXPIRED', 'SESSION_EXPIRED', 'EXPIRED', 'EXPIRED');
  } else {
    await fetchAndSettle(attempt);
  }
  return getOverview(userId);
}

/** Provider -> server webhook. Authenticated by the provider's signature only. */
export async function handleWebhook(headers: Record<string, string | undefined>, rawBody: Buffer): Promise<void> {
  const provider = deps.verification;
  if (!provider.verifyWebhook) throw Errors.notFound('Endpoint');
  let reference: { providerSessionId: string } | null;
  try {
    reference = await provider.verifyWebhook({ headers, rawBody });
  } catch (err) {
    if (err instanceof ProviderNotConfiguredError) throw Errors.featureDisabled('Webhooks are not configured for this provider.');
    throw err;
  }
  if (!reference) throw Errors.forbidden('Invalid webhook signature.');
  const attempt = await deps.prisma.verificationAttempt.findUnique({
    where: { providerSessionId: reference.providerSessionId },
    select: { id: true, userId: true, status: true, provider: true, providerSessionId: true },
  });
  if (!attempt) return; // Unknown session: acknowledge so the provider stops retrying.
  await fetchAndSettle(attempt);
}

// ------------------------------------------- business / creator applications --

export async function applyForVerification(
  userId: string,
  type: 'BUSINESS' | 'CREATOR',
  note: string | undefined,
  meta: RequestMeta,
): Promise<VerificationOverview> {
  const overview = await getOverview(userId);
  const trackView = type === 'BUSINESS' ? overview.business : overview.creator;
  if (!trackView.canStart) throw Errors.conflict(trackView.message);

  await deps.prisma.$transaction(async (tx) => {
    const attempt = await tx.verificationAttempt.create({
      data: {
        userId,
        type,
        provider: MANUAL_PROVIDER,
        stateHash: hashToken(randomToken(16)),
        applicantNote: note ?? null,
        status: 'REDIRECTED',
        expiresAt: new Date(Date.now() + 90 * 86_400_000),
      },
      select: { id: true },
    });
    await tx.userVerification.upsert({
      where: { userId_type: { userId, type } },
      create: { userId, type, status: 'PENDING', provider: MANUAL_PROVIDER, method: 'MANUAL_REVIEW' },
      update: { status: 'PENDING', provider: MANUAL_PROVIDER, method: 'MANUAL_REVIEW', failureCode: null },
    });
    await writeAudit(tx, { userId, attemptId: attempt.id, type, action: 'APPLIED', actorType: 'USER', actorId: userId });
  });
  await audit({ actorType: 'USER', actorId: userId, action: 'verification.applied', metadata: { type }, meta });
  return getOverview(userId);
}

/** Staff decision on a business / creator application. */
export async function decideApplication(
  adminUserId: string,
  verificationId: string,
  approve: boolean,
  reason: string,
  meta: RequestMeta,
): Promise<void> {
  const row = await deps.prisma.userVerification.findUnique({
    where: { id: verificationId },
    select: { id: true, userId: true, type: true, status: true },
  });
  if (!row) throw Errors.notFound('Verification');
  if (row.type === 'IDENTITY') throw Errors.forbidden('Identity verification is decided by the provider, not by staff.');
  if (row.status !== 'PENDING') throw Errors.conflict('This application has already been decided.');

  await deps.prisma.$transaction(async (tx) => {
    const auditId = await writeAudit(tx, {
      userId: row.userId,
      type: row.type,
      action: approve ? 'ADMIN_APPROVED' : 'ADMIN_REJECTED',
      actorType: 'ADMIN',
      actorId: adminUserId,
      metadata: { reason },
    });
    await tx.userVerification.update({
      where: { id: row.id },
      data: approve
        ? { status: 'VERIFIED', verifiedAt: new Date(), failureCode: null, auditId, expiresAt: null }
        : { status: 'FAILED', failureCode: 'REJECTED_BY_REVIEW', auditId },
    });
    await tx.verificationAttempt.updateMany({
      where: { userId: row.userId, type: row.type, status: 'REDIRECTED' },
      data: { status: approve ? 'COMPLETED' : 'FAILED', completedAt: new Date() },
    });
    await audit(
      {
        actorType: 'ADMIN',
        actorId: adminUserId,
        action: approve ? 'verification.approved' : 'verification.rejected',
        entityType: 'VERIFICATION',
        entityId: row.id,
        metadata: { type: row.type, reason },
        meta,
      },
      tx,
    );
  });
  await syncBadges(row.userId);
  await notify({
    type: 'VERIFICATION',
    recipientId: row.userId,
    entityType: 'VERIFICATION',
    data: { track: row.type, status: approve ? 'VERIFIED' : 'FAILED' },
  });
}

/** Staff revocation of any verified track (e.g. fraud discovered later). */
export async function revokeVerification(adminUserId: string, verificationId: string, reason: string, meta: RequestMeta): Promise<void> {
  const row = await deps.prisma.userVerification.findUnique({
    where: { id: verificationId },
    select: { id: true, userId: true, type: true, status: true },
  });
  if (!row) throw Errors.notFound('Verification');
  if (row.status !== 'VERIFIED') throw Errors.conflict('Only a verified track can be revoked.');

  await deps.prisma.$transaction(async (tx) => {
    const auditId = await writeAudit(tx, {
      userId: row.userId,
      type: row.type,
      action: 'REVOKED',
      actorType: 'ADMIN',
      actorId: adminUserId,
      metadata: { reason },
    });
    await tx.userVerification.update({ where: { id: row.id }, data: { status: 'FAILED', failureCode: 'REVOKED', auditId } });
    // Releasing the link lets the real owner of the identity verify elsewhere.
    if (row.type === 'IDENTITY') await tx.verificationIdentityLink.deleteMany({ where: { userId: row.userId } });
    await audit(
      { actorType: 'ADMIN', actorId: adminUserId, action: 'verification.revoked', entityType: 'VERIFICATION', entityId: row.id, metadata: { type: row.type, reason }, meta },
      tx,
    );
  });
  await syncBadges(row.userId);
  await notify({ type: 'VERIFICATION', recipientId: row.userId, entityType: 'VERIFICATION', data: { track: row.type, status: 'FAILED' } });
}

// ------------------------------------------------ DEVELOPMENT ONLY: mock flow --

function requireMockProvider() {
  const provider = deps.verification;
  if (deps.env.isProduction || !isMockProvider(provider)) throw Errors.notFound('Endpoint');
  return provider;
}

async function requireOwnMockSession(userId: string, sessionId: string): Promise<void> {
  const attempt = await deps.prisma.verificationAttempt.findUnique({
    where: { providerSessionId: sessionId },
    select: { userId: true },
  });
  if (!attempt || attempt.userId !== userId) throw Errors.notFound('Verification session');
}

/** DEVELOPMENT ONLY. Describes a mock provider session for the mock flow page. */
export async function describeMockSession(userId: string, sessionId: string): Promise<{ completed: boolean }> {
  const provider = requireMockProvider();
  await requireOwnMockSession(userId, sessionId);
  const session = await provider.describeSession(sessionId);
  if (!session) throw Errors.gone('This verification session has expired. Start again.');
  return { completed: session.completed };
}

/** DEVELOPMENT ONLY. Records the outcome picked on the mock flow page. */
export async function completeMockSession(
  userId: string,
  sessionId: string,
  outcome: MockOutcome,
  persona: MockPersona,
): Promise<{ returnUrl: string }> {
  const provider = requireMockProvider();
  await requireOwnMockSession(userId, sessionId);
  const returnUrl = await provider.completeSession(sessionId, outcome, persona);
  if (!returnUrl) throw Errors.gone('This verification session has expired. Start again.');
  return { returnUrl };
}
