import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lockoutPolicy } from '@app/config';
import type { MeView, SessionView } from '@app/types';
import { PASSWORD, anonymous, browser, createCollege, createUser, deps, outbox, signedIn, startApp, stopApp, type TestCollege, type TestContext } from './support/harness';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await startApp();
});
afterAll(stopApp);

const NEW_PASSWORD = 'Another-strong-pass-2';

function tokenFromLink(body: string): string {
  const match = /[?&]token=([A-Za-z0-9_-]+)/.exec(body);
  if (!match) throw new Error(`no token link in: ${body}`);
  return match[1]!;
}

describe('college email sign-up (3-step OTP)', () => {
  let college: TestCollege;

  beforeAll(async () => {
    college = await createCollege({ name: 'Signup Test College', domain: 'signup.test' });
  });

  it('rejects unsupported domains and validates the email format', async () => {
    const anon = anonymous(ctx);
    expect((await anon.post('/auth/signup/start', { email: 'user@gmail.com' })).status).toBe(400);
    expect((await anon.post('/auth/signup/start', { email: 'not-an-email' })).status).toBe(400);
    // Missing email.
    expect((await anon.post('/auth/signup/start', {})).status).toBe(400);
  });

  it('sends an OTP to a supported college email', async () => {
    const email = `otp_send@${college.domain}`;
    const res = await anonymous(ctx).post('/auth/signup/start', { email });
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ sent: true, expiresInSec: expect.any(Number) });
    // Code arrives in the DEVELOPMENT ONLY outbox.
    const mail = await outbox(ctx, email, 'college-signup-code');
    expect(mail.params.code).toMatch(/^\d{6}$/);
    // Code is never in the subject (avoid leaking it in notification previews).
    expect(mail.subject).not.toContain(mail.params.code);
  });

  it('completes the full 3-step signup and verifies the college email immediately', async () => {
    // Each step uses a fresh email to stay clear of the resend cooldown.
    const email = `asha_full@${college.domain}`;
    const anon = anonymous(ctx);
    await anon.post('/auth/signup/start', { email });
    const mail = await outbox(ctx, email, 'college-signup-code');
    const code = mail.params.code!;

    // Wrong code is rejected; college name is returned with the token.
    const wrong = code === '123456' ? '654321' : '123456';
    expect((await anon.post('/auth/signup/verify', { email, code: wrong })).status).toBe(400);
    const verify = await anon.post('/auth/signup/verify', { email, code });
    expect(verify.status).toBe(200);
    expect(verify.data.college.name).toBe(college.name);
    const { signupToken } = verify.data;

    // Code is single-use.
    expect((await anon.post('/auth/signup/verify', { email, code })).status).toBe(400);

    const b = browser(ctx);
    const res = await b.post<{ user: MeView }>('/auth/signup/complete', {
      signupToken,
      username: 'asha_signup',
      displayName: 'Asha Signup',
      password: PASSWORD,
      acceptTerms: true,
    });
    expect(res.status).toBe(201);
    // College email is verified at account creation — no separate verify step needed.
    expect(res.data.user).toMatchObject({ username: 'asha_signup', emailVerified: true, contactVerified: true });
    // Credentials never in a response.
    expect(JSON.stringify(res.data)).not.toMatch(/passwordHash|argon2|accessToken|refreshToken/i);

    // Session cookies: HttpOnly access + refresh, readable CSRF.
    const cookies = ([] as string[]).concat(res.headers['set-cookie'] as unknown as string[]);
    expect(cookies.find((c) => c.startsWith('real_at='))).toMatch(/HttpOnly/i);
    expect(cookies.find((c) => c.startsWith('real_rt='))).toMatch(/HttpOnly/i);
    expect(cookies.find((c) => c.startsWith('real_csrf='))).not.toMatch(/HttpOnly/i);

    // Can post immediately (email already verified).
    expect((await b.post('/posts', { content: 'hello #real' })).status).toBe(201);

    // Consent recorded.
    const consents = await deps.prisma.consentRecord.findMany({ where: { user: { username: 'asha_signup' } }, select: { purpose: true } });
    expect(consents.map((c) => c.purpose).sort()).toEqual(['PRIVACY_POLICY', 'TERMS_OF_SERVICE']);
  });

  it('stores only an argon2 password hash', async () => {
    const row = await deps.prisma.user.findUniqueOrThrow({ where: { username: 'asha_signup' }, select: { passwordHash: true } });
    expect(row.passwordHash).toMatch(/^\$argon2id\$/);
    expect(row.passwordHash).not.toContain(PASSWORD);
  });

  it('rejects a duplicate username and treats a consumed token as expired', async () => {
    const email = `fresh_dup@${college.domain}`;
    const anon = anonymous(ctx);
    await anon.post('/auth/signup/start', { email });
    const mail = await outbox(ctx, email, 'college-signup-code');
    const { signupToken } = (await anon.post('/auth/signup/verify', { email, code: mail.params.code! })).data;

    // Duplicate username is rejected; unique constraint rolls back so the token remains valid.
    expect((await anon.post('/auth/signup/complete', { signupToken, username: 'asha_signup', displayName: 'Fresh', password: PASSWORD, acceptTerms: true })).status).toBe(409);
    // Different username succeeds.
    expect((await anon.post('/auth/signup/complete', { signupToken, username: 'fresh_signup', displayName: 'Fresh', password: PASSWORD, acceptTerms: true })).status).toBe(201);
    // Token is now consumed — replay is rejected.
    expect((await anon.post('/auth/signup/complete', { signupToken, username: 'fresh_2', displayName: 'Fresh 2', password: PASSWORD, acceptTerms: true })).status).toBe(400);
  });

  it('can be closed by staff through runtime configuration', async () => {
    await deps.prisma.systemConfig.create({ data: { key: 'registration.open', value: false, description: '' } });
    await deps.redis.del('runtime-config');
    expect((await anonymous(ctx).post('/auth/signup/start', { email: `late@${college.domain}` })).status).toBe(403);
    await deps.prisma.systemConfig.delete({ where: { key: 'registration.open' } });
    await deps.redis.del('runtime-config');
  });
});

describe('email OTP verification', () => {
  it('verifies an unconfirmed address with a 6-digit code', async () => {
    const user = await createUser({ verified: false });
    const b = browser(ctx);
    await b.post('/auth/login', { identifier: user.username, password: PASSWORD });

    // Posting is gated until the email is confirmed.
    expect((await b.post('/posts', { content: 'unverified' })).status).toBe(403);
    expect((await b.post('/posts', { content: 'unverified' })).error.code).toBe('CONTACT_NOT_VERIFIED');

    // Request the code.
    expect((await b.post('/auth/email/resend')).data).toEqual({ sent: true });
    const mail = await outbox(ctx, user.email, 'verify-email');
    expect(mail.params.code).toMatch(/^\d{6}$/);
    // Code is not leaked in the subject line.
    expect(mail.subject).not.toContain(mail.params.code);

    // Wrong code is rejected.
    const wrong = mail.params.code === '123456' ? '654321' : '123456';
    expect((await b.post('/auth/email/verify', { code: wrong })).status).toBe(400);

    // Correct code verifies the address.
    expect((await b.post('/auth/email/verify', { code: mail.params.code })).data).toEqual({ verified: true });
    expect((await b.get<MeView>('/auth/me')).data).toMatchObject({ emailVerified: true, contactVerified: true });

    // Code is single-use.
    expect((await b.post('/auth/email/verify', { code: mail.params.code })).status).toBe(400);

    // Can now post.
    expect((await b.post('/posts', { content: 'verified #done' })).status).toBe(201);
  });

  it('requires authentication', async () => {
    expect((await anonymous(ctx).post('/auth/email/verify', { code: '123456' })).status).toBe(401);
  });
});

describe('phone OTP verification', () => {
  it('adds a mobile number and verifies it with a 6-digit SMS code', async () => {
    const user = await createUser();
    const b = browser(ctx);
    await b.post('/auth/login', { identifier: user.username, password: PASSWORD });

    // Add a phone number.
    expect((await b.put('/auth/phone', { phone: '98765 43210' })).data).toEqual({ sent: true });
    const sms = await outbox(ctx, '+919876543210', 'phone-otp');
    expect(sms.params.code).toMatch(/^\d{6}$/);

    // Wrong code rejected.
    expect((await b.post('/auth/phone/verify', { code: '000000' })).status).toBe(400);
    // Correct code verifies.
    expect((await b.post('/auth/phone/verify', { code: sms.params.code })).data).toEqual({ verified: true });
    expect((await b.get<MeView>('/auth/me')).data.phoneVerified).toBe(true);
  });
});

describe('login, refresh and logout', () => {
  it('signs in by username, email or @handle and rejects bad credentials identically', async () => {
    const user = await createUser({ username: 'login_user' });
    for (const identifier of ['login_user', '@login_user', user.email.toUpperCase()]) {
      const res = await browser(ctx).post('/auth/login', { identifier, password: PASSWORD });
      expect(res.status, identifier).toBe(200);
      expect(res.data.user.id).toBe(user.id);
    }
    const wrongPassword = await anonymous(ctx).post('/auth/login', { identifier: 'login_user', password: 'not-the-password' });
    const unknownUser = await anonymous(ctx).post('/auth/login', { identifier: 'nobody_here', password: 'not-the-password' });
    expect(wrongPassword.status).toBe(401);
    expect(unknownUser.status).toBe(401);
    // Same code and message: the response does not reveal which accounts exist.
    expect(wrongPassword.error.code).toBe(unknownUser.error.code);
    expect(wrongPassword.error.message).toBe(unknownUser.error.message);
  });

  it('rotates the refresh token and treats reuse of an old one as theft', async () => {
    const user = await createUser();
    const b = browser(ctx);
    await b.post('/auth/login', { identifier: user.username, password: PASSWORD });
    const firstRefresh = b.cookie('real_rt')!;

    const rotated = await b.post('/auth/refresh');
    expect(rotated.status).toBe(200);
    expect(rotated.data.user.id).toBe(user.id);
    expect(b.cookie('real_rt')).not.toBe(firstRefresh);
    expect((await b.get('/auth/me')).status).toBe(200);

    // Replay the superseded token well outside the concurrency grace window.
    await deps.prisma.userSession.updateMany({ where: { userId: user.id }, data: { rotatedAt: new Date(Date.now() - 5 * 60_000) } });
    const thief = browser(ctx);
    thief.setCookie('real_rt', firstRefresh);
    thief.setCookie('real_csrf', b.cookie('real_csrf')!);
    const replay = await thief.post('/auth/refresh');
    expect(replay.status).toBe(401);
    // The whole session is revoked, so the legitimate browser is signed out too.
    expect((await b.get('/auth/me')).status).toBe(401);
    expect((await b.post('/auth/refresh')).status).toBe(401);
  });

  it('refuses refresh without a cookie', async () => {
    expect((await anonymous(ctx).post('/auth/refresh')).status).toBe(401);
  });

  it('logout ends the session server-side, not just in the browser', async () => {
    const user = await createUser();
    const b = browser(ctx);
    await b.post('/auth/login', { identifier: user.username, password: PASSWORD });
    const access = b.cookie('real_at')!;
    expect((await b.post('/auth/logout')).data).toEqual({ loggedOut: true });
    expect(b.cookie('real_at')).toBeUndefined();
    expect(b.cookie('real_rt')).toBeUndefined();

    // The old access token is rejected even though it has not expired.
    const replay = browser(ctx);
    replay.setCookie('real_at', access);
    expect((await replay.get('/auth/me')).status).toBe(401);
  });

  it('lists sessions, revokes one, and logs out everywhere', async () => {
    const user = await createUser();
    const laptop = browser(ctx);
    const phone = browser(ctx);
    await laptop.post('/auth/login', { identifier: user.username, password: PASSWORD });
    await phone.post('/auth/login', { identifier: user.username, password: PASSWORD });

    const sessions = (await laptop.get<SessionView[]>('/auth/sessions')).data;
    expect(sessions).toHaveLength(2);
    expect(sessions.filter((s) => s.current)).toHaveLength(1);
    const other = sessions.find((s) => !s.current)!;

    // Another account cannot revoke this session.
    const stranger = await signedIn(ctx);
    expect((await stranger.delete(`/auth/sessions/${other.id}`)).status).toBe(404);

    expect((await laptop.delete(`/auth/sessions/${other.id}`)).status).toBe(200);
    expect((await phone.get('/auth/me')).status).toBe(401);
    expect((await laptop.get('/auth/me')).status).toBe(200);

    await phone.post('/auth/login', { identifier: user.username, password: PASSWORD });
    const all = await laptop.post('/auth/logout-all');
    expect(all.data.sessions).toBe(2);
    expect((await laptop.get('/auth/me')).status).toBe(401);
    expect((await phone.get('/auth/me')).status).toBe(401);
  });

  it('records login activity for the account owner', async () => {
    const user = await createUser();
    await anonymous(ctx).post('/auth/login', { identifier: user.username, password: 'wrong-password-1' });
    const b = browser(ctx);
    await b.post('/auth/login', { identifier: user.username, password: PASSWORD });
    const events = (await b.get('/auth/login-activity')).data as { success: boolean; method: string }[];
    expect(events.some((e) => e.success && e.method === 'PASSWORD')).toBe(true);
    expect(events.some((e) => !e.success)).toBe(true);
  });
});

describe('brute-force protection', () => {
  it('locks the account after repeated failures, even for the right password', async () => {
    const user = await createUser();
    const anon = anonymous(ctx);
    for (let i = 0; i < lockoutPolicy.maxFailures; i += 1) {
      expect((await anon.post('/auth/login', { identifier: user.username, password: `wrong-password-${i}` })).status).toBe(401);
    }
    const locked = await anon.post('/auth/login', { identifier: user.username, password: PASSWORD });
    expect(locked.status).toBe(423);
    expect(locked.error.code).toBe('ACCOUNT_LOCKED');
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);

    // A password reset clears the lock.
    await anon.post('/auth/password/forgot', { email: user.email });
    const mail = await outbox(ctx, user.email, 'reset-password');
    expect((await anon.post('/auth/password/reset', { token: tokenFromLink(mail.body), password: NEW_PASSWORD })).status).toBe(200);
    expect((await anon.post('/auth/login', { identifier: user.username, password: NEW_PASSWORD })).status).toBe(200);
  });

  it('rate limits sign-in attempts per client', async () => {
    deps.flags.rateLimit = true;
    try {
      const anon = anonymous(ctx);
      let limited = null;
      for (let i = 0; i < 14 && !limited; i += 1) {
        const res = await anon.post('/auth/login', { identifier: 'rate_limit_probe', password: 'whatever-password' });
        if (res.status === 429) limited = res;
      }
      expect(limited).not.toBeNull();
      expect(limited!.error.code).toBe('RATE_LIMITED');
      expect(Number(limited!.headers['retry-after'])).toBeGreaterThan(0);
    } finally {
      deps.flags.rateLimit = false;
      await deps.redis.flushdb();
    }
  });
});

describe('password reset, change and recovery', () => {
  it('resets a password by emailed link, once, and ends existing sessions', async () => {
    const user = await createUser();
    const b = browser(ctx);
    await b.post('/auth/login', { identifier: user.username, password: PASSWORD });
    const anon = anonymous(ctx);

    // Unknown addresses get the same answer, and no email.
    expect((await anon.post('/auth/password/forgot', { email: 'ghost@example.test' })).data).toEqual({ sent: true });
    expect((await anon.post('/auth/password/forgot', { email: user.email })).data).toEqual({ sent: true });

    const mail = await outbox(ctx, user.email, 'reset-password');
    const token = tokenFromLink(mail.body);
    expect((await anon.post('/auth/password/reset', { token, password: 'weak' })).status).toBe(400);
    expect((await anon.post('/auth/password/reset', { token: `${token}x`, password: NEW_PASSWORD })).status).toBe(400);

    // The weak-password attempt must not have burned the link.
    const ok = await anon.post('/auth/password/reset', { token, password: NEW_PASSWORD });
    expect(ok.status).toBe(200);
    expect((await anon.post('/auth/password/reset', { token, password: 'Yet-another-pass-3' })).status).toBe(400);

    expect((await b.get('/auth/me')).status).toBe(401);
    expect((await anon.post('/auth/login', { identifier: user.username, password: PASSWORD })).status).toBe(401);
    expect((await anon.post('/auth/login', { identifier: user.username, password: NEW_PASSWORD })).status).toBe(200);
    await outbox(ctx, user.email, 'password-changed');
  });

  it('changes a password while signed in and signs out other devices only', async () => {
    const user = await createUser();
    const here = browser(ctx);
    const there = browser(ctx);
    await here.post('/auth/login', { identifier: user.username, password: PASSWORD });
    await there.post('/auth/login', { identifier: user.username, password: PASSWORD });

    expect((await here.post('/auth/password/change', { currentPassword: 'nope-nope-nope', newPassword: NEW_PASSWORD })).status).toBe(400);
    expect((await here.post('/auth/password/change', { currentPassword: PASSWORD, newPassword: PASSWORD })).status).toBe(400);
    expect((await here.post('/auth/password/change', { currentPassword: PASSWORD, newPassword: NEW_PASSWORD })).status).toBe(200);
    expect((await here.get('/auth/me')).status).toBe(200);
    expect((await there.get('/auth/me')).status).toBe(401);
  });

  it('recovers an account with a one-time code', async () => {
    const user = await createUser();
    const anon = anonymous(ctx);
    expect((await anon.post('/auth/recovery/start', { identifier: 'no_such_account' })).data).toEqual({ sent: true });
    expect((await anon.post('/auth/recovery/start', { identifier: user.username })).data).toEqual({ sent: true });
    const mail = await outbox(ctx, user.email, 'recovery-code');
    const code = mail.params.code!;
    const wrong = code === '123456' ? '654321' : '123456';
    expect((await anon.post('/auth/recovery/complete', { identifier: user.username, code: wrong, password: NEW_PASSWORD })).status).toBe(400);
    expect((await anon.post('/auth/recovery/complete', { identifier: user.username, code, password: NEW_PASSWORD })).status).toBe(200);
    expect((await anon.post('/auth/login', { identifier: user.username, password: NEW_PASSWORD })).status).toBe(200);
    // Single use.
    expect((await anon.post('/auth/recovery/complete', { identifier: user.username, code, password: 'Third-strong-pass-3' })).status).toBe(400);
  });
});

describe('CSRF and transport security', () => {
  it('requires the double-submit token on cookie-authenticated writes', async () => {
    const user = await createUser();
    const b = browser(ctx);
    await b.post('/auth/login', { identifier: user.username, password: PASSWORD });

    b.sendCsrf = false;
    const missing = await b.post('/posts', { content: 'no csrf header' });
    expect(missing.status).toBe(403);
    expect(missing.error.code).toBe('CSRF_FAILED');

    b.sendCsrf = true;
    expect((await b.post('/posts', { content: 'with csrf header' })).status).toBe(201);

    // A forged token (right shape, wrong MAC) is refused even when cookie and header agree.
    b.setCookie('real_csrf', 'forged.token');
    expect((await b.post('/posts', { content: 'forged' })).status).toBe(403);
  });

  it('rejects state-changing requests from a foreign origin', async () => {
    const user = await createUser();
    const b = browser(ctx);
    await b.post('/auth/login', { identifier: user.username, password: PASSWORD });
    b.origin = 'https://evil.example';
    const res = await b.post('/posts', { content: 'cross-site' });
    expect(res.status).toBe(403);
    expect(res.error.code).toBe('CSRF_FAILED');
  });

  it('sends security headers and a request id on every response', async () => {
    const res = await anonymous(ctx).get('/auth/providers');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-request-id']).toMatch(/^[A-Za-z0-9_-]{8,64}$/);

    const notFound = await anonymous(ctx).get('/definitely/not/a/route');
    expect(notFound.status).toBe(404);
    expect(notFound.error).toMatchObject({ code: 'NOT_FOUND', requestId: notFound.headers['x-request-id'] });
  });

  it('rejects an access token signed with another key', async () => {
    const { Client } = await import('./support/harness');
    const forged = new Client(ctx.app, 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4Iiwic2lkIjoieSJ9.c2lnbmF0dXJl', null);
    expect((await forged.get('/auth/me')).status).toBe(401);
  });
});
