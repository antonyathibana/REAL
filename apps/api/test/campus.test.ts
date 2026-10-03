import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { campusConfig, rateLimits } from '@app/config';
import { batchForYearOfStudy, type CampusView, type MeView, type OnboardingOptionsView, type ProfileView, type UserListItem } from '@app/types';
import {
  PASSWORD,
  anonymous,
  browser,
  createCollege,
  createUser,
  deps,
  eventually,
  follow,
  outbox,
  signedIn,
  startApp,
  stopApp,
  type Browser,
  type Client,
  type TestCollege,
  type TestContext,
} from './support/harness';

/**
 * College sign-up, membership and onboarding, against the real API, database,
 * Redis and worker.
 *
 * The thing under test throughout is one rule: the SERVER decides which
 * college an account belongs to, that it is a student, and that its email is
 * verified — from an address whose owner proved control of it — and nothing a
 * client sends can change any of that.
 */

let ctx: TestContext;
/** The pilot: open for sign-up. */
let pilot: TestCollege;
/** A second college with its own catalogue, not open. Used to try to cross over. */
let other: TestCollege;

beforeAll(async () => {
  ctx = await startApp();
  pilot = await createCollege({ name: 'Pilot College of Arts and Science', shortName: 'PCAS', domain: 'pilot.test' });
  other = await createCollege({
    name: 'Other College',
    shortName: 'OC',
    domain: 'other.test',
    registrationOpen: false,
    departments: { Physics: { 'B.Sc Physics': 3 } },
  });
});
afterAll(stopApp);

const { signup } = campusConfig;
let n = 0;
/** A fresh address at the pilot college. The local part looks like a roll number, as real ones do. */
const address = (domain = pilot.domain) => `21bcs${String((n += 1)).padStart(4, '0')}@${domain}`;
const wrongCode = (code: string) => (code === '000000' ? '000001' : '000000');
const start = (email: string, client: Client = anonymous(ctx)) => client.post('/auth/signup/start', { email });
const verify = (email: string, code: string) => anonymous(ctx).post<{ signupToken: string }>('/auth/signup/verify', { email, code });
const codeFor = async (email: string) => (await outbox(ctx, email, 'college-signup-code')).params.code!;
const signupRows = (email: string) => deps.prisma.collegeSignup.findMany({ where: { email }, orderBy: { createdAt: 'asc' } });
/** Pretend the codes sent to `email` so far were sent `seconds` ago. */
const age = (email: string, seconds: number) =>
  deps.prisma.$executeRaw`UPDATE college_signups SET created_at = created_at - make_interval(secs => ${seconds}) WHERE email = ${email}`;

interface Details {
  username: string;
  displayName: string;
  password: string;
  acceptTerms: true;
}
const details = (username: string): Details => ({ username, displayName: 'Asha Rao', password: PASSWORD, acceptTerms: true });

/** Steps 1 and 2: returns the sign-up token for a confirmed address. */
async function confirmedToken(email: string): Promise<string> {
  expect((await start(email)).status).toBe(200);
  const res = await verify(email, await codeFor(email));
  expect(res.status).toBe(200);
  return res.data.signupToken;
}

/** All three steps, with a cookie-keeping client, as the web app does it. */
async function signUp(username: string, email = address()): Promise<{ b: Browser; me: MeView; email: string }> {
  const signupToken = await confirmedToken(email);
  const b = browser(ctx);
  const res = await b.post<{ user: MeView }>('/auth/signup/complete', { signupToken, ...details(username) });
  expect(res.status).toBe(201);
  return { b, me: res.data.user, email };
}

// =============================================================== the domain ==

describe('which college an email address belongs to', () => {
  it('is decided from the domain: only a verified domain of an active college that is open may sign up', async () => {
    const unverified = await createCollege({ domain: 'unverified.test', domainVerified: false });
    const inactive = await createCollege({ domain: 'inactive.test', status: 'INACTIVE' });

    const refused = [
      'student@gmail.com',
      `student@${other.domain}`, // a real college, but not open
      `student@${unverified.domain}`, // domain not verified
      `student@${inactive.domain}`, // college switched off
      // Look-alikes of the pilot's domain.
      `student@sub.${pilot.domain}`,
      `student@${pilot.domain}.evil.example`,
      `student@not${pilot.domain}`,
    ];
    for (const email of refused) {
      const res = await start(email);
      expect(res.status, email).toBe(400);
      expect(res.error.details?.email?.[0], email).toMatch(/only open to students of Pilot College of Arts and Science/);
      // Refused means refused: nothing is stored and no code exists.
      expect(await signupRows(email), email).toEqual([]);
    }

    // The same address in any letter case is the same address.
    const email = address();
    const res = await start(email.toUpperCase());
    expect(res.status).toBe(200);
    const [row] = await signupRows(email);
    expect(row).toMatchObject({ email, collegeId: pilot.id });
  });

  it('refuses malformed addresses and "+tag" aliases of the same inbox', async () => {
    for (const email of ['', 'student', `@${pilot.domain}`, `student@`, `stu dent@${pilot.domain}`, `"student@${pilot.domain}"@evil.example`]) {
      expect((await start(email)).status, email).toBe(400);
    }
    const aliased = await start(`student+second@${pilot.domain}`);
    expect(aliased.status).toBe(400);
    expect(aliased.error.details?.email?.[0]).toMatch(/\+/);
    expect(await deps.prisma.collegeSignup.count({ where: { email: { contains: '+' } } })).toBe(0);
  });

  it('cannot be told which college, role or verified state to use', async () => {
    const email = address();
    for (const extra of [{ collegeId: other.id }, { collegeId: pilot.id }, { role: 'COLLEGE_ADMIN' }, { verified: true }, { emailVerifiedAt: new Date().toISOString() }]) {
      const res = await anonymous(ctx).post('/auth/signup/start', { email, ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(400);
    }
    expect(await signupRows(email)).toEqual([]);
  });

  it('tells signed-out pages which college is in the beta, and nothing else about it', async () => {
    const config = (await anonymous(ctx).get('/config/public')).data;
    expect(config.campus).toEqual({ college: { name: 'Pilot College of Arts and Science', shortName: 'PCAS' } });
    // No ids and no domains: those are internal.
    expect(JSON.stringify(config)).not.toContain(pilot.id);
    expect(JSON.stringify(config)).not.toContain(pilot.domain);
  });
});

// ================================================================= the code ==

describe('the one-time code', () => {
  it('is six digits, is emailed, and exists on the server only as a keyed hash', async () => {
    const email = address();
    const res = await start(email);
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ sent: true, expiresInSec: signup.codeTtlMinutes * 60, resendInSec: signup.resendCooldownSec });

    const mail = await outbox(ctx, email, 'college-signup-code');
    const code = mail.params.code!;
    expect(code).toMatch(/^\d{6}$/);
    // In the body of the email, never in its subject (subjects show in previews and logs).
    expect(mail.body).toContain(code);
    expect(mail.subject).not.toContain(code);
    // Not in the API response.
    expect(JSON.stringify(res)).not.toContain(code);

    const [row] = await signupRows(email);
    expect(row!.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(code);
    // Keyed and bound to the address: the same code for another address hashes differently,
    // and a plain SHA-256 of the code is not what is stored.
    const { createHash } = await import('node:crypto');
    expect(row!.codeHash).not.toBe(createHash('sha256').update(code).digest('hex'));
    expect(row!.expiresAt.getTime() - row!.createdAt.getTime()).toBeLessThanOrEqual(signup.codeTtlMinutes * 60_000 + 2000);
    // The audit trail records that a code was requested, not the address or the code.
    const trail = JSON.stringify(await deps.prisma.auditLog.findMany({ where: { action: 'auth.signup_code_requested' } }));
    expect(trail).not.toContain(code);
    expect(trail).not.toContain(email);
  });

  it('is burned after five wrong guesses: the sixth fails even when it is right', async () => {
    const email = address();
    await start(email);
    const code = await codeFor(email);
    for (let guess = 1; guess <= signup.maxAttempts; guess += 1) {
      const res = await verify(email, wrongCode(code));
      expect(res.status, `guess ${guess}`).toBe(400);
      expect(res.error.details?.code?.[0]).toMatch(guess < signup.maxAttempts ? /incorrect or has expired/ : /Too many incorrect attempts/);
    }
    expect((await verify(email, code)).status).toBe(400);
    const [row] = await signupRows(email);
    expect(row).toMatchObject({ attempts: signup.maxAttempts, verifiedAt: null, ticketHash: null });
    expect(row!.consumedAt).not.toBeNull();
  });

  it('counts guesses one at a time, so a burst of parallel guesses gets no extra tries', async () => {
    const email = address();
    await start(email);
    const code = await codeFor(email);
    const guesses = Array.from({ length: 40 }, (_, i) => String(100000 + i)).filter((guess) => guess !== code);
    const results = await Promise.all(guesses.map((guess) => verify(email, guess)));
    expect(results.every((r) => r.status === 400)).toBe(true);
    // However the forty requests interleaved, exactly five were counted as
    // guesses — the counter is what admits a guess, so no more than five were
    // ever compared with the real code — and the code is dead.
    const [row] = await signupRows(email);
    expect(row!.attempts).toBe(signup.maxAttempts);
    expect(row!.consumedAt).not.toBeNull();
    expect(row!.verifiedAt).toBeNull();
    expect((await verify(email, code)).status).toBe(400);
  });

  it('expires', async () => {
    const email = address();
    await start(email);
    const code = await codeFor(email);
    await deps.prisma.collegeSignup.updateMany({ where: { email }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await verify(email, code);
    expect(res.status).toBe(400);
    expect(res.error.details?.code?.[0]).toMatch(/incorrect or has expired/);
  });

  it('can be confirmed once, and only for the address it was sent to', async () => {
    const [mine, theirs] = [address(), address()];
    await start(mine);
    await start(theirs);
    const code = await codeFor(mine);
    // Someone else's code does not confirm my neighbour's address.
    if ((await codeFor(theirs)) !== code) expect((await verify(theirs, code)).status).toBe(400);

    expect((await verify(mine, code)).status).toBe(200);
    // Replay.
    expect((await verify(mine, code)).status).toBe(400);
  });

  it('is retired by a newer code', async () => {
    const email = address();
    await start(email);
    const first = await codeFor(email);
    await age(email, signup.resendCooldownSec + 1);
    expect((await start(email)).status).toBe(200);
    const second = await eventually(async () => {
      const mail = (await anonymous(ctx).get<{ template: string; params: Record<string, string> }[]>(`/auth/dev/outbox?to=${encodeURIComponent(email)}`)).data;
      const codes = mail.filter((m) => m.template === 'college-signup-code').map((m) => m.params.code!);
      return codes.length === 2 ? codes.find((c) => c !== first) ?? codes[0] : null;
    }, 'second code');
    if (first !== second) expect((await verify(email, first)).status).toBe(400);
    expect((await verify(email, second)).status).toBe(200);
  });

  it('can be re-sent once a minute and five times an hour, per address', async () => {
    const email = address();
    expect((await start(email)).status).toBe(200);

    // Straight away: no.
    const tooSoon = await start(email);
    expect(tooSoon.status).toBe(429);
    expect(tooSoon.error.code).toBe('RATE_LIMITED');
    expect(Number(tooSoon.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(tooSoon.headers['retry-after'])).toBeLessThanOrEqual(signup.resendCooldownSec);
    expect(await signupRows(email)).toHaveLength(1);

    // After the cooldown: yes, up to the hourly cap.
    for (let sent = 2; sent <= signup.maxCodesPerHour; sent += 1) {
      await age(email, signup.resendCooldownSec + 1);
      expect((await start(email)).status, `code ${sent}`).toBe(200);
    }
    await age(email, signup.resendCooldownSec + 1);
    const capped = await start(email);
    expect(capped.status).toBe(429);
    // The wait is now for the hour to roll over, not for the cooldown.
    expect(Number(capped.headers['retry-after'])).toBeGreaterThan(signup.resendCooldownSec);
    expect(await signupRows(email)).toHaveLength(signup.maxCodesPerHour);

    // Another address is unaffected: the limit is on the mailbox.
    expect((await start(address())).status).toBe(200);
  });

  it('is rate limited per client as well', async () => {
    deps.flags.rateLimit = true;
    try {
      const { limit } = rateLimits.signupStart;
      for (let i = 0; i < limit; i += 1) expect((await start(address())).status).toBe(200);
      const res = await start(address());
      expect(res.status).toBe(429);
      expect(res.error.code).toBe('RATE_LIMITED');
    } finally {
      deps.flags.rateLimit = false;
      const keys = await deps.redis.keys('rl:*');
      if (keys.length) await deps.redis.del(...keys);
    }
  });
});

// ============================================================== the account ==

describe('creating the account', () => {
  it('happens only at the third step, for a confirmed address', async () => {
    const email = address();
    const countUsers = () => deps.prisma.user.count({ where: { email } });

    await start(email);
    expect(await countUsers()).toBe(0);
    const code = await codeFor(email);
    expect((await verify(email, wrongCode(code))).status).toBe(400);
    expect(await countUsers()).toBe(0);
    const { signupToken } = (await verify(email, code)).data;
    // Confirming the address is not having an account.
    expect(await countUsers()).toBe(0);

    const b = browser(ctx);
    const res = await b.post<{ user: MeView }>('/auth/signup/complete', { signupToken, ...details('asha_r') });
    expect(res.status).toBe(201);
    expect(await countUsers()).toBe(1);

    // Verified, a STUDENT, in the college the address belongs to, not yet onboarded.
    expect(res.data.user).toMatchObject({ username: 'asha_r', email, emailVerified: true, contactVerified: true, adminRole: null });
    expect(res.data.user.campus).toEqual({
      college: { id: pilot.id, name: pilot.name, shortName: 'PCAS' },
      role: 'STUDENT',
      onboarded: false,
      department: null,
      course: null,
      batch: null,
      yearOfStudy: null,
    });
    const row = await deps.prisma.user.findUniqueOrThrow({ where: { email }, select: { emailVerifiedAt: true, passwordHash: true, admin: true, membership: true } });
    expect(row.emailVerifiedAt).not.toBeNull();
    expect(row.passwordHash).toMatch(/^\$argon2id\$/);
    expect(row.admin).toBeNull();
    expect(row.membership).toMatchObject({ collegeId: pilot.id, role: 'STUDENT', verifiedDomain: pilot.domain, departmentId: null, onboardedAt: null });

    // Signed in, and able to post straight away: there is no separate verification step.
    expect((await b.get<MeView>('/auth/me')).data.username).toBe('asha_r');
    expect((await b.post('/posts', { content: 'first post' })).status).toBe(201);
    // Nothing secret came back.
    expect(JSON.stringify(res.data)).not.toMatch(/passwordHash|argon2|accessToken|refreshToken|codeHash|ticketHash|signupToken/i);
  });

  it('cannot be reached without the token from a confirmed code', async () => {
    const email = address();
    await start(email);
    const unconfirmed = await signupRows(email);
    expect(unconfirmed[0]!.ticketHash).toBeNull();

    const forged = [
      'x'.repeat(43),
      // What a guessable "email + signature" ticket would look like.
      `${Buffer.from(email).toString('base64url')}.${'0'.repeat(64)}`,
      unconfirmed[0]!.id,
      unconfirmed[0]!.codeHash,
    ];
    for (const signupToken of forged) {
      const res = await anonymous(ctx).post('/auth/signup/complete', { signupToken, ...details('forger') });
      expect(res.status, signupToken.slice(0, 12)).toBe(400);
    }
    // Missing altogether, or the email in its place.
    expect((await anonymous(ctx).post('/auth/signup/complete', details('forger'))).status).toBe(400);
    expect((await anonymous(ctx).post('/auth/signup/complete', { email, ...details('forger') })).status).toBe(400);
    expect(await deps.prisma.user.count({ where: { OR: [{ email }, { username: 'forger' }] } })).toBe(0);
  });

  it('ignores nothing and accepts nothing extra: a body naming a college, a role or a verified flag is refused', async () => {
    const email = address();
    const signupToken = await confirmedToken(email);
    const extras = [{ collegeId: other.id }, { role: 'COLLEGE_ADMIN' }, { adminRole: 'SUPER_ADMIN' }, { emailVerified: true }, { email: `someone@${other.domain}` }, { accountType: 'BUSINESS' }];
    for (const extra of extras) {
      const res = await anonymous(ctx).post('/auth/signup/complete', { signupToken, ...details('tamperer'), ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(400);
    }
    expect(await deps.prisma.user.count({ where: { email } })).toBe(0);

    // The token survived the refused attempts, and an honest request still works.
    const b = browser(ctx);
    const res = await b.post<{ user: MeView }>('/auth/signup/complete', { signupToken, ...details('honest_now') });
    expect(res.status).toBe(201);
    expect(res.data.user.campus).toMatchObject({ college: { id: pilot.id }, role: 'STUDENT' });
    expect(res.data.user.adminRole).toBeNull();
    expect(res.data.user.accountType).toBe('PERSONAL');
  });

  it('uses the token once: a taken username leaves it usable, a created account spends it', async () => {
    await signUp('name_taken');
    const email = address();
    const signupToken = await confirmedToken(email);

    const clash = await anonymous(ctx).post('/auth/signup/complete', { signupToken, ...details('name_taken') });
    expect(clash.status).toBe(409);
    expect(clash.error.details?.username).toBeTruthy();
    const weak = await anonymous(ctx).post('/auth/signup/complete', { signupToken, ...details('free_name'), password: 'free_name_2026' });
    expect(weak.status).toBe(400);
    expect(await deps.prisma.user.count({ where: { email } })).toBe(0);

    expect((await anonymous(ctx).post('/auth/signup/complete', { signupToken, ...details('free_name') })).status).toBe(201);
    // Spent.
    const replay = await anonymous(ctx).post('/auth/signup/complete', { signupToken, ...details('second_account') });
    expect(replay.status).toBe(400);
    expect(await deps.prisma.user.count({ where: { username: 'second_account' } })).toBe(0);
    expect(await deps.prisma.user.count({ where: { email } })).toBe(1);
  });

  it('two requests racing on one token create one account', async () => {
    const email = address();
    const signupToken = await confirmedToken(email);
    const results = await Promise.all(['racer_one', 'racer_two', 'racer_three'].map((username) => anonymous(ctx).post('/auth/signup/complete', { signupToken, ...details(username) })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await deps.prisma.user.count({ where: { email } })).toBe(1);
    expect(await deps.prisma.user.count({ where: { username: { in: ['racer_one', 'racer_two', 'racer_three'] } } })).toBe(1);
  });

  it('expires the token, and checks the college again at the moment the account is created', async () => {
    const late = address();
    const lateToken = await confirmedToken(late);
    await deps.prisma.collegeSignup.updateMany({ where: { email: late }, data: { ticketExpiresAt: new Date(Date.now() - 1000) } });
    expect((await anonymous(ctx).post('/auth/signup/complete', { signupToken: lateToken, ...details('too_late') })).status).toBe(400);

    // The college closes between the code and the account.
    const closing = await createCollege({ domain: 'closing.test' });
    const email = address(closing.domain);
    const signupToken = await confirmedToken(email);
    await deps.prisma.college.update({ where: { id: closing.id }, data: { registrationOpen: false } });
    expect((await anonymous(ctx).post('/auth/signup/complete', { signupToken, ...details('closed_out') })).status).toBe(400);
    // Likewise if its domain is withdrawn.
    await deps.prisma.college.update({ where: { id: closing.id }, data: { registrationOpen: true } });
    await deps.prisma.collegeDomain.updateMany({ where: { collegeId: closing.id }, data: { verifiedAt: null } });
    expect((await anonymous(ctx).post('/auth/signup/complete', { signupToken, ...details('closed_out') })).status).toBe(400);
    expect(await deps.prisma.user.count({ where: { username: { in: ['too_late', 'closed_out'] } } })).toBe(0);
    await deps.redis.del('campus:open-college');
  });

  it('answers the same way for an address that already has an account, and sends it no code', async () => {
    const { email } = await signUp('already_here');
    await age(email, signup.resendCooldownSec + 1);

    const fresh = await start(address());
    const existing = await start(email);
    expect(existing.status).toBe(fresh.status);
    expect(existing.data).toEqual(fresh.data);

    // The owner is told, by email, that they already have an account…
    await outbox(ctx, email, 'college-signup-existing');
    // …and no second code was issued: the only code ever sent to this address is the one they signed up with.
    const mail = (await anonymous(ctx).get<{ template: string }[]>(`/auth/dev/outbox?to=${encodeURIComponent(email)}`)).data;
    expect(mail.filter((m) => m.template === 'college-signup-code')).toHaveLength(1);
    // No guess confirms it, and no second account can be made.
    expect((await verify(email, '123456')).status).toBe(400);
    expect(await deps.prisma.user.count({ where: { email } })).toBe(1);
  });

  it('has no other door: the open registration endpoint is gone', async () => {
    const res = await anonymous(ctx).post('/auth/register', { email: 'anyone@gmail.com', username: 'anyone_at_all', displayName: 'Anyone', password: PASSWORD, acceptTerms: true });
    expect(res.status).toBe(404);
    expect(await deps.prisma.user.count({ where: { username: 'anyone_at_all' } })).toBe(0);
  });

  it('can be paused by staff, at every step', async () => {
    const email = address();
    const signupToken = await confirmedToken(email);
    await deps.prisma.systemConfig.create({ data: { key: 'registration.open', value: false, description: '' } });
    await deps.redis.del('runtime-config');
    try {
      expect((await start(address())).status).toBe(403);
      expect((await anonymous(ctx).post('/auth/signup/complete', { signupToken, ...details('paused_out') })).status).toBe(403);
      expect(await deps.prisma.user.count({ where: { email } })).toBe(0);
    } finally {
      await deps.prisma.systemConfig.delete({ where: { key: 'registration.open' } });
      await deps.redis.del('runtime-config');
    }
  });
});

// ==================================================== changing the address ==

describe('changing a student’s email', () => {
  it('is only possible to another address of their own college', async () => {
    const { b, email } = await signUp('mover');
    for (const next of ['mover@gmail.com', `mover@${other.domain}`, `mover+tag@${pilot.domain}`]) {
      const res = await b.put('/auth/email', { email: next });
      expect(res.status, next).toBe(400);
    }
    expect((await b.get<MeView>('/auth/me')).data).toMatchObject({ email, emailVerified: true });
  });

  it('changes nothing until the new address is confirmed, so nobody can claim a mailbox they do not control', async () => {
    const { b, email } = await signUp('careful_mover');
    const classmate = address(); // an address this student does not own, whose owner has not signed up yet

    expect((await b.put('/auth/email', { email: classmate })).data).toEqual({ sent: true });
    // The account still has its own, verified address, and can still post.
    expect((await b.get<MeView>('/auth/me')).data).toMatchObject({ email, emailVerified: true, contactVerified: true });
    expect((await b.post('/posts', { content: 'still verified' })).status).toBe(201);
    // The classmate's address is not taken: its real owner can still sign up with it.
    expect(await deps.prisma.user.count({ where: { email: classmate } })).toBe(0);
    const owner = await signUp('real_owner', classmate);
    expect(owner.me.email).toBe(classmate);

    // The code that went to the classmate's inbox is now useless to the first student:
    // the address belongs to an account.
    const code = (await outbox(ctx, classmate, 'verify-email')).params.code!;
    const res = await b.post('/auth/email/verify', { code });
    expect(res.status).toBe(409);
    expect((await b.get<MeView>('/auth/me')).data.email).toBe(email);
  });

  it('takes effect once the code sent to the new address is confirmed', async () => {
    const { b, email } = await signUp('real_mover');
    const next = address();
    await b.put('/auth/email', { email: next });
    const code = (await outbox(ctx, next, 'verify-email')).params.code!;
    expect((await b.post('/auth/email/verify', { code: wrongCode(code) })).status).toBe(400);
    expect((await b.post('/auth/email/verify', { code })).data).toEqual({ verified: true });
    expect((await b.get<MeView>('/auth/me')).data).toMatchObject({ email: next, emailVerified: true });
    // Still the same student of the same college.
    expect((await b.get<CampusView>('/campus/me')).data).toMatchObject({ college: { id: pilot.id }, role: 'STUDENT' });
    // The old address is free again; the code cannot be replayed.
    expect(await deps.prisma.user.count({ where: { email } })).toBe(0);
    expect((await b.post('/auth/email/verify', { code })).status).toBe(400);
  });

  it('does not reveal whether an address already has an account', async () => {
    const taken = (await signUp('has_account')).email;
    const { b } = await signUp('prober');
    const free = address();
    const a = await b.put('/auth/email', { email: taken });
    const c = await b.put('/auth/email', { email: free });
    expect(a.status).toBe(200);
    expect(a.data).toEqual(c.data);
    // The owner of the taken address is not sent a code they did not ask for.
    await outbox(ctx, free, 'verify-email');
    const mail = (await anonymous(ctx).get<{ template: string }[]>(`/auth/dev/outbox?to=${encodeURIComponent(taken)}`)).data;
    expect(mail.filter((m) => m.template === 'verify-email')).toEqual([]);
  });
});

// =============================================================== onboarding ==

describe('onboarding', () => {
  const cs = () => pilot.departments['Computer Science']!;
  const management = () => pilot.departments.Management!;
  const physics = () => other.departments.Physics!;

  it('offers the student’s own college, and nothing of any other', async () => {
    const { b } = await signUp('fresher_one');
    const options = (await b.get<OnboardingOptionsView>('/campus/onboarding')).data;
    expect(options.college).toEqual({ id: pilot.id, name: pilot.name, shortName: 'PCAS' });
    expect(options.departments.map((d) => d.name)).toEqual(['Computer Science', 'Management']);
    expect(options.departments[0]!.courses.map((c) => c.name).sort()).toEqual(['B.Sc Computer Science', 'BCA']);
    const body = JSON.stringify(options);
    expect(body).not.toContain('Physics');
    expect(body).not.toContain(other.id);
    expect(body).not.toContain(physics().id);

    // Switched-off departments and courses are not offered either.
    await deps.prisma.course.update({ where: { id: cs().courses.BCA!.id }, data: { isActive: false } });
    try {
      const fewer = (await b.get<OnboardingOptionsView>('/campus/onboarding')).data;
      expect(fewer.departments[0]!.courses.map((c) => c.name)).toEqual(['B.Sc Computer Science']);
      // …and cannot be chosen by id.
      const res = await b.post('/campus/onboarding', { departmentId: cs().id, courseId: cs().courses.BCA!.id, yearOfStudy: 1 });
      expect(res.status).toBe(400);
    } finally {
      await deps.prisma.course.update({ where: { id: cs().courses.BCA!.id }, data: { isActive: true } });
    }
  });

  it('refuses a department, a course or a year that is not the student’s to choose', async () => {
    const { b, email } = await signUp('fresher_two');
    const membership = () => deps.prisma.collegeMembership.findFirstOrThrow({ where: { user: { email } } });
    const before = await membership();
    const bsc = cs().courses['B.Sc Computer Science']!;

    const attempts: [string, Record<string, unknown>, string | null][] = [
      ['department and course of another college', { departmentId: physics().id, courseId: physics().courses['B.Sc Physics']!.id, yearOfStudy: 1 }, 'departmentId'],
      ['course of another college', { departmentId: cs().id, courseId: physics().courses['B.Sc Physics']!.id, yearOfStudy: 1 }, 'courseId'],
      ['department of another college', { departmentId: physics().id, courseId: bsc.id, yearOfStudy: 1 }, 'departmentId'],
      ['a course from a different department of the same college', { departmentId: cs().id, courseId: management().courses.MBA!.id, yearOfStudy: 1 }, 'courseId'],
      ['a year beyond the course', { departmentId: cs().id, courseId: bsc.id, yearOfStudy: bsc.durationYears + 1 }, 'yearOfStudy'],
      ['year zero', { departmentId: cs().id, courseId: bsc.id, yearOfStudy: 0 }, 'yearOfStudy'],
      ['a fractional year', { departmentId: cs().id, courseId: bsc.id, yearOfStudy: 1.5 }, 'yearOfStudy'],
      ['a college id', { departmentId: cs().id, courseId: bsc.id, yearOfStudy: 1, collegeId: other.id }, null],
      ['a role', { departmentId: cs().id, courseId: bsc.id, yearOfStudy: 1, role: 'COLLEGE_ADMIN' }, null],
      ['a batch id', { departmentId: cs().id, courseId: bsc.id, yearOfStudy: 1, batchId: bsc.id }, null],
      ['ids that are not ids', { departmentId: 'computer-science', courseId: "' OR 1=1 --", yearOfStudy: 1 }, 'departmentId'],
      ['ids that do not exist', { departmentId: '0199a1b2-0000-7000-8000-000000000001', courseId: bsc.id, yearOfStudy: 1 }, 'departmentId'],
      ['nothing', {}, 'departmentId'],
    ];
    for (const [what, body, field] of attempts) {
      const res = await b.post('/campus/onboarding', body);
      expect(res.status, what).toBe(400);
      if (field) expect(Object.keys(res.error.details ?? {}), what).toContain(field);
      expect(await membership(), `membership after: ${what}`).toEqual(before);
    }
    // A department of another college is refused exactly like one that does not exist: no oracle.
    const foreign = await b.post('/campus/onboarding', { departmentId: physics().id, courseId: bsc.id, yearOfStudy: 1 });
    const missing = await b.post('/campus/onboarding', { departmentId: '0199a1b2-0000-7000-8000-000000000001', courseId: bsc.id, yearOfStudy: 1 });
    expect(foreign.error.message).toBe(missing.error.message);
  });

  it('records department, course and batch, derives the year, and leaves the role alone', async () => {
    const { b, email } = await signUp('fresher_three');
    const bsc = cs().courses['B.Sc Computer Science']!;
    const res = await b.post<CampusView>('/campus/onboarding', { departmentId: cs().id, courseId: bsc.id, yearOfStudy: 2 });
    expect(res.status).toBe(200);
    const years = batchForYearOfStudy(2, bsc.durationYears)!;
    expect(res.data).toEqual({
      college: { id: pilot.id, name: pilot.name, shortName: 'PCAS' },
      role: 'STUDENT',
      onboarded: true,
      department: { id: cs().id, name: 'Computer Science' },
      course: { id: bsc.id, name: 'B.Sc Computer Science', durationYears: 3 },
      batch: years,
      yearOfStudy: 2,
    });
    expect((await b.get<MeView>('/auth/me')).data.campus).toEqual(res.data);
    expect((await b.get<CampusView>('/campus/me')).data).toEqual(res.data);

    // A classmate of the same year lands in the same batch row; a different year gets another.
    const mate = await signUp('fresher_four');
    await mate.b.post('/campus/onboarding', { departmentId: cs().id, courseId: bsc.id, yearOfStudy: 2 });
    const senior = await signUp('fresher_five');
    await senior.b.post('/campus/onboarding', { departmentId: cs().id, courseId: bsc.id, yearOfStudy: 3 });
    const batchOf = async (address: string) => (await deps.prisma.collegeMembership.findFirstOrThrow({ where: { user: { email: address } } })).batchId;
    expect(await batchOf(mate.email)).toBe(await batchOf(email));
    expect(await batchOf(senior.email)).not.toBe(await batchOf(email));
    expect(await deps.prisma.batch.count({ where: { courseId: bsc.id } })).toBe(2);
  });

  it('lets a student correct a mistake later, with the same checks', async () => {
    const { b, email } = await signUp('fresher_six');
    const bsc = cs().courses['B.Sc Computer Science']!;
    await b.post('/campus/onboarding', { departmentId: cs().id, courseId: bsc.id, yearOfStudy: 1 });
    const onboardedAt = (await deps.prisma.collegeMembership.findFirstOrThrow({ where: { user: { email } } })).onboardedAt;

    // Already onboarded does not mean unchecked.
    const sneaky = await b.post('/campus/onboarding', { departmentId: physics().id, courseId: physics().courses['B.Sc Physics']!.id, yearOfStudy: 1 });
    expect(sneaky.status).toBe(400);
    expect((await b.get<CampusView>('/campus/me')).data).toMatchObject({ department: { name: 'Computer Science' }, yearOfStudy: 1 });

    const fixed = await b.post<CampusView>('/campus/onboarding', { departmentId: management().id, courseId: management().courses.MBA!.id, yearOfStudy: 2 });
    expect(fixed.status).toBe(200);
    expect(fixed.data).toMatchObject({ role: 'STUDENT', onboarded: true, department: { name: 'Management' }, course: { name: 'MBA' }, yearOfStudy: 2 });
    const row = await deps.prisma.collegeMembership.findFirstOrThrow({ where: { user: { email } } });
    expect(row.onboardedAt).toEqual(onboardedAt);
    expect(row.collegeId).toBe(pilot.id);
  });

  it('is for students: an account with no membership has no campus', async () => {
    const staff = await signedIn(ctx, { adminRole: 'SUPER_ADMIN' });
    expect((await staff.get('/campus/me')).data).toBeNull();
    expect((await staff.get('/campus/onboarding')).status).toBe(403);
    const res = await staff.post('/campus/onboarding', { departmentId: cs().id, courseId: cs().courses.BCA!.id, yearOfStudy: 1 });
    expect(res.status).toBe(403);
    expect(await deps.prisma.collegeMembership.count({ where: { userId: staff.user.id } })).toBe(0);
    // Being staff is not being a student, and the reverse: a student has no staff role.
    expect((await signUp('not_staff')).me.adminRole).toBeNull();
  });

  it('needs a session', async () => {
    for (const [method, path] of [['get', '/campus/me'], ['get', '/campus/onboarding'], ['post', '/campus/onboarding']] as const) {
      expect((await anonymous(ctx)[method](path)).status, `${method} ${path}`).toBe(401);
    }
  });
});

// ============================================================= the database ==

describe('the database, independently of the code', () => {
  const cs = () => pilot.departments['Computer Science']!;
  const physics = () => other.departments.Physics!;

  it('refuses a membership that points into another college', async () => {
    const student = await createUser({ college: pilot });
    const update = (data: Record<string, unknown>) => deps.prisma.collegeMembership.update({ where: { userId: student.id }, data: data as never });
    const bsc = cs().courses['B.Sc Computer Science']!;
    const otherBatch = await deps.prisma.batch.create({ data: { collegeId: other.id, courseId: physics().courses['B.Sc Physics']!.id, startYear: 2025, endYear: 2028 } });
    const ownBatch = await deps.prisma.batch.upsert({
      where: { courseId_startYear: { courseId: bsc.id, startYear: 2024 } },
      create: { collegeId: pilot.id, courseId: bsc.id, startYear: 2024, endYear: 2027 },
      update: {},
    });

    // A department of another college.
    await expect(update({ departmentId: physics().id })).rejects.toThrow();
    // A course of another college, behind a department of one's own.
    await expect(update({ departmentId: cs().id, courseId: physics().courses['B.Sc Physics']!.id })).rejects.toThrow();
    // A course with no department (which would dodge the foreign key).
    await expect(update({ courseId: bsc.id })).rejects.toThrow();
    // A batch of another college's course.
    await expect(update({ departmentId: cs().id, courseId: bsc.id, batchId: otherBatch.id })).rejects.toThrow();
    // A batch with no course.
    await expect(update({ batchId: ownBatch.id })).rejects.toThrow();
    // "Onboarded" without the three things that means.
    await expect(update({ onboardedAt: new Date() })).rejects.toThrow();
    await expect(update({ departmentId: cs().id, onboardedAt: new Date() })).rejects.toThrow();
    // Moving the whole membership to another college while keeping this one's department.
    await update({ departmentId: cs().id, courseId: bsc.id, batchId: ownBatch.id, onboardedAt: new Date() });
    await expect(update({ collegeId: other.id })).rejects.toThrow();

    const row = await deps.prisma.collegeMembership.findUniqueOrThrow({ where: { userId: student.id } });
    expect(row).toMatchObject({ collegeId: pilot.id, departmentId: cs().id, courseId: bsc.id, batchId: ownBatch.id });
  });

  it('refuses a course or a batch that straddles two colleges', async () => {
    await expect(deps.prisma.course.create({ data: { collegeId: other.id, departmentId: cs().id, name: 'Smuggled course', durationYears: 3 } })).rejects.toThrow();
    await expect(deps.prisma.batch.create({ data: { collegeId: other.id, courseId: cs().courses.BCA!.id, startYear: 2026, endYear: 2029 } })).rejects.toThrow();
    await expect(deps.prisma.course.create({ data: { collegeId: pilot.id, departmentId: cs().id, name: 'Endless course', durationYears: 40 } })).rejects.toThrow();
    await expect(deps.prisma.batch.create({ data: { collegeId: pilot.id, courseId: cs().courses.BCA!.id, startYear: 2029, endYear: 2026 } })).rejects.toThrow();
  });

  it('allows one membership per account, one account per address, and one college per domain', async () => {
    const student = await createUser({ college: pilot });
    await expect(deps.prisma.collegeMembership.create({ data: { userId: student.id, collegeId: other.id, verifiedDomain: other.domain } })).rejects.toThrow();
    await expect(deps.prisma.user.create({ data: { username: 'same_address', email: student.email } })).rejects.toThrow();
    await expect(deps.prisma.collegeDomain.create({ data: { collegeId: other.id, domain: pilot.domain, verifiedAt: new Date() } })).rejects.toThrow();
    // Domains are stored lower-case, so "PILOT.TEST" cannot be registered as a second domain.
    await expect(deps.prisma.collegeDomain.create({ data: { collegeId: other.id, domain: pilot.domain.toUpperCase() } })).rejects.toThrow();
    await expect(deps.prisma.collegeDomain.create({ data: { collegeId: other.id, domain: 'not a domain' } })).rejects.toThrow();
  });
});

// ================================================================== privacy ==

describe('what other people can see', () => {
  it('never includes a student’s college email, in any response about them', async () => {
    const target = await signedIn(ctx, { username: 'private_email', displayName: 'Meera Private', college: pilot, academic: { department: 'Computer Science', course: 'BCA', yearOfStudy: 1 } });
    const viewer = await signedIn(ctx, { college: pilot, academic: { department: 'Computer Science', course: 'BCA', yearOfStudy: 1 } });
    const post = (await target.must<{ id: string }>('post', '/posts', { content: 'A post by someone with a private email #privacycheck' })).id;
    await target.must('post', `/posts/${post}/comments`, { content: 'and a comment' });
    await target.must('post', `/posts/${post}/like`);
    await follow(target, viewer.user);
    await follow(viewer, target.user);
    const conversation = await target.must<{ id: string }>('post', '/conversations', { type: 'DIRECT', userIds: [viewer.user.id] });
    await target.must('post', `/conversations/${conversation.id}/messages`, { content: 'hello' });

    const paths = [
      `/users/${target.user.username}`,
      `/users/${target.user.username}/posts`,
      `/users/${target.user.username}/followers`,
      `/users/${target.user.username}/following`,
      `/users/${viewer.user.username}/followers`,
      `/search?q=${target.user.username}&type=users`,
      '/search?q=Meera',
      '/search?q=privacycheck&type=posts',
      '/suggestions/users?limit=30',
      '/explore',
      `/posts/${post}`,
      `/posts/${post}/comments`,
      `/posts/${post}/likes`,
      '/feed/following',
      '/feed/for-you',
      '/feed/trending',
      '/hashtags/privacycheck/posts',
      '/notifications',
      '/conversations',
      `/conversations/${conversation.id}`,
      `/conversations/${conversation.id}/messages`,
    ];
    const local = target.user.email.split('@')[0]!;
    for (const path of paths) {
      const res = await viewer.get(path);
      expect(res.status, path).toBe(200);
      const body = JSON.stringify(res.data);
      expect(body, path).not.toContain(target.user.email);
      expect(body, path).not.toContain(local);
      expect(body, path).not.toMatch(/"email"\s*:\s*"/);
      expect(body, path).not.toMatch(/passwordHash|"phone"\s*:\s*"|verifiedDomain/);
    }
    // The paths above really did return the target: sanity-check a few.
    expect(JSON.stringify((await viewer.get(`/users/${target.user.username}/followers`)).data)).toContain(viewer.user.username);
    expect(JSON.stringify((await viewer.get('/notifications')).data)).toContain('private_email');
    // The owner, and only the owner, sees it.
    expect((await target.get<MeView>('/auth/me')).data.email).toBe(target.user.email);
  });

  it('shows college, course and year to students of the same college only, and lets the owner hide them', async () => {
    const owner = await signedIn(ctx, { college: pilot, academic: { department: 'Management', course: 'MBA', yearOfStudy: 2 } });
    const classmate = await signedIn(ctx, { college: pilot });
    const outsider = await signedIn(ctx, { college: other, academic: { department: 'Physics', course: 'B.Sc Physics', yearOfStudy: 1 } });
    const staff = await signedIn(ctx, { adminRole: 'MODERATOR' });
    const campusSeenBy = async (viewer: Client) => (await viewer.get<ProfileView>(`/users/${owner.user.username}`)).data.campus;
    const batch = batchForYearOfStudy(2, 2)!;
    const full = { college: pilot.name, department: 'Management', course: 'MBA', batch: `${batch.startYear}–${batch.endYear}`, yearOfStudy: 2 };

    expect(await campusSeenBy(owner)).toEqual(full);
    expect(await campusSeenBy(classmate)).toEqual(full);
    // Outside the college: nothing, not even which college.
    expect(await campusSeenBy(outsider)).toBeNull();
    expect(await campusSeenBy(staff)).toBeNull();

    expect((await owner.patch('/users/me/privacy', { showAcademicInfo: false })).data.showAcademicInfo).toBe(false);
    expect(await campusSeenBy(classmate)).toEqual({ college: pilot.name, department: null, course: null, batch: null, yearOfStudy: null });
    expect(await campusSeenBy(outsider)).toBeNull();
    // The owner still sees their own.
    expect(await campusSeenBy(owner)).toEqual(full);
  });

  it('offers nothing about students to someone who is not signed in', async () => {
    const student = await signedIn(ctx, { college: pilot });
    const post = (await student.must<{ id: string }>('post', '/posts', { content: 'for students only' })).id;
    const paths = [
      `/users/${student.user.username}`,
      `/users/${student.user.username}/posts`,
      `/users/${student.user.username}/followers`,
      `/users/${student.user.username}/following`,
      `/posts/${post}`,
      `/posts/${post}/comments`,
      `/posts/${post}/likes`,
      `/posts/${post}/quotes`,
      '/explore',
      '/explore/recommended',
      '/feed/trending',
      '/reels/feed',
      '/hashtags/trending',
      '/hashtags/anything',
      '/hashtags/anything/posts',
      '/search?q=students',
      '/suggestions/users',
    ];
    for (const path of paths) {
      const res = await anonymous(ctx).get(path);
      expect(res.status, path).toBe(401);
      expect(JSON.stringify(res), path).not.toContain(student.user.username);
    }
    expect((await anonymous(ctx).post(`/posts/${post}/share`)).status).toBe(401);
  });
});

// ============================================================== suggestions ==

describe('people you may know', () => {
  it('puts classmates first, says truthfully why, and respects what people have hidden', async () => {
    const college = await createCollege({ name: 'Suggestion College', shortName: 'SC', domain: 'suggest.test', registrationOpen: false });
    const student = (academic?: { department: string; course: string; yearOfStudy: number }) => signedIn(ctx, { college, academic });
    const me = await student({ department: 'Computer Science', course: 'B.Sc Computer Science', yearOfStudy: 2 });
    const sameBatch = await student({ department: 'Computer Science', course: 'B.Sc Computer Science', yearOfStudy: 2 });
    const sameCourse = await student({ department: 'Computer Science', course: 'B.Sc Computer Science', yearOfStudy: 1 });
    const sameDepartment = await student({ department: 'Computer Science', course: 'BCA', yearOfStudy: 2 });
    const elsewhere = await student({ department: 'Management', course: 'MBA', yearOfStudy: 1 });
    const notOnboarded = await student();
    const hidden = await student({ department: 'Computer Science', course: 'B.Sc Computer Science', yearOfStudy: 2 });
    await hidden.must('patch', '/users/me/privacy', { showAcademicInfo: false });
    const undiscoverable = await student({ department: 'Computer Science', course: 'B.Sc Computer Science', yearOfStudy: 2 });
    await undiscoverable.must('patch', '/users/me/privacy', { searchVisible: false });
    const followed = await student({ department: 'Computer Science', course: 'B.Sc Computer Science', yearOfStudy: 2 });
    await follow(me, followed.user);
    const blocked = await student({ department: 'Computer Science', course: 'B.Sc Computer Science', yearOfStudy: 2 });
    await me.must('post', `/users/${blocked.user.id}/block`);
    // A student of another college is not a classmate, whatever their course is called.
    const outsider = await signedIn(ctx, { college: pilot, academic: { department: 'Computer Science', course: 'B.Sc Computer Science', yearOfStudy: 2 } });

    const list = (await me.get<UserListItem[]>('/suggestions/users?limit=30')).data;
    const reasons = new Map(list.map((u) => [u.id, u.reason]));

    // Classmates lead, closest first.
    expect(list.slice(0, 3).map((u) => u.id)).toEqual([sameBatch.user.id, sameCourse.user.id, sameDepartment.user.id]);
    expect(reasons.get(sameBatch.user.id)).toBe('In your batch · B.Sc Computer Science');
    expect(reasons.get(sameCourse.user.id)).toBe('Same course · B.Sc Computer Science');
    expect(reasons.get(sameDepartment.user.id)).toBe('Same department · Computer Science');
    // The rest of the college follows, described only as that.
    expect(reasons.get(elsewhere.user.id)).toBe('At SC');
    expect(reasons.get(notOnboarded.user.id)).toBe('At SC');
    // Someone who hid their course is still at the college, but is not outed as a batchmate.
    expect(reasons.get(hidden.user.id)).toBe('At SC');
    expect(list.findIndex((u) => u.id === hidden.user.id)).toBeGreaterThan(2);
    // Never: yourself, people you follow or blocked, people who opted out, or another college.
    for (const absent of [me, followed, blocked, undiscoverable, outsider]) expect(reasons.has(absent.user.id), absent.user.username).toBe(false);
    // No invented social proof: nobody here is "followed by people you follow".
    expect([...reasons.values()].some((reason) => /Followed by/.test(reason ?? ''))).toBe(false);

    // A real mutual connection is reported as exactly that, with a true count.
    await follow(followed, elsewhere.user);
    await deps.redis.del(`suggest:users:${me.user.id}`);
    const again = (await me.get<UserListItem[]>('/suggestions/users?limit=30')).data;
    expect(again.find((u) => u.id === elsewhere.user.id)?.reason).toBe('Followed by 1 person you follow');
  });
});
