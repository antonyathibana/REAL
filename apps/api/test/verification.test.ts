import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import supertest from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verificationConfig } from '@app/config';
import type { NotificationView, Page, ProfileView, VerificationOverview, VerificationStartResult } from '@app/types';
import { DisabledVerificationProvider, HostedGatewayVerificationProvider, signGatewayWebhook, type VerificationProvider } from '@app/verification';
import { ORIGIN, anonymous, deps, eventually, follow, signedIn, startApp, stopApp, type Client, type TestContext, stranger } from './support/harness';

let ctx: TestContext;
let original: VerificationProvider;
beforeAll(async () => {
  ctx = await startApp();
  original = deps.verification;
});
afterAll(async () => {
  deps.verification = original;
  await stopApp();
});

const consent = { consent: true, consentVersion: verificationConfig.consentVersion };
const overview = async (client: Client) => (await client.get<VerificationOverview>('/verification')).data;

/** Drive the DEVELOPMENT ONLY provider's hosted page from the API. */
async function verifyWithMock(client: Client, outcome: 'approve' | 'reject' | 'cancel', persona = 'persona-a'): Promise<VerificationOverview> {
  const start = await client.must<VerificationStartResult>('post', '/verification/identity/start', consent);
  const url = new URL(start.redirectUrl);
  expect(url.pathname).toBe('/verify/mock');
  const sessionId = url.searchParams.get('session')!;
  const done = await client.must<{ returnUrl: string }>('post', `/verification/mock/${sessionId}/complete`, { outcome, persona });
  const back = new URL(done.returnUrl);
  return client.must<VerificationOverview>('post', '/verification/identity/callback', {
    attemptId: back.searchParams.get('attempt'),
    state: back.searchParams.get('state'),
  });
}

describe('identity verification with the DEVELOPMENT ONLY provider', () => {
  it('starts NOT_STARTED, clearly marked as a development provider', async () => {
    const me = await signedIn(ctx);
    const view = await overview(me);
    expect(view.identity).toMatchObject({ status: 'NOT_STARTED', canStart: true });
    expect(view.provider).toEqual({ name: 'mock', environment: 'development', developmentOnly: true, available: true });
    expect((await anonymous(ctx).get('/config/public')).data.verification).toEqual({ provider: 'mock', developmentOnly: true, available: true });
  });

  it('requires explicit consent to the current notice and a confirmed contact', async () => {
    const me = await signedIn(ctx);
    expect((await me.post('/verification/identity/start', { consent: false, consentVersion: verificationConfig.consentVersion })).status).toBe(400);
    expect((await me.post('/verification/identity/start', { consent: true, consentVersion: '1999-01-01' })).status).toBe(400);
    expect((await me.post('/verification/identity/start', {})).status).toBe(400);
    const unverified = await signedIn(ctx, { verified: false });
    expect((await unverified.post('/verification/identity/start', consent)).status).toBe(403);
    expect(await deps.prisma.verificationAttempt.count({ where: { userId: { in: [me.user.id, unverified.user.id] } } })).toBe(0);
  });

  it('runs PENDING -> VERIFIED, shows the badge, and stores only minimal metadata', async () => {
    const me = await signedIn(ctx);
    const start = await me.must<VerificationStartResult>('post', '/verification/identity/start', consent);
    expect((await overview(me)).identity.status).toBe('PENDING');

    const sessionId = new URL(start.redirectUrl).searchParams.get('session')!;
    // The browser cannot shortcut the provider: before the provider has an outcome, the callback changes nothing.
    const back = new URL((await me.must<{ returnUrl: string }>('post', `/verification/mock/${sessionId}/complete`, { outcome: 'approve', persona: 'persona-a' })).returnUrl);
    const callback = { attemptId: back.searchParams.get('attempt'), state: back.searchParams.get('state') };
    expect((await me.post('/verification/identity/callback', { ...callback, state: 'x'.repeat(32) })).status).toBe(404);

    const done = await me.must<VerificationOverview>('post', '/verification/identity/callback', callback);
    expect(done.identity).toMatchObject({ status: 'VERIFIED', method: 'MOCK', canStart: false });
    expect(done.identity.verifiedAt).not.toBeNull();

    // Public surface: a boolean badge and nothing else.
    const profile = (await (await stranger(ctx)).get<ProfileView>(`/users/${me.user.username}`)).data;
    expect(profile.badges).toEqual({ identity: true, official: false, creator: false, student: false });
    expect(JSON.stringify(profile)).not.toMatch(/mock|persona-|reference|fingerprint|provider/i);
    // The user's own view never exposes the provider reference either.
    expect(JSON.stringify(done)).not.toMatch(/mockref_|persona|fingerprint/);

    // Database: status, opaque reference, HMAC fingerprint. No identity attributes.
    const row = await deps.prisma.userVerification.findUniqueOrThrow({ where: { userId_type: { userId: me.user.id, type: 'IDENTITY' } } });
    expect(row).toMatchObject({ status: 'VERIFIED', provider: 'mock', method: 'MOCK' });
    expect(row.referenceId).toMatch(/^mockref_/);
    const link = await deps.prisma.verificationIdentityLink.findUniqueOrThrow({ where: { userId: me.user.id } });
    expect(link.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(link.fingerprint).not.toContain('persona');
    const audits = await deps.prisma.verificationAudit.findMany({ where: { userId: me.user.id }, orderBy: { createdAt: 'asc' } });
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(['CONSENT_GRANTED', 'STARTED', 'REDIRECTED', 'VERIFIED']));
    expect(JSON.stringify(audits)).not.toMatch(/persona|mock-identity/);
    const consents = await deps.prisma.consentRecord.findMany({ where: { userId: me.user.id, purpose: 'IDENTITY_VERIFICATION' } });
    expect(consents).toHaveLength(1);

    // The user is told, and cannot start again while verified.
    await eventually(async () => {
      const list = (await me.get<Page<NotificationView>>('/notifications')).data;
      return list.items.find((n) => n.type === 'VERIFICATION');
    }, 'verification notification');
    expect((await me.post('/verification/identity/start', consent)).status).toBe(409);
  });

  it('a rejection is RETRY_REQUIRED, a cancel can be retried, and neither grants a badge', async () => {
    const me = await signedIn(ctx);
    const rejected = await verifyWithMock(me, 'reject');
    expect(rejected.identity).toMatchObject({ status: 'RETRY_REQUIRED', canStart: true });
    expect((await (await stranger(ctx)).get<ProfileView>(`/users/${me.user.username}`)).data.badges.identity).toBe(false);

    const cancelled = await verifyWithMock(me, 'cancel');
    expect(cancelled.identity).toMatchObject({ status: 'RETRY_REQUIRED', failureCode: 'CANCELLED_BY_USER' });

    const approved = await verifyWithMock(me, 'approve', 'persona-c');
    expect(approved.identity.status).toBe('VERIFIED');
  });

  it('one person can verify only one personal account', async () => {
    const first = await signedIn(ctx);
    const second = await signedIn(ctx);
    expect((await verifyWithMock(first, 'approve', 'persona-b')).identity.status).toBe('VERIFIED');
    const duplicate = await verifyWithMock(second, 'approve', 'persona-b');
    expect(duplicate.identity.status).not.toBe('VERIFIED');
    expect(duplicate.identity.failureCode).toBe('DUPLICATE_IDENTITY');
    expect((await (await stranger(ctx)).get<ProfileView>(`/users/${second.user.username}`)).data.badges.identity).toBe(false);
  });

  it('an attempt belongs to its owner and expires', async () => {
    const me = await signedIn(ctx);
    const other = await signedIn(ctx);
    const start = await me.must<VerificationStartResult>('post', '/verification/identity/start', consent);
    const sessionId = new URL(start.redirectUrl).searchParams.get('session')!;
    // Someone else cannot complete my provider session or my attempt.
    expect((await other.post(`/verification/mock/${sessionId}/complete`, { outcome: 'approve', persona: 'persona-a' })).status).toBe(404);
    expect((await other.get(`/verification/mock/${sessionId}`)).status).toBe(404);

    await deps.prisma.verificationAttempt.updateMany({ where: { userId: me.user.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await deps.jobs.enqueue('maintenance', 'expire-verifications', {});
    await eventually(async () => (await overview(me)).identity.status === 'EXPIRED', 'attempt expiry');
    expect((await overview(me)).identity.canStart).toBe(true);
  });

  it('limits how many attempts can be started in a day', async () => {
    const me = await signedIn(ctx);
    for (let i = 0; i < verificationConfig.maxAttemptsPerDay; i += 1) {
      expect((await me.post('/verification/identity/start', consent)).status, `attempt ${i}`).toBe(200);
    }
    expect((await me.post('/verification/identity/start', consent)).status).toBe(429);
  });

  it('a verified identity that passes its expiry loses the badge', async () => {
    const me = await signedIn(ctx);
    await deps.prisma.userVerification.create({ data: { userId: me.user.id, type: 'IDENTITY', status: 'VERIFIED', provider: 'mock', method: 'MOCK', verifiedAt: new Date(Date.now() - 86_400_000) } });
    await deps.prisma.userProfile.update({ where: { userId: me.user.id }, data: { isIdentityVerified: true } });
    expect((await (await stranger(ctx)).get<ProfileView>(`/users/${me.user.username}`)).data.badges.identity).toBe(true);
    await deps.prisma.userVerification.updateMany({ where: { userId: me.user.id, type: 'IDENTITY' }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await overview(me)).identity.status).toBe('EXPIRED');
    await deps.jobs.enqueue('maintenance', 'expire-verifications', {});
    await eventually(async () => (await (await stranger(ctx)).get<ProfileView>(`/users/${me.user.username}`)).data.badges.identity === false, 'badge removal');
  });
});

/** Give an account a verified identity directly (the provider flow itself is covered above). */
async function withVerifiedIdentity(userId: string): Promise<void> {
  await deps.prisma.userVerification.upsert({
    where: { userId_type: { userId, type: 'IDENTITY' } },
    create: { userId, type: 'IDENTITY', status: 'VERIFIED', provider: 'mock', method: 'MOCK', verifiedAt: new Date() },
    update: { status: 'VERIFIED', verifiedAt: new Date(), expiresAt: null, failureCode: null },
  });
}

describe('business and creator verification (staff review)', () => {
  it('needs the right account type, then is decided by staff with an audit trail', async () => {
    const applicant = await signedIn(ctx);
    const admin = await signedIn(ctx, { adminRole: 'ADMIN' });
    const support = await signedIn(ctx, { adminRole: 'SUPPORT' });

    expect((await applicant.post('/verification/business/apply', { note: 'We sell chai.' })).status).toBe(409);
    await applicant.must('patch', '/users/me/account-type', { accountType: 'BUSINESS' });
    // An accountable, identity-verified person must stand behind a business.
    expect((await applicant.post('/verification/business/apply', { note: 'We sell chai.' })).status).toBe(409);
    await withVerifiedIdentity(applicant.user.id);

    const applied = await applicant.must<VerificationOverview>('post', '/verification/business/apply', { note: 'We sell chai.' });
    expect(applied.business.status).toBe('PENDING');
    expect((await applicant.post('/verification/business/apply', {})).status).toBe(409);

    const queue = (await admin.get('/admin/verification?status=PENDING')).data as Page<{ id: string; user: { id: string }; type: string; applicantNote: string | null }>;
    const row = queue.items.find((r) => r.user.id === applicant.user.id && r.type === 'BUSINESS')!;
    expect(row.applicantNote).toBe('We sell chai.');

    // Not every staff role may decide; ordinary members cannot even look.
    expect((await support.post(`/admin/verification/${row.id}/decide`, { approve: true, reason: 'looks fine' })).status).toBe(403);
    expect((await applicant.get('/admin/verification')).status).toBe(403);
    expect((await applicant.post(`/admin/verification/${row.id}/decide`, { approve: true, reason: 'self approve' })).status).toBe(403);

    await admin.must('post', `/admin/verification/${row.id}/decide`, { approve: true, reason: 'Registration documents checked.' });
    expect((await overview(applicant)).business.status).toBe('VERIFIED');
    expect((await (await stranger(ctx)).get<ProfileView>(`/users/${applicant.user.username}`)).data.badges.official).toBe(true);
    expect((await admin.post(`/admin/verification/${row.id}/decide`, { approve: false, reason: 'changed my mind' })).status).toBe(409);

    // Switching back to a personal account drops the "official" badge.
    await applicant.must('patch', '/users/me/account-type', { accountType: 'PERSONAL' });
    expect((await (await stranger(ctx)).get<ProfileView>(`/users/${applicant.user.username}`)).data.badges.official).toBe(false);
    await applicant.must('patch', '/users/me/account-type', { accountType: 'BUSINESS' });

    // Staff can revoke; identity is never decided by staff.
    await admin.must('post', `/admin/verification/${row.id}/revoke`, { reason: 'Fraud discovered later.' });
    expect((await (await stranger(ctx)).get<ProfileView>(`/users/${applicant.user.username}`)).data.badges.official).toBe(false);
    const identityRow = await deps.prisma.userVerification.findUniqueOrThrow({ where: { userId_type: { userId: applicant.user.id, type: 'IDENTITY' } } });
    await deps.prisma.userVerification.update({ where: { id: identityRow.id }, data: { status: 'PENDING' } });
    expect((await admin.post(`/admin/verification/${identityRow.id}/decide`, { approve: true, reason: 'staff cannot do this' })).status).toBe(403);

    const logs = await deps.prisma.auditLog.findMany({ where: { entityType: 'VERIFICATION', entityId: row.id } });
    expect(logs.map((l) => l.action)).toEqual(expect.arrayContaining(['verification.approved', 'verification.revoked']));
  });

  it('creator verification opens at the follower threshold', async () => {
    const creator = await signedIn(ctx);
    await creator.must('patch', '/users/me/account-type', { accountType: 'CREATOR' });
    await withVerifiedIdentity(creator.user.id);
    expect((await overview(creator)).creator.canStart).toBe(false);
    expect((await creator.post('/verification/creator/apply', {})).status).toBe(409);
    await follow(await signedIn(ctx), creator.user);
    await deps.prisma.userProfile.update({ where: { userId: creator.user.id }, data: { followersCount: 100 } });
    expect((await creator.must<VerificationOverview>('post', '/verification/creator/apply', { note: 'I make reels.' })).creator.status).toBe('PENDING');
  });
});

describe('with identity verification switched off (VERIFICATION_PROVIDER=none)', () => {
  it('reports the feature as unavailable and never offers a flow', async () => {
    deps.verification = new DisabledVerificationProvider('production');
    try {
      const me = await signedIn(ctx);
      const view = await overview(me);
      expect(view.provider).toEqual({ name: 'none', environment: 'production', developmentOnly: false, available: false });
      expect(view.identity).toMatchObject({ status: 'NOT_STARTED', canStart: false });
      expect(view.identity.message).toMatch(/not available/i);
      expect((await anonymous(ctx).get('/config/public')).data.verification).toEqual({ provider: 'none', developmentOnly: false, available: false });

      const res = await me.post('/verification/identity/start', consent);
      expect(res.status).toBe(501);
      expect(res.error.code).toBe('FEATURE_DISABLED');
      // Nothing was recorded: no consent, no attempt, no pending status.
      expect(await deps.prisma.verificationAttempt.count({ where: { userId: me.user.id } })).toBe(0);
      expect(await deps.prisma.consentRecord.count({ where: { userId: me.user.id, purpose: 'IDENTITY_VERIFICATION' } })).toBe(0);
      expect((await supertest(ctx.url).post('/api/v1/verification/webhook').set('Origin', ORIGIN).send({ sessionId: 'x' })).status).toBe(404);

      // Staff-reviewed tracks still work, gated on a confirmed contact instead.
      await me.must('patch', '/users/me/account-type', { accountType: 'BUSINESS' });
      expect((await me.must<VerificationOverview>('post', '/verification/business/apply', { note: 'Email-only deployment.' })).business.status).toBe('PENDING');
    } finally {
      deps.verification = original;
    }
  });
});

describe('with an authorised provider behind the gateway contract', () => {
  const WEBHOOK_SECRET = 'integration-webhook-secret-value-0123456789';
  const API_KEY = 'integration-provider-key';
  let gateway: Server;
  let gatewayUrl: string;
  /** The provider's side of the world: its sessions and their outcomes. */
  const sessions = new Map<string, Record<string, unknown>>();
  const seenAuth: string[] = [];
  const seenBodies: Record<string, unknown>[] = [];

  beforeAll(async () => {
    gateway = createServer((req, res) => {
      seenAuth.push(req.headers.authorization ?? '');
      const send = (status: number, body: unknown) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        if (req.headers.authorization !== `Bearer ${API_KEY}`) return send(401, {});
        if (req.method === 'POST' && req.url === '/v1/sessions') {
          const body = JSON.parse(raw) as Record<string, unknown>;
          seenBodies.push(body);
          const sessionId = `gw_${String(body.clientReference).replace(/-/g, '')}`;
          sessions.set(sessionId, { status: 'PENDING' });
          return send(201, { sessionId, redirectUrl: `https://verify.provider.test/s/${sessionId}`, expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() });
        }
        const match = /^\/v1\/sessions\/([\w.:-]+)$/.exec(req.url ?? '');
        if (req.method === 'GET' && match && sessions.has(match[1]!)) return send(200, sessions.get(match[1]!));
        return send(404, {});
      });
    });
    await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve));
    gatewayUrl = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1`;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => gateway.close(() => resolve()));
  });

  const useGateway = () => {
    deps.verification = new HostedGatewayVerificationProvider('sandbox', 'sandbox', { baseUrl: gatewayUrl, apiKey: API_KEY, webhookSecret: WEBHOOK_SECRET });
  };
  const webhook = (body: string, secret = WEBHOOK_SECRET, timestamp?: number) => {
    const signed = signGatewayWebhook(body, secret, timestamp);
    return supertest(ctx.url)
      .post('/api/v1/verification/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Verification-Timestamp', signed.timestamp)
      .set('X-Verification-Signature', signed.signature)
      .send(body);
  };

  it('redirects to the provider and settles the result from a signed webhook', async () => {
    useGateway();
    try {
      const me = await signedIn(ctx);
      const view = await overview(me);
      expect(view.provider).toEqual({ name: 'sandbox', environment: 'sandbox', developmentOnly: false, available: true });

      const start = await me.must<VerificationStartResult>('post', '/verification/identity/start', consent);
      expect(start.redirectUrl).toMatch(/^https:\/\/verify\.provider\.test\/s\/gw_/);
      const sessionId = start.redirectUrl.split('/').pop()!;
      // What left the platform: an opaque reference and a return URL. No name, email, phone or username.
      const sent = seenBodies[seenBodies.length - 1]!;
      expect(Object.keys(sent).sort()).toEqual(['clientReference', 'locale', 'returnUrl', 'type']);
      expect(JSON.stringify(sent)).not.toContain(me.user.username);
      expect(JSON.stringify(sent)).not.toContain(me.user.email);
      expect((await overview(me)).identity.status).toBe('PENDING');

      // Forged, stale and unsigned webhooks do nothing.
      sessions.set(sessionId, { status: 'VERIFIED', referenceId: 'txn_0001', method: 'DIGILOCKER', verifiedAt: new Date().toISOString(), identityToken: 'opaque-token-person-1', name: 'NEVER STORED', dob: '1990-01-01' });
      const body = JSON.stringify({ sessionId });
      expect((await webhook(body, 'wrong-secret-wrong-secret-wrong-secret')).status).toBe(403);
      expect((await webhook(body, WEBHOOK_SECRET, Math.floor(Date.now() / 1000) - 3600)).status).toBe(403);
      expect((await supertest(ctx.url).post('/api/v1/verification/webhook').send({ sessionId })).status).toBe(403);
      expect((await overview(me)).identity.status).toBe('PENDING');

      // The genuine one settles it — by fetching the result server-to-server.
      expect((await webhook(body)).status).toBe(200);
      const done = await overview(me);
      expect(done.identity).toMatchObject({ status: 'VERIFIED', method: 'DIGILOCKER' });
      expect((await (await stranger(ctx)).get<ProfileView>(`/users/${me.user.username}`)).data.badges.identity).toBe(true);

      // Minimal storage: the provider's extra attributes were dropped on the floor.
      const stored = JSON.stringify([
        await deps.prisma.userVerification.findMany({ where: { userId: me.user.id } }),
        await deps.prisma.verificationAudit.findMany({ where: { userId: me.user.id } }),
        await deps.prisma.verificationAttempt.findMany({ where: { userId: me.user.id } }),
        await deps.prisma.verificationIdentityLink.findMany({ where: { userId: me.user.id } }),
      ]);
      expect(stored).not.toMatch(/NEVER STORED|1990-01-01|opaque-token-person-1/);
      expect(stored).toContain('txn_0001');

      // A replayed webhook is harmless, and an unknown session is acknowledged without effect.
      expect((await webhook(body)).status).toBe(200);
      expect((await webhook(JSON.stringify({ sessionId: 'gw_unknownsession' }))).status).toBe(200);
      expect(seenAuth.every((h) => h === `Bearer ${API_KEY}`)).toBe(true);
    } finally {
      deps.verification = original;
    }
  });

  it('enforces one-person-one-account through the provider’s opaque token', async () => {
    useGateway();
    try {
      const verifyAs = async (client: Client, token: string) => {
        const start = await client.must<VerificationStartResult>('post', '/verification/identity/start', consent);
        const sessionId = start.redirectUrl.split('/').pop()!;
        sessions.set(sessionId, { status: 'VERIFIED', referenceId: `txn_${sessionId.slice(-6)}`, method: 'OTP', identityToken: token });
        await webhook(JSON.stringify({ sessionId }));
        return overview(client);
      };
      const first = await signedIn(ctx);
      const second = await signedIn(ctx);
      expect((await verifyAs(first, 'opaque-token-person-2')).identity.status).toBe('VERIFIED');
      expect((await verifyAs(second, 'opaque-token-person-2')).identity).toMatchObject({ failureCode: 'DUPLICATE_IDENTITY' });
    } finally {
      deps.verification = original;
    }
  });

  it('never verifies anyone when the provider is down or sends a raw identity number', async () => {
    useGateway();
    try {
      const me = await signedIn(ctx);
      const start = await me.must<VerificationStartResult>('post', '/verification/identity/start', consent);
      const sessionId = start.redirectUrl.split('/').pop()!;
      const back = new URL(String(seenBodies[seenBodies.length - 1]!.returnUrl));
      const callback = { attemptId: back.searchParams.get('attempt'), state: back.searchParams.get('state') };

      sessions.set(sessionId, { status: 'VERIFIED', referenceId: 'txn_bad', method: 'OTP', identityToken: '1234 5678 9012' });
      const refused = await me.post('/verification/identity/callback', callback);
      expect(refused.status).toBe(502);
      expect((await overview(me)).identity.status).toBe('PENDING');
      expect(JSON.stringify(await deps.prisma.verificationAudit.findMany({ where: { userId: me.user.id } }))).not.toContain('1234');

      sessions.delete(sessionId); // provider now answers 404
      expect((await me.post('/verification/identity/callback', callback)).status).toBe(502);
      expect((await overview(me)).identity.status).toBe('PENDING');
      expect((await (await stranger(ctx)).get<ProfileView>(`/users/${me.user.username}`)).data.badges.identity).toBe(false);

      // And if the provider cannot be reached at all, starting fails cleanly.
      deps.verification = new HostedGatewayVerificationProvider('sandbox', 'sandbox', { baseUrl: 'http://127.0.0.1:1/v1', apiKey: API_KEY, webhookSecret: WEBHOOK_SECRET, timeoutMs: 1500 });
      const other = await signedIn(ctx);
      const failed = await other.post('/verification/identity/start', consent);
      expect(failed.status).toBe(502);
      expect((await overview(other)).identity.status).not.toBe('PENDING');
    } finally {
      deps.verification = original;
    }
  });
});
