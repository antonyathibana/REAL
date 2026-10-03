import type { Response } from 'express';
import { checkPasswordPolicy, generateOtp, hashPassword, hashToken, keyedHash, randomToken, safeEqual } from '@app/auth';
import { campusConfig, legalVersions } from '@app/config';
import { isUniqueViolation, type Prisma } from '@app/database';
import { collegeEmailProblem, splitEmail, type MeView, type SignupCompleteInput, type SignupStartView, type SignupVerifyView } from '@app/types';
import { audit, enqueueSafely, track } from '../../core/audit';
import { setSessionCookies } from '../../core/cookies';
import { deps } from '../../core/deps';
import { AppError, Errors } from '../../core/errors';
import type { RequestMeta } from '../../core/http';
import { getConfig } from '../../core/runtime-config';
import { getOpenCollege } from '../campus/campus.service';
import { createSession, resolveDevice } from './sessions';

/**
 * College-email sign-up.
 *
 *   1. start     the student gives a college email; the server works out the
 *                college from the domain and emails a 6-digit code
 *   2. verify    the code is exchanged for a single-use ticket
 *   3. complete  the ticket, a name, a username and a password create the account
 *
 * No account exists until step 3, and step 3 cannot be reached without the
 * code from step 2. The college is always derived here, from the address that
 * was confirmed; it is never read from a request.
 */

const { signup: policy } = campusConfig;

const CODE_TTL_MS = policy.codeTtlMinutes * 60_000;
const TICKET_TTL_MS = policy.ticketTtlMinutes * 60_000;
const HOUR_MS = 3600_000;

// ---------------------------------------------------------------- colleges --

export interface CollegeMatch {
  college: { id: string; name: string; shortName: string | null };
  domain: string;
  /** False when the college exists but is not taking new students. */
  registrationOpen: boolean;
}

/**
 * The college an address belongs to, from its domain. Only verified domains of
 * active colleges count. This is the single place that mapping is made.
 */
export async function resolveCollegeForEmail(email: string): Promise<CollegeMatch | null> {
  const parts = splitEmail(email);
  if (!parts) return null;
  const row = await deps.prisma.collegeDomain.findUnique({
    where: { domain: parts.domain },
    select: {
      domain: true,
      verifiedAt: true,
      college: { select: { id: true, name: true, shortName: true, status: true, registrationOpen: true } },
    },
  });
  if (!row || !row.verifiedAt || row.college.status !== 'ACTIVE') return null;
  const { id, name, shortName, registrationOpen } = row.college;
  return { college: { id, name, shortName }, domain: row.domain, registrationOpen };
}

async function unsupportedEmail(): Promise<AppError> {
  const open = await getOpenCollege();
  return Errors.field(
    'email',
    open
      ? `REAL is in campus beta and is only open to students of ${open.name}. Use your ${open.shortName ?? open.name} email address.`
      : 'REAL is not open for sign-up yet.',
  );
}

async function assertRegistrationOpen(): Promise<void> {
  if (!(await getConfig('registration.open'))) {
    throw Errors.forbidden('New sign-ups are paused at the moment. Please try again later.');
  }
}

/** The college a new account may be created in, or the reason it may not. */
async function requireOpenCollege(email: string): Promise<CollegeMatch> {
  const problem = collegeEmailProblem(email);
  if (problem) throw Errors.field('email', problem);
  const match = await resolveCollegeForEmail(email);
  if (!match || !match.registrationOpen) throw await unsupportedEmail();
  return match;
}

// ------------------------------------------------------------------- codes --

/** Codes are six digits, so they are hashed with a server-side key and bound to the address. */
function codeHash(email: string, code: string): string {
  return keyedHash(deps.env.SESSION_SECRET, 'college-signup', email, code);
}

/**
 * Step 1. Always answers the same way for any address at a supported college,
 * whether or not that address already has an account, so the endpoint cannot
 * be used to find out who is on REAL. (An address that is already registered
 * is emailed a pointer to the log-in page instead of a code.)
 */
export async function startSignup(email: string, meta: RequestMeta): Promise<SignupStartView> {
  await assertRegistrationOpen();
  const match = await requireOpenCollege(email);
  const now = new Date();

  const existing = await deps.prisma.user.findUnique({ where: { email }, select: { id: true } });
  const code = generateOtp(policy.codeDigits);

  const throttled = await deps.prisma.$transaction(async (tx) => {
    // One address at a time: two simultaneous requests must not both slip
    // past the cooldown.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`college-signup:${email}`}))`;
    const recent = await tx.collegeSignup.findMany({
      where: { email, createdAt: { gt: new Date(now.getTime() - HOUR_MS) } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    const last = recent[0];
    if (last) {
      const sinceLast = now.getTime() - last.createdAt.getTime();
      if (sinceLast < policy.resendCooldownSec * 1000) return Math.ceil((policy.resendCooldownSec * 1000 - sinceLast) / 1000);
    }
    if (recent.length >= policy.maxCodesPerHour) {
      const oldest = recent[recent.length - 1]!;
      return Math.max(1, Math.ceil((oldest.createdAt.getTime() + HOUR_MS - now.getTime()) / 1000));
    }
    // A new code replaces any earlier one, confirmed or not.
    await tx.collegeSignup.updateMany({ where: { email, consumedAt: null }, data: { consumedAt: now } });
    await tx.collegeSignup.create({
      data: {
        email,
        collegeId: match.college.id,
        // For an address that already has an account no code is sent, and the
        // stored hash is of a value nobody holds: the row exists only so that
        // throttling behaves identically in both cases.
        codeHash: existing ? codeHash(email, randomToken(18)) : codeHash(email, code),
        expiresAt: new Date(now.getTime() + CODE_TTL_MS),
        consumedAt: existing ? now : null,
      },
    });
    return 0;
  });
  if (throttled > 0) throw Errors.rateLimited(throttled);

  if (existing) {
    enqueueSafely(
      deps.jobs.enqueue('email', 'send', {
        to: email,
        template: 'college-signup-existing',
        params: { link: new URL('/login', deps.env.APP_URL).toString() },
      }),
      'email.college-signup-existing',
    );
  } else {
    enqueueSafely(
      deps.jobs.enqueue(
        'email',
        'send',
        { to: email, template: 'college-signup-code', params: { code, college: match.college.name, minutes: String(policy.codeTtlMinutes) } },
        // The job carries the code, so it is not kept in the queue's history.
        { removeOnComplete: true, removeOnFail: { age: policy.codeTtlMinutes * 60 } },
      ),
      'email.college-signup-code',
    );
  }
  await audit({ actorType: 'SYSTEM', action: 'auth.signup_code_requested', entityType: 'COLLEGE', entityId: match.college.id, meta });
  return { sent: true, expiresInSec: policy.codeTtlMinutes * 60, resendInSec: policy.resendCooldownSec };
}

/** Step 2. A correct code is exchanged, once, for a ticket that proves the address was confirmed. */
export async function verifySignupCode(email: string, code: string): Promise<SignupVerifyView> {
  const invalid = () => Errors.field('code', 'That code is incorrect or has expired.');
  const exhausted = () => Errors.field('code', 'Too many incorrect attempts. Request a new code.');
  const now = new Date();

  const signup = await deps.prisma.collegeSignup.findFirst({
    where: { email, consumedAt: null, verifiedAt: null, expiresAt: { gt: now } },
    orderBy: { createdAt: 'desc' },
    select: { id: true, codeHash: true, attempts: true, college: { select: { id: true, name: true, shortName: true } } },
  });
  if (!signup) throw invalid();

  // Count the guess before looking at it, in one statement, so parallel
  // requests cannot share an attempt.
  const counted = await deps.prisma.collegeSignup.updateMany({
    where: { id: signup.id, consumedAt: null, verifiedAt: null, attempts: { lt: policy.maxAttempts } },
    data: { attempts: { increment: 1 } },
  });
  if (counted.count !== 1) {
    await deps.prisma.collegeSignup.updateMany({ where: { id: signup.id, consumedAt: null }, data: { consumedAt: now } });
    throw exhausted();
  }

  if (!safeEqual(signup.codeHash, codeHash(email, code))) {
    if (signup.attempts + 1 >= policy.maxAttempts) {
      await deps.prisma.collegeSignup.updateMany({ where: { id: signup.id, consumedAt: null }, data: { consumedAt: now } });
      throw exhausted();
    }
    throw invalid();
  }

  const ticket = randomToken(32);
  const claimed = await deps.prisma.collegeSignup.updateMany({
    where: { id: signup.id, consumedAt: null, verifiedAt: null },
    data: { verifiedAt: now, ticketHash: hashToken(ticket), ticketExpiresAt: new Date(now.getTime() + TICKET_TTL_MS) },
  });
  // Lost a race with another request for the same code: it has been used.
  if (claimed.count !== 1) throw invalid();

  return { signupToken: ticket, expiresInSec: policy.ticketTtlMinutes * 60, college: signup.college };
}

// ---------------------------------------------------------------- accounts --

/**
 * The rows every new student account is made of. The membership is part of
 * the same insert as the user, so a student account without a college, or
 * with an unverified email, cannot exist.
 */
export function studentAccountData(input: {
  email: string;
  username: string;
  displayName: string;
  match: CollegeMatch;
  meta: RequestMeta;
}): Pick<Prisma.UserCreateInput, 'email' | 'emailVerifiedAt' | 'username' | 'profile' | 'settings' | 'privacy' | 'consents' | 'membership'> {
  const { meta } = input;
  return {
    email: input.email,
    emailVerifiedAt: new Date(),
    username: input.username,
    profile: { create: { displayName: input.displayName } },
    settings: { create: {} },
    privacy: { create: {} },
    consents: {
      create: [
        { purpose: 'TERMS_OF_SERVICE', version: legalVersions.terms, ip: meta.ip, userAgent: meta.userAgent },
        { purpose: 'PRIVACY_POLICY', version: legalVersions.privacy, ip: meta.ip, userAgent: meta.userAgent },
      ],
    },
    // The role is fixed here. Nothing a client sends can change it.
    membership: { create: { collegeId: input.match.college.id, role: 'STUDENT', verifiedDomain: input.match.domain } },
  };
}

/** Step 3. Spend the ticket and create the account, atomically. */
export async function completeSignup(
  input: SignupCompleteInput,
  meta: RequestMeta,
  res: Response,
  buildMe: (userId: string) => Promise<MeView>,
): Promise<{ user: MeView }> {
  await assertRegistrationOpen();
  const expired = () => Errors.badRequest('This sign-up session has expired. Please start again with your college email.');
  const now = new Date();

  const signup = await deps.prisma.collegeSignup.findUnique({
    where: { ticketHash: hashToken(input.signupToken) },
    select: { id: true, email: true, collegeId: true, verifiedAt: true, consumedAt: true, ticketExpiresAt: true },
  });
  if (!signup || !signup.verifiedAt || signup.consumedAt || !signup.ticketExpiresAt || signup.ticketExpiresAt <= now) throw expired();

  // Re-derive the college from the confirmed address: the domain may have been
  // withdrawn, or registration closed, since the code was sent.
  const match = await requireOpenCollege(signup.email);
  if (match.college.id !== signup.collegeId) throw expired();

  const problem = checkPasswordPolicy(input.password, { username: input.username, email: signup.email });
  if (problem) throw Errors.field('password', problem);
  const passwordHash = await hashPassword(input.password);

  let userId: string;
  try {
    userId = await deps.prisma.$transaction(async (tx) => {
      const claimed = await tx.collegeSignup.updateMany({ where: { id: signup.id, consumedAt: null }, data: { consumedAt: now } });
      if (claimed.count !== 1) throw expired();
      const user = await tx.user.create({
        data: {
          ...studentAccountData({ email: signup.email, username: input.username, displayName: input.displayName, match, meta }),
          passwordHash,
        },
        select: { id: true },
      });
      return user.id;
    });
  } catch (err) {
    // The transaction rolled back, so the ticket is still good for another try.
    if (isUniqueViolation(err, 'username')) throw Errors.conflict('That username is taken.', { username: ['That username is taken.'] });
    if (isUniqueViolation(err, 'email')) throw Errors.conflict('An account with this email already exists. Log in instead.');
    throw err;
  }

  const device = await resolveDevice(userId, meta, res);
  const session = await createSession(userId, meta, device.deviceId);
  setSessionCookies(res, session);
  await deps.prisma.user.update({ where: { id: userId }, data: { lastLoginAt: now, lastActiveAt: now } });
  await deps.prisma.loginEvent.create({
    data: { userId, deviceId: device.deviceId, success: true, method: 'REGISTER', ip: meta.ip, userAgent: meta.userAgent },
  });
  await audit({
    actorType: 'USER',
    actorId: userId,
    action: 'auth.register',
    entityType: 'USER',
    entityId: userId,
    metadata: { channel: 'college-email', collegeId: match.college.id },
    meta,
  });
  track('signup', userId, { method: 'email' });

  return { user: await buildMe(userId) };
}
