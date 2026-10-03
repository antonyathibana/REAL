import type { Response } from 'express';
import {
  checkPasswordPolicy,
  generateOtp,
  getDummyHash,
  hashPassword,
  hashToken,
  keyedHash,
  needsRehash,
  randomToken,
  safeEqual,
  verifyPassword,
} from '@app/auth';
import { lockoutPolicy, tokenTtl } from '@app/config';
import { isUniqueViolation, type AuthTokenType, type Prisma } from '@app/database';
import { collegeEmailProblem, normalizePhone, splitEmail, type LoginEventView, type LoginInput, type MeView } from '@app/types';
import { audit, enqueueSafely, track } from '../../core/audit';
import { clearSessionCookies, setSessionCookies } from '../../core/cookies';
import { deps } from '../../core/deps';
import { AppError, Errors } from '../../core/errors';
import type { RequestMeta } from '../../core/http';
import { getConfig } from '../../core/runtime-config';
import { toUserSummary, userSummarySelect } from '../../core/users';
import { campusSelect, toCampusView } from '../campus/campus.service';
import {
  createSession,
  isSuspiciousLogin,
  resolveDevice,
  revokeAllSessions,
  revokeSession,
  type IssuedSession,
} from './sessions';
import { resolveCollegeForEmail, studentAccountData } from './signup.service';

// ------------------------------------------------------------------ helpers --

const meSelect = {
  ...userSummarySelect,
  email: true,
  phone: true,
  emailVerifiedAt: true,
  phoneVerifiedAt: true,
  passwordHash: true,
  createdAt: true,
  deletionScheduledAt: true,
  privacy: { select: { isPrivate: true } },
  admin: { select: { role: true, isActive: true } },
  membership: { select: campusSelect },
} satisfies Prisma.UserSelect;

export async function buildMe(userId: string): Promise<MeView> {
  const user = await deps.prisma.user.findUnique({ where: { id: userId }, select: meSelect });
  if (!user) throw Errors.unauthenticated();
  return {
    ...toUserSummary(user),
    email: user.email,
    phone: user.phone,
    emailVerified: user.emailVerifiedAt !== null,
    phoneVerified: user.phoneVerifiedAt !== null,
    contactVerified: user.emailVerifiedAt !== null || user.phoneVerifiedAt !== null,
    status: user.status,
    hasPassword: user.passwordHash !== null,
    createdAt: user.createdAt.toISOString(),
    adminRole: user.admin?.isActive ? user.admin.role : null,
    deletionScheduledAt: user.deletionScheduledAt?.toISOString() ?? null,
    isPrivate: user.privacy?.isPrivate ?? false,
    campus: user.membership ? toCampusView(user.membership) : null,
  };
}

function applySession(res: Response, session: IssuedSession): void {
  setSessionCookies(res, session);
}

/** Match an account by email, mobile number or username. */
function identifierWhere(identifier: string): Prisma.UserWhereInput {
  const value = identifier.trim();
  if (value.includes('@') && !value.startsWith('@')) return { email: value.toLowerCase() };
  const username = value.toLowerCase().replace(/^@/, '');
  const phone = /^[+\d][\d\s\-().]+$/.test(value) ? normalizePhone(value) : null;
  return phone ? { OR: [{ phone }, { username }] } : { username };
}

// ------------------------------------------------------- single-use tokens --

const OTP_TYPES: ReadonlySet<AuthTokenType> = new Set(['PHONE_OTP', 'ACCOUNT_RECOVERY', 'EMAIL_VERIFY']);

function ttlMs(type: AuthTokenType): number {
  switch (type) {
    case 'EMAIL_VERIFY':
      return tokenTtl.emailVerifyMinutes * 60_000;
    case 'PASSWORD_RESET':
      return tokenTtl.passwordResetMinutes * 60_000;
    case 'PHONE_OTP':
      return tokenTtl.phoneOtpMinutes * 60_000;
    case 'ACCOUNT_RECOVERY':
      return tokenTtl.recoveryMinutes * 60_000;
  }
}

/** OTPs are short, so they are hashed with a server-side key bound to the user. */
function otpHash(userId: string, type: AuthTokenType, code: string): string {
  return keyedHash(deps.env.SESSION_SECRET, 'otp', userId, type, code);
}

/**
 * Issue a single-use token (random link token, or 6-digit code for OTP
 * types). Any earlier unused token of the same type is invalidated, and only
 * a hash is stored.
 */
async function issueToken(userId: string, type: AuthTokenType, target: string): Promise<string> {
  const isOtp = OTP_TYPES.has(type);
  const raw = isOtp ? generateOtp(6) : randomToken(32);
  const now = new Date();
  await deps.prisma.$transaction([
    deps.prisma.authToken.updateMany({ where: { userId, type, consumedAt: null }, data: { consumedAt: now } }),
    deps.prisma.authToken.create({
      data: {
        userId,
        type,
        target,
        tokenHash: isOtp ? otpHash(userId, type, raw) : hashToken(raw),
        expiresAt: new Date(now.getTime() + ttlMs(type)),
      },
    }),
  ]);
  return raw;
}

async function consumeLinkToken(type: AuthTokenType, raw: string): Promise<{ userId: string; target: string }> {
  const token = await deps.prisma.authToken.findFirst({
    where: { type, tokenHash: hashToken(raw), consumedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true, userId: true, target: true },
  });
  if (!token) throw Errors.badRequest('This link is invalid or has expired. Please request a new one.');
  const claimed = await deps.prisma.authToken.updateMany({
    where: { id: token.id, consumedAt: null },
    data: { consumedAt: new Date() },
  });
  if (claimed.count !== 1) throw Errors.badRequest('This link has already been used.');
  return { userId: token.userId, target: token.target };
}

async function consumeOtp(userId: string, type: AuthTokenType, code: string): Promise<{ target: string }> {
  const invalid = () => Errors.field('code', 'That code is incorrect or has expired.');
  const token = await deps.prisma.authToken.findFirst({
    where: { userId, type, consumedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
    select: { id: true, tokenHash: true, attempts: true, target: true },
  });
  if (!token) throw invalid();
  // Count the guess before looking at it, in one statement, so requests sent
  // in parallel cannot share an attempt and get more guesses than allowed.
  const counted = await deps.prisma.authToken.updateMany({
    where: { id: token.id, consumedAt: null, attempts: { lt: tokenTtl.otpMaxAttempts } },
    data: { attempts: { increment: 1 } },
  });
  if (counted.count !== 1) {
    await deps.prisma.authToken.updateMany({ where: { id: token.id, consumedAt: null }, data: { consumedAt: new Date() } });
    throw Errors.field('code', 'Too many incorrect attempts. Request a new code.');
  }
  if (!safeEqual(token.tokenHash, otpHash(userId, type, code))) throw invalid();
  const claimed = await deps.prisma.authToken.updateMany({
    where: { id: token.id, consumedAt: null },
    data: { consumedAt: new Date() },
  });
  if (claimed.count !== 1) throw invalid();
  return { target: token.target };
}

async function sendEmailVerification(userId: string, email: string): Promise<void> {
  const code = await issueToken(userId, 'EMAIL_VERIFY', email);
  enqueueSafely(
    deps.jobs.enqueue('email', 'send', { to: email, template: 'verify-email', params: { code } }),
    'email.verify-email',
  );
}

/**
 * Mobile numbers are only usable when an SMS provider can actually deliver
 * the code. Without one the product is email-only, and says so, rather than
 * accepting a number it can never verify.
 */
function assertPhoneAvailable(): void {
  if (!deps.env.features.phone) {
    throw new AppError(501, 'FEATURE_DISABLED', 'Mobile numbers are not supported yet. Please use an email address.', {
      phone: ['Mobile numbers are not supported yet. Please use an email address.'],
    });
  }
}

async function sendPhoneOtp(userId: string, phone: string): Promise<void> {
  const code = await issueToken(userId, 'PHONE_OTP', phone);
  enqueueSafely(
    deps.jobs.enqueue('sms', 'send', { to: phone, template: 'phone-otp', params: { code } }),
    'sms.phone-otp',
  );
}

// ------------------------------------------------------------------- login --

/**
 * Bring `users.status` in line with the suspensions table: lift a temporary
 * suspension whose end time has passed, and report the one still in force.
 */
export async function resolveSuspension(
  userId: string,
): Promise<{ type: string; reason: string; endsAt: Date | null } | null> {
  const now = new Date();
  const active = await deps.prisma.suspension.findFirst({
    where: { userId, liftedAt: null, OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
    orderBy: { createdAt: 'desc' },
    select: { type: true, reason: true, endsAt: true },
  });
  if (active) return active;
  await deps.prisma.user.updateMany({ where: { id: userId, status: 'SUSPENDED' }, data: { status: 'ACTIVE' } });
  return null;
}

async function recordFailure(
  user: { id: string; failedLoginCount: number; lockCount: number },
  meta: RequestMeta,
  reason: string,
): Promise<void> {
  const failures = user.failedLoginCount + 1;
  const shouldLock = failures >= lockoutPolicy.maxFailures;
  const lockMinutes = Math.min(lockoutPolicy.baseLockMinutes * 2 ** user.lockCount, lockoutPolicy.maxLockMinutes);
  await deps.prisma.user.update({
    where: { id: user.id },
    data: shouldLock
      ? { failedLoginCount: 0, lockCount: { increment: 1 }, lockedUntil: new Date(Date.now() + lockMinutes * 60_000) }
      : { failedLoginCount: failures },
  });
  await deps.prisma.loginEvent.create({
    data: { userId: user.id, success: false, method: 'PASSWORD', reason: shouldLock ? 'LOCKED' : reason, ip: meta.ip, userAgent: meta.userAgent },
  });
  if (shouldLock) {
    await audit({ actorType: 'SYSTEM', action: 'auth.account_locked', entityType: 'USER', entityId: user.id, metadata: { lockMinutes }, meta });
  }
}

/** Shared tail of every successful sign-in, whatever the method. */
export async function completeLogin(
  user: { id: string; email: string | null; emailVerifiedAt: Date | null },
  method: string,
  meta: RequestMeta,
  res: Response,
): Promise<MeView> {
  const device = await resolveDevice(user.id, meta, res);
  const suspicious = await isSuspiciousLogin(user.id, device, meta);
  const session = await createSession(user.id, meta, device.deviceId);
  applySession(res, session);

  await deps.prisma.$transaction([
    deps.prisma.user.update({
      where: { id: user.id },
      data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date(), lastActiveAt: new Date() },
    }),
    deps.prisma.loginEvent.create({
      data: { userId: user.id, deviceId: device.deviceId, success: true, method, suspicious, ip: meta.ip, userAgent: meta.userAgent },
    }),
  ]);

  if (suspicious && user.email && user.emailVerifiedAt) {
    enqueueSafely(
      deps.jobs.enqueue('email', 'send', {
        to: user.email,
        template: 'new-login',
        params: { device: meta.userAgent ?? 'Unknown device', time: new Date().toISOString() },
      }),
      'email.new-login',
    );
  }
  await audit({ actorType: 'USER', actorId: user.id, action: 'auth.login', entityType: 'USER', entityId: user.id, metadata: { method, suspicious }, meta });
  track('login', user.id, { method: method.toLowerCase() });
  return buildMe(user.id);
}

export async function login(input: LoginInput, meta: RequestMeta, res: Response): Promise<{ user: MeView }> {
  const user = await deps.prisma.user.findFirst({
    where: { ...identifierWhere(input.identifier), deletedAt: null },
    select: {
      id: true,
      email: true,
      emailVerifiedAt: true,
      passwordHash: true,
      status: true,
      failedLoginCount: true,
      lockCount: true,
      lockedUntil: true,
    },
  });

  if (!user || !user.passwordHash) {
    // Spend the same time as a real verification so the response does not
    // reveal whether the account exists.
    await verifyPassword(await getDummyHash(), input.password);
    throw Errors.invalidCredentials();
  }

  if (user.lockedUntil && user.lockedUntil > new Date()) {
    throw Errors.locked(Math.ceil((user.lockedUntil.getTime() - Date.now()) / 1000));
  }

  const valid = await verifyPassword(user.passwordHash, input.password);
  if (!valid) {
    await recordFailure(user, meta, 'BAD_PASSWORD');
    throw Errors.invalidCredentials();
  }

  if (user.status === 'SUSPENDED' || user.status === 'BANNED') {
    const suspension = await resolveSuspension(user.id);
    if (suspension || user.status === 'BANNED') {
      await deps.prisma.loginEvent.create({
        data: { userId: user.id, success: false, method: 'PASSWORD', reason: 'SUSPENDED', ip: meta.ip, userAgent: meta.userAgent },
      });
      const until = suspension?.endsAt ? ` until ${suspension.endsAt.toISOString().slice(0, 10)}` : '';
      throw Errors.suspended(
        user.status === 'BANNED' || suspension?.type === 'BAN'
          ? 'This account has been permanently banned for violating our community rules.'
          : `This account is suspended${until}. Reason: ${suspension?.reason ?? 'policy violation'}.`,
      );
    }
  } else if (user.status === 'DEACTIVATED') {
    // Deactivation is a pause the owner can end by signing in with the right
    // password (already verified above). The account comes back as it was.
    await deps.prisma.user.updateMany({ where: { id: user.id, status: 'DEACTIVATED' }, data: { status: 'ACTIVE' } });
    await audit({ actorType: 'USER', actorId: user.id, action: 'user.reactivated', entityType: 'USER', entityId: user.id, meta });
    enqueueSafely(deps.jobs.enqueue('search', 'index', { kind: 'user', id: user.id, op: 'upsert' }), 'search.index');
  }

  if (needsRehash(user.passwordHash)) {
    await deps.prisma.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(input.password) } });
  }

  return { user: await completeLogin(user, 'PASSWORD', meta, res) };
}

export async function logout(res: Response, sessionId: string | null, userId: string | null, meta: RequestMeta): Promise<void> {
  if (sessionId) await revokeSession(sessionId, 'LOGOUT');
  clearSessionCookies(res);
  if (userId) await audit({ actorType: 'USER', actorId: userId, action: 'auth.logout', meta });
}

// ---------------------------------------------------- contact verification --

/**
 * Confirm an email address with the emailed code.
 *
 * The address being confirmed is the one the code was sent to. For a change
 * of address that is not yet the account's email: it replaces it here, at the
 * moment control of the new mailbox is proved, and not a moment before.
 */
export async function verifyEmail(userId: string, code: string): Promise<{ verified: true }> {
  const { target } = await consumeOtp(userId, 'EMAIL_VERIFY', code);
  try {
    await deps.prisma.user.update({ where: { id: userId }, data: { email: target, emailVerifiedAt: new Date() } });
  } catch (err) {
    if (isUniqueViolation(err)) throw Errors.conflict('That email address is already in use.', { email: ['That email address is already in use.'] });
    throw err;
  }
  // A student may only ever move to another address of their own college
  // (see setEmail), so this records which of its domains is the current proof.
  const domain = splitEmail(target)?.domain;
  if (domain) await deps.prisma.collegeMembership.updateMany({ where: { userId }, data: { verifiedDomain: domain, verifiedAt: new Date() } });
  await deps.redis.del(`user:cv:${userId}`);
  await audit({ actorType: 'USER', actorId: userId, action: 'auth.email_verified', entityType: 'USER', entityId: userId });
  return { verified: true };
}

/** Send a new code: to the address a change is waiting on, or to an unconfirmed current address. */
export async function resendEmailVerification(userId: string): Promise<void> {
  const [user, pending] = await Promise.all([
    deps.prisma.user.findUnique({ where: { id: userId }, select: { email: true, emailVerifiedAt: true } }),
    deps.prisma.authToken.findFirst({
      where: { userId, type: 'EMAIL_VERIFY', consumedAt: null },
      orderBy: { createdAt: 'desc' },
      select: { target: true },
    }),
  ]);
  const target = pending?.target ?? (user?.emailVerifiedAt ? null : user?.email);
  if (!user?.email && !target) throw Errors.badRequest('Add an email address first.');
  if (!target) throw Errors.conflict('Your email address is already verified.');
  await sendEmailVerification(userId, target);
}

export async function verifyPhone(userId: string, code: string): Promise<{ verified: true }> {
  assertPhoneAvailable();
  const { target } = await consumeOtp(userId, 'PHONE_OTP', code);
  const updated = await deps.prisma.user.updateMany({
    where: { id: userId, phone: target },
    data: { phoneVerifiedAt: new Date() },
  });
  if (updated.count !== 1) throw Errors.badRequest('This code no longer matches the mobile number on the account.');
  await deps.redis.del(`user:cv:${userId}`);
  await audit({ actorType: 'USER', actorId: userId, action: 'auth.phone_verified', entityType: 'USER', entityId: userId });
  return { verified: true };
}

export async function resendPhoneOtp(userId: string): Promise<void> {
  assertPhoneAvailable();
  const user = await deps.prisma.user.findUnique({ where: { id: userId }, select: { phone: true, phoneVerifiedAt: true } });
  if (!user?.phone) throw Errors.badRequest('Add a mobile number first.');
  if (user.phoneVerifiedAt) throw Errors.conflict('Your mobile number is already verified.');
  await sendPhoneOtp(userId, user.phone);
}

/**
 * Ask to change the account's email. Nothing changes yet: a code goes to the
 * new address, and the account keeps its current, verified email until that
 * code is confirmed (see verifyEmail).
 *
 * Writing the new address straight onto the account would let anyone claim a
 * mailbox they do not control, and with it lock the real owner out of ever
 * signing up. And a student's email is what proves they belong to their
 * college, so it can only be replaced by another address of that same college.
 *
 * Answers the same way whether or not the address already belongs to another
 * account, so it cannot be used to find out who is on REAL.
 */
export async function setEmail(userId: string, email: string): Promise<void> {
  const membership = await deps.prisma.collegeMembership.findUnique({ where: { userId }, select: { collegeId: true } });
  if (membership) {
    const problem = collegeEmailProblem(email);
    if (problem) throw Errors.field('email', problem);
    const match = await resolveCollegeForEmail(email);
    if (!match || match.college.id !== membership.collegeId) {
      throw Errors.field('email', 'Use an email address from your own college.');
    }
  }
  const taken = await deps.prisma.user.findFirst({ where: { email, id: { not: userId } }, select: { id: true } });
  if (taken) return;
  await sendEmailVerification(userId, email);
}

/** Add or change the account's mobile number; it must then be verified again. */
export async function setPhone(userId: string, phone: string): Promise<void> {
  assertPhoneAvailable();
  try {
    await deps.prisma.user.update({ where: { id: userId }, data: { phone, phoneVerifiedAt: null } });
    await sendPhoneOtp(userId, phone);
  } catch (err) {
    if (isUniqueViolation(err)) throw Errors.conflict('That mobile number is already in use.', { phone: ['That mobile number is already in use.'] });
    throw err;
  }
}

// ---------------------------------------------------------------- password --

/**
 * Always completes the same way whether or not the email exists, so the
 * endpoint cannot be used to discover who has an account.
 */
export async function forgotPassword(email: string, meta: RequestMeta): Promise<void> {
  const user = await deps.prisma.user.findFirst({
    where: { email, deletedAt: null, status: { in: ['ACTIVE', 'PENDING_DELETION'] } },
    select: { id: true, profile: { select: { displayName: true } } },
  });
  if (!user) return;
  const token = await issueToken(user.id, 'PASSWORD_RESET', email);
  const link = new URL('/reset-password', deps.env.APP_URL);
  link.searchParams.set('token', token);
  enqueueSafely(
    deps.jobs.enqueue('email', 'send', {
      to: email,
      template: 'reset-password',
      params: { name: user.profile?.displayName ?? 'there', link: link.toString() },
    }),
    'email.reset-password',
  );
  await audit({ actorType: 'USER', actorId: user.id, action: 'auth.password_reset_requested', meta });
}

async function applyNewPassword(userId: string, password: string, action: string, meta: RequestMeta, keepSessionId?: string): Promise<void> {
  const user = await deps.prisma.user.findUnique({ where: { id: userId }, select: { username: true, email: true } });
  if (!user) throw Errors.notFound('Account');
  const problem = checkPasswordPolicy(password, user);
  if (problem) throw Errors.field('password', problem);

  await deps.prisma.user.update({
    where: { id: userId },
    data: { passwordHash: await hashPassword(password), failedLoginCount: 0, lockedUntil: null, lockCount: 0 },
  });
  // A changed password ends every other session: whoever knew the old one is out.
  await revokeAllSessions(userId, 'PASSWORD_CHANGED', keepSessionId);
  await audit({ actorType: 'USER', actorId: userId, action, entityType: 'USER', entityId: userId, meta });
  if (user.email) {
    enqueueSafely(
      deps.jobs.enqueue('email', 'send', { to: user.email, template: 'password-changed', params: { time: new Date().toISOString() } }),
      'email.password-changed',
    );
  }
}

export async function resetPassword(rawToken: string, password: string, meta: RequestMeta): Promise<void> {
  const { userId, target } = await consumeLinkToken('PASSWORD_RESET', rawToken);
  await applyNewPassword(userId, password, 'auth.password_reset', meta);
  // Receiving the link proves control of that mailbox.
  await deps.prisma.user.updateMany({ where: { id: userId, email: target, emailVerifiedAt: null }, data: { emailVerifiedAt: new Date() } });
}

export async function changePassword(
  userId: string,
  sessionId: string,
  currentPassword: string,
  newPassword: string,
  meta: RequestMeta,
): Promise<void> {
  const user = await deps.prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
  if (!user) throw Errors.unauthenticated();
  if (user.passwordHash && !(await verifyPassword(user.passwordHash, currentPassword))) {
    throw Errors.field('currentPassword', 'Your current password is incorrect.');
  }
  if (currentPassword === newPassword) throw Errors.field('newPassword', 'Choose a password you have not just used.');
  await applyNewPassword(userId, newPassword, 'auth.password_changed', meta, sessionId);
}

// ---------------------------------------------------------------- recovery --

/**
 * Account recovery for people who cannot use the email reset link: a 6-digit
 * code is sent to every verified contact channel on the account. As with
 * forgot-password, the response never reveals whether an account matched.
 */
export async function startRecovery(identifier: string, meta: RequestMeta): Promise<void> {
  const user = await deps.prisma.user.findFirst({
    where: { ...identifierWhere(identifier), deletedAt: null, status: { in: ['ACTIVE', 'PENDING_DELETION'] } },
    select: { id: true, email: true, phone: true, emailVerifiedAt: true, phoneVerifiedAt: true },
  });
  if (!user) return;
  const channels: string[] = [];
  const code = await issueToken(user.id, 'ACCOUNT_RECOVERY', user.email ?? user.phone ?? 'account');
  // Prefer verified channels; an account that never verified anything can
  // still be recovered through the one contact it registered with.
  const anyVerified = Boolean(user.emailVerifiedAt || user.phoneVerifiedAt);
  if (deps.env.features.phone && user.phone && (user.phoneVerifiedAt || !anyVerified)) {
    channels.push('sms');
    enqueueSafely(deps.jobs.enqueue('sms', 'send', { to: user.phone, template: 'recovery-code', params: { code } }), 'sms.recovery');
  }
  if (user.email && (user.emailVerifiedAt || !anyVerified)) {
    channels.push('email');
    enqueueSafely(
      deps.jobs.enqueue('email', 'send', { to: user.email, template: 'recovery-code', params: { code } }),
      'email.recovery',
    );
  }
  await audit({ actorType: 'USER', actorId: user.id, action: 'auth.recovery_started', metadata: { channels }, meta });
}

export async function completeRecovery(identifier: string, code: string, password: string, meta: RequestMeta): Promise<void> {
  const user = await deps.prisma.user.findFirst({
    where: { ...identifierWhere(identifier), deletedAt: null },
    select: { id: true },
  });
  if (!user) throw Errors.field('code', 'That code is incorrect or has expired.');
  await consumeOtp(user.id, 'ACCOUNT_RECOVERY', code);
  await applyNewPassword(user.id, password, 'auth.recovery_completed', meta);
}

// ------------------------------------------------------------------ google --

export interface GoogleProfile {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
}

async function uniqueUsername(seed: string): Promise<string> {
  const base =
    seed
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '')
      .slice(0, 16) || 'user';
  const padded = base.length < 3 ? `${base}_user` : base;
  for (let i = 0; i < 6; i += 1) {
    const candidate = i === 0 ? padded : `${padded}_${randomToken(3).replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 4) || i}`;
    const taken = await deps.prisma.user.findUnique({ where: { username: candidate }, select: { id: true } });
    if (!taken) return candidate;
  }
  return `user_${Date.now().toString(36)}`;
}

/** Sign in (or sign up) with a Google identity already verified by `google.ts`. */
export async function loginWithGoogle(profile: GoogleProfile, meta: RequestMeta, res: Response): Promise<{ user: MeView; created: boolean }> {
  if (!profile.emailVerified) throw Errors.forbidden('Your Google account email is not verified.');
  const email = profile.email.toLowerCase();

  let user = await deps.prisma.user.findUnique({
    where: { googleSub: profile.sub },
    select: { id: true, email: true, emailVerifiedAt: true, status: true },
  });
  let created = false;

  if (!user) {
    const byEmail = await deps.prisma.user.findUnique({
      where: { email },
      select: { id: true, email: true, emailVerifiedAt: true, status: true },
    });
    if (byEmail) {
      // Only link to an existing account whose email we have verified ourselves;
      // otherwise someone could pre-register a victim's address and be linked in.
      if (!byEmail.emailVerifiedAt) {
        throw Errors.conflict('An account with this email exists but is not verified. Sign in with your password and verify it first.');
      }
      user = await deps.prisma.user.update({
        where: { id: byEmail.id },
        data: { googleSub: profile.sub },
        select: { id: true, email: true, emailVerifiedAt: true, status: true },
      });
    } else {
      // A new account through Google is still a college sign-up: Google has
      // verified the address, and the address must be on a domain of a
      // college that is taking students. Anything else is turned away.
      if (!(await getConfig('registration.open'))) throw Errors.forbidden('New sign-ups are paused at the moment. Please try again later.');
      const match = collegeEmailProblem(email) ? null : await resolveCollegeForEmail(email);
      if (!match || !match.registrationOpen) {
        throw Errors.forbidden('REAL is only open to students signing in with their college email address.');
      }
      const displayName = (profile.name ?? 'New student').slice(0, 50);
      user = await deps.prisma.user.create({
        data: {
          // The username is seeded from the person's name, never from the
          // email address: a username is public and the address is not.
          ...studentAccountData({ email, username: await uniqueUsername(profile.name ?? 'student'), displayName, match, meta }),
          googleSub: profile.sub,
        },
        select: { id: true, email: true, emailVerifiedAt: true, status: true },
      });
      created = true;
      track('signup', user.id, { method: 'google' });
    }
  }

  if (user.status === 'SUSPENDED' || user.status === 'BANNED') {
    const suspension = await resolveSuspension(user.id);
    if (suspension || user.status === 'BANNED') throw Errors.suspended('This account is suspended.');
  } else if (user.status === 'DEACTIVATED') {
    await deps.prisma.user.updateMany({ where: { id: user.id, status: 'DEACTIVATED' }, data: { status: 'ACTIVE' } });
    await audit({ actorType: 'USER', actorId: user.id, action: 'user.reactivated', entityType: 'USER', entityId: user.id, meta });
  }
  return { user: await completeLogin(user, 'GOOGLE', meta, res), created };
}

// ---------------------------------------------------------- login activity --

export async function listLoginActivity(userId: string): Promise<LoginEventView[]> {
  const rows = await deps.prisma.loginEvent.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: 50,
    select: {
      id: true,
      success: true,
      method: true,
      reason: true,
      suspicious: true,
      ip: true,
      createdAt: true,
      device: { select: { name: true } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    success: r.success,
    method: r.method,
    reason: r.reason,
    suspicious: r.suspicious,
    deviceName: r.device?.name ?? null,
    ip: r.ip,
    createdAt: r.createdAt.toISOString(),
  }));
}
