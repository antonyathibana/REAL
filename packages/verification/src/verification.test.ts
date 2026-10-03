import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { checkOutcome, checkSession } from './contract';
import { createVerificationProvider } from './factory';
import { DisabledVerificationProvider } from './disabled-provider';
import { HostedGatewayVerificationProvider, signGatewayWebhook, verifyHmacSha256Signature } from './http-providers';
import { REDACTED, identityFingerprint, isFreeOfSensitiveData, redactSensitive } from './minimization';
import { DevelopmentVerificationProvider, isMockProvider } from './mock-provider';
import { ProviderNotConfiguredError, ProviderRequestError, type KeyValueStore, type VerificationProvider } from './provider';
import { canStartVerification, effectiveStatus, isBadgeActive, statusMessage, transitionFor } from './status';

function memoryStore(): KeyValueStore & { size: () => number } {
  const map = new Map<string, string>();
  return {
    get: async (key) => map.get(key) ?? null,
    set: async (key, value) => void map.set(key, value),
    del: async (key) => void map.delete(key),
    size: () => map.size,
  };
}

const mock = () => new DevelopmentVerificationProvider({ store: memoryStore(), appUrl: 'http://localhost:3000', nodeEnv: 'test' });
const input = { attemptId: 'attempt-1', type: 'IDENTITY' as const, returnUrl: 'http://localhost:3000/settings/verification/callback?attempt=attempt-1&state=s' };

describe('DevelopmentVerificationProvider (DEVELOPMENT ONLY)', () => {
  it('refuses to be constructed in production', () => {
    expect(() => new DevelopmentVerificationProvider({ store: memoryStore(), appUrl: 'https://x.example', nodeEnv: 'production' })).toThrow(/DEVELOPMENT ONLY/);
  });

  it('declares itself a development provider', () => {
    const provider = mock();
    expect(provider.environment).toBe('development');
    expect(isMockProvider(provider)).toBe(true);
  });

  it('creates a session that satisfies the provider contract', async () => {
    const provider = mock();
    const session = await provider.createSession(input);
    expect(checkSession(provider, session)).toEqual([]);
    expect(session.redirectUrl).toContain('/verify/mock?session=');
  });

  it('is PENDING until the tester picks an outcome', async () => {
    const provider = mock();
    const session = await provider.createSession(input);
    expect(await provider.getResult(session.providerSessionId)).toEqual({ status: 'PENDING' });
  });

  it('approval yields a contract-conforming VERIFIED outcome with a stable per-persona token', async () => {
    const provider = mock();
    const a = await provider.createSession(input);
    const b = await provider.createSession({ ...input, attemptId: 'attempt-2' });
    await provider.completeSession(a.providerSessionId, 'approve', 'persona-a');
    await provider.completeSession(b.providerSessionId, 'approve', 'persona-a');
    const first = await provider.getResult(a.providerSessionId);
    const second = await provider.getResult(b.providerSessionId);
    expect(first.status).toBe('VERIFIED');
    expect(checkOutcome(provider, first)).toEqual([]);
    if (first.status !== 'VERIFIED' || second.status !== 'VERIFIED') throw new Error('expected VERIFIED');
    expect(first.identityToken).toBe(second.identityToken);
    expect(first.referenceId).not.toBe(second.referenceId);
  });

  it('different personas get different identity tokens', async () => {
    const provider = mock();
    const a = await provider.createSession(input);
    const b = await provider.createSession(input);
    await provider.completeSession(a.providerSessionId, 'approve', 'persona-a');
    await provider.completeSession(b.providerSessionId, 'approve', 'persona-b');
    const [ra, rb] = [await provider.getResult(a.providerSessionId), await provider.getResult(b.providerSessionId)];
    if (ra.status !== 'VERIFIED' || rb.status !== 'VERIFIED') throw new Error('expected VERIFIED');
    expect(ra.identityToken).not.toBe(rb.identityToken);
  });

  it('maps reject and cancel onto FAILED and CANCELLED', async () => {
    const provider = mock();
    const rejected = await provider.createSession(input);
    const cancelled = await provider.createSession(input);
    await provider.completeSession(rejected.providerSessionId, 'reject', 'persona-a');
    await provider.completeSession(cancelled.providerSessionId, 'cancel', 'persona-a');
    expect(await provider.getResult(rejected.providerSessionId)).toMatchObject({ status: 'FAILED', retryable: true });
    expect(await provider.getResult(cancelled.providerSessionId)).toEqual({ status: 'CANCELLED' });
  });

  it('an outcome cannot be changed once recorded', async () => {
    const provider = mock();
    const session = await provider.createSession(input);
    await provider.completeSession(session.providerSessionId, 'reject', 'persona-a');
    await provider.completeSession(session.providerSessionId, 'approve', 'persona-a');
    expect((await provider.getResult(session.providerSessionId)).status).toBe('FAILED');
  });

  it('unknown or foreign session ids are EXPIRED, never VERIFIED', async () => {
    const provider = mock();
    expect(await provider.getResult('mock_does-not-exist')).toEqual({ status: 'EXPIRED' });
    expect(await provider.getResult('real_provider_session')).toEqual({ status: 'EXPIRED' });
    expect(await provider.completeSession('mock_nope', 'approve', 'persona-a')).toBeNull();
  });
});

/** A stand-in for the provider's HTTP API, speaking the documented gateway contract. */
function gateway(routes: Record<string, (init: RequestInit) => { status?: number; body?: unknown } | Promise<never>>) {
  const calls: { method: string; url: string; headers: Record<string, string>; body: unknown }[] = [];
  const fetchStub: typeof fetch = async (input, init = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    calls.push({ method, url, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const handler = routes[`${method} ${new URL(url).pathname}`];
    if (!handler) return new Response('not found', { status: 404 });
    const result = await handler(init);
    return new Response(JSON.stringify(result.body ?? {}), { status: result.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  };
  return { fetch: fetchStub, calls };
}

const gatewayProvider = (routes: Parameters<typeof gateway>[0], environment: 'sandbox' | 'production' = 'production', extra: Record<string, unknown> = {}) => {
  const stub = gateway(routes);
  const provider = new HostedGatewayVerificationProvider(environment, environment, {
    baseUrl: 'https://kyc.example/v1/',
    apiKey: 'provider-key',
    webhookSecret: 'webhook-secret-value',
    fetch: stub.fetch,
    ...extra,
  });
  return { provider, calls: stub.calls };
};

describe('disabled provider (VERIFICATION_PROVIDER=none)', () => {
  it('reports itself unavailable and can never produce an outcome', async () => {
    const provider: VerificationProvider = new DisabledVerificationProvider('production');
    expect(provider.available).toBe(false);
    await expect(provider.createSession(input)).rejects.toBeInstanceOf(ProviderNotConfiguredError);
    await expect(provider.getResult('anything')).rejects.toBeInstanceOf(ProviderNotConfiguredError);
    expect(provider.verifyWebhook).toBeUndefined();
  });
});

describe('gateway adapter for an authorised provider', () => {
  const future = new Date(Date.now() + 20 * 60_000).toISOString();

  it('refuses to run without credentials, or over plain http in production', async () => {
    const bare = new HostedGatewayVerificationProvider('production', 'production', {});
    await expect(bare.createSession(input)).rejects.toBeInstanceOf(ProviderNotConfiguredError);
    await expect(bare.getResult('session-123')).rejects.toBeInstanceOf(ProviderNotConfiguredError);
    const insecure = new HostedGatewayVerificationProvider('production', 'production', { baseUrl: 'http://kyc.example', apiKey: 'k' });
    await expect(insecure.createSession(input)).rejects.toBeInstanceOf(ProviderNotConfiguredError);
  });

  it('creates a hosted session, authenticated and idempotent, sending no personal data', async () => {
    const { provider, calls } = gatewayProvider({
      'POST /v1/sessions': () => ({ status: 201, body: { sessionId: 'sess_abc123', redirectUrl: 'https://verify.kyc.example/s/abc123', expiresAt: future, name: 'IGNORED' } }),
    });
    const session = await provider.createSession(input);
    expect(session.providerSessionId).toBe('sess_abc123');
    expect(session.redirectUrl).toBe('https://verify.kyc.example/s/abc123');
    expect(checkSession(provider, session)).toEqual([]);
    expect(Object.keys(session).sort()).toEqual(['expiresAt', 'providerSessionId', 'redirectUrl']);

    const [call] = calls;
    expect(call!.url).toBe('https://kyc.example/v1/sessions');
    expect(call!.headers.Authorization).toBe('Bearer provider-key');
    expect(call!.headers['Idempotency-Key']).toBe(input.attemptId);
    // Only an opaque attempt reference, the track and the return URL leave the platform.
    expect(Object.keys(call!.body as object).sort()).toEqual(['clientReference', 'locale', 'returnUrl', 'type']);
  });

  it('rejects a malformed or non-https hosted page', async () => {
    const plain = gatewayProvider({ 'POST /v1/sessions': () => ({ body: { sessionId: 'sess_abc123', redirectUrl: 'http://verify.kyc.example/s/1' } }) });
    await expect(plain.provider.createSession(input)).rejects.toBeInstanceOf(ProviderRequestError);
    const script = gatewayProvider({ 'POST /v1/sessions': () => ({ body: { sessionId: 'sess_abc123', redirectUrl: 'javascript:alert(1)' } }) }, 'sandbox');
    await expect(script.provider.createSession(input)).rejects.toBeInstanceOf(ProviderRequestError);
    const missing = gatewayProvider({ 'POST /v1/sessions': () => ({ body: { redirectUrl: 'https://verify.kyc.example/s/1' } }) });
    await expect(missing.provider.createSession(input)).rejects.toBeInstanceOf(ProviderRequestError);
  });

  it('maps every provider status and keeps only the minimal outcome', async () => {
    const result = (body: unknown) => gatewayProvider({ 'GET /v1/sessions/sess_abc123': () => ({ body }) }).provider.getResult('sess_abc123');

    expect(await result({ status: 'pending' })).toEqual({ status: 'PENDING' });
    expect(await result({ status: 'EXPIRED' })).toEqual({ status: 'EXPIRED' });
    expect(await result({ status: 'CANCELLED' })).toEqual({ status: 'CANCELLED' });
    expect(await result({ status: 'FAILED', failureCode: 'face mismatch', retryable: false, referenceId: 'ref-9' })).toEqual({
      status: 'FAILED',
      referenceId: 'ref-9',
      failureCode: 'FACE_MISMATCH',
      retryable: false,
    });

    const verified = await result({
      status: 'VERIFIED',
      referenceId: 'txn-778',
      method: 'DIGILOCKER',
      verifiedAt: '2026-10-01T10:00:00Z',
      identityToken: 'tok_9f8e7d6c5b4a',
      // A careless provider response: none of this may survive.
      name: 'Should Not Be Kept',
      dob: '1990-01-01',
      address: 'Somewhere',
      photo: 'base64…',
    });
    expect(verified).toEqual({
      status: 'VERIFIED',
      referenceId: 'txn-778',
      method: 'DIGILOCKER',
      verifiedAt: new Date('2026-10-01T10:00:00Z'),
      expiresAt: null,
      identityToken: 'tok_9f8e7d6c5b4a',
    });
    const { provider } = gatewayProvider({});
    expect(checkOutcome(provider, verified)).toEqual([]);
    expect(isFreeOfSensitiveData({ referenceId: 'txn-778', method: 'DIGILOCKER' })).toBe(true);
  });

  it('refuses a result that carries a raw identity number instead of an opaque token', async () => {
    for (const identityToken of ['123412341234', '1234 1234 1234', '1234-1234-1234-1234']) {
      const { provider } = gatewayProvider({
        'GET /v1/sessions/sess_abc123': () => ({ body: { status: 'VERIFIED', referenceId: 'txn-1', method: 'OTP', identityToken } }),
      });
      await expect(provider.getResult('sess_abc123'), identityToken).rejects.toThrow(/opaque token/);
    }
  });

  it('never invents an outcome when the provider misbehaves', async () => {
    const down = gatewayProvider({ 'GET /v1/sessions/sess_abc123': () => ({ status: 503, body: { status: 'VERIFIED' } }) });
    await expect(down.provider.getResult('sess_abc123')).rejects.toMatchObject({ name: 'ProviderRequestError', retryable: true });
    const denied = gatewayProvider({ 'GET /v1/sessions/sess_abc123': () => ({ status: 401 }) });
    await expect(denied.provider.getResult('sess_abc123')).rejects.toMatchObject({ retryable: false });
    const odd = gatewayProvider({ 'GET /v1/sessions/sess_abc123': () => ({ body: { status: 'APPROVED_PROBABLY' } }) });
    await expect(odd.provider.getResult('sess_abc123')).rejects.toBeInstanceOf(ProviderRequestError);
    const incomplete = gatewayProvider({ 'GET /v1/sessions/sess_abc123': () => ({ body: { status: 'VERIFIED' } }) });
    await expect(incomplete.provider.getResult('sess_abc123')).rejects.toBeInstanceOf(ProviderRequestError);
    const unreachable = gatewayProvider({ 'GET /v1/sessions/sess_abc123': () => Promise.reject(new TypeError('fetch failed')) });
    await expect(unreachable.provider.getResult('sess_abc123')).rejects.toBeInstanceOf(ProviderRequestError);
    await expect(gatewayProvider({}).provider.getResult('../../admin')).rejects.toBeInstanceOf(ProviderRequestError);
  });

  it('accepts only correctly signed, fresh webhooks', async () => {
    const { provider } = gatewayProvider({});
    const body = Buffer.from(JSON.stringify({ sessionId: 'sess_abc123' }));
    const signed = signGatewayWebhook(body, 'webhook-secret-value');
    const headers = { 'x-verification-timestamp': signed.timestamp, 'x-verification-signature': signed.signature };

    expect(await provider.verifyWebhook({ headers, rawBody: body })).toEqual({ providerSessionId: 'sess_abc123' });
    // Tampered body, wrong secret, missing headers, and a replayed old delivery are all refused.
    expect(await provider.verifyWebhook({ headers, rawBody: Buffer.from(JSON.stringify({ sessionId: 'sess_other99' })) })).toBeNull();
    const wrong = signGatewayWebhook(body, 'another-secret');
    expect(await provider.verifyWebhook({ headers: { 'x-verification-timestamp': wrong.timestamp, 'x-verification-signature': wrong.signature }, rawBody: body })).toBeNull();
    expect(await provider.verifyWebhook({ headers: {}, rawBody: body })).toBeNull();
    const old = signGatewayWebhook(body, 'webhook-secret-value', Math.floor(Date.now() / 1000) - 3600);
    expect(await provider.verifyWebhook({ headers: { 'x-verification-timestamp': old.timestamp, 'x-verification-signature': old.signature }, rawBody: body })).toBeNull();

    const noSecret = new HostedGatewayVerificationProvider('production', 'production', { baseUrl: 'https://kyc.example', apiKey: 'k' });
    await expect(noSecret.verifyWebhook({ headers, rawBody: body })).rejects.toBeInstanceOf(ProviderNotConfiguredError);
  });

  it('the factory selects the provider by configuration alone', () => {
    const store = memoryStore();
    const base = { nodeEnv: 'test', appUrl: 'http://localhost:3000' };
    expect(createVerificationProvider({ ...base, provider: 'mock' }, store)).toMatchObject({ name: 'mock', environment: 'development', available: true });
    expect(createVerificationProvider({ ...base, provider: 'none' }, store)).toMatchObject({ name: 'none', available: false });
    expect(createVerificationProvider({ ...base, provider: 'sandbox' }, store)).toMatchObject({ environment: 'sandbox', available: true });
    expect(createVerificationProvider({ ...base, provider: 'production' }, store)).toMatchObject({ environment: 'production', available: true });
    // The development provider cannot even be constructed for production.
    expect(() => createVerificationProvider({ ...base, nodeEnv: 'production', provider: 'mock' }, store)).toThrow(/DEVELOPMENT ONLY/);
  });

  it('webhook HMAC helper accepts only the right signature over the exact bytes', () => {
    const body = Buffer.from('{"session":"abc"}');
    const good = createHmac('sha256', 'whsec').update(body).digest('hex');
    expect(verifyHmacSha256Signature(body, good, 'whsec')).toBe(true);
    expect(verifyHmacSha256Signature(body, `sha256=${good}`, 'whsec')).toBe(true);
    expect(verifyHmacSha256Signature(Buffer.from('{"session":"abd"}'), good, 'whsec')).toBe(false);
    expect(verifyHmacSha256Signature(body, good, 'other')).toBe(false);
    expect(verifyHmacSha256Signature(body, undefined, 'whsec')).toBe(false);
  });
});

describe('contract checks catch non-compliant adapters', () => {
  const provider = mock();

  it('flags an identity token that looks like a raw Aadhaar number or VID', () => {
    const outcome = { status: 'VERIFIED' as const, referenceId: 'ref', method: 'X', verifiedAt: new Date(), identityToken: '1234 5678 9012' };
    expect(checkOutcome(provider, outcome).join(' ')).toMatch(/raw Aadhaar/);
  });

  it('flags KYC attributes smuggled into the outcome', () => {
    const outcome = { status: 'VERIFIED', referenceId: 'ref', method: 'X', verifiedAt: new Date(), identityToken: 'tok', fullName: 'Someone', dob: '1990-01-01' } as never;
    expect(checkOutcome(provider, outcome).join(' ')).toMatch(/unexpected fields: fullName, dob/);
  });

  it('flags a missing token when the provider claims uniqueness support', () => {
    const outcome = { status: 'VERIFIED' as const, referenceId: 'ref', method: 'X', verifiedAt: new Date(), identityToken: null };
    expect(checkOutcome(provider, outcome).join(' ')).toMatch(/uniqueIdentityToken/);
  });
});

describe('data minimisation', () => {
  it('fingerprints are deterministic, keyed and provider-scoped', () => {
    const a = identityFingerprint('pepper-1', 'mock', 'token-x');
    expect(a).toBe(identityFingerprint('pepper-1', 'mock', 'token-x'));
    expect(a).not.toBe(identityFingerprint('pepper-2', 'mock', 'token-x'));
    expect(a).not.toBe(identityFingerprint('pepper-1', 'other', 'token-x'));
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toContain('token-x');
  });

  it('masks Aadhaar- and VID-shaped numbers wherever they appear', () => {
    expect(redactSensitive('number 1234 5678 9012 seen')).toBe(`number ${REDACTED} seen`);
    expect(redactSensitive('123456789012')).toBe(REDACTED);
    expect(redactSensitive({ note: 'vid 1234567890123456' })).toEqual({ note: `vid ${REDACTED}` });
    expect(redactSensitive(123456789012)).toBe(REDACTED);
  });

  it('leaves ordinary numbers and ids alone', () => {
    expect(redactSensitive('order 12345, ten digits 9876543210')).toBe('order 12345, ten digits 9876543210');
    expect(redactSensitive({ count: 42, id: '018f3a52-7b1c-7c3d-9e4f-0123456789ab' })).toEqual({ count: 42, id: '018f3a52-7b1c-7c3d-9e4f-0123456789ab' });
  });

  it('errs on the side of masking: any 12-digit number is treated as identity-like', () => {
    // A phone number with country code is 12 digits. Masking it here is the
    // safe direction — contact details do not belong in verification audit
    // metadata either.
    expect(redactSensitive('phone +919876543210')).toBe(`phone +${REDACTED}`);
  });

  it('drops values under keys that name KYC attributes', () => {
    const out = redactSensitive({ aadhaarNumber: 'x', otp: '123456', dateOfBirth: '1990', kycDocument: 'b64', provider: 'mock', failureCode: 'X', nested: { uid: '1' } });
    expect(out).toEqual({ aadhaarNumber: REDACTED, otp: REDACTED, dateOfBirth: REDACTED, kycDocument: REDACTED, provider: 'mock', failureCode: 'X', nested: { uid: REDACTED } });
  });

  it('isFreeOfSensitiveData distinguishes clean from dirty metadata', () => {
    expect(isFreeOfSensitiveData({ provider: 'mock', method: 'MOCK' })).toBe(true);
    expect(isFreeOfSensitiveData({ provider: 'mock', otp: '1' })).toBe(false);
  });
});

describe('status logic', () => {
  const past = new Date(Date.now() - 1000);
  const future = new Date(Date.now() + 86_400_000);

  it('a verified record past its expiry is EXPIRED and loses the badge', () => {
    expect(effectiveStatus({ status: 'VERIFIED', expiresAt: past })).toBe('EXPIRED');
    expect(isBadgeActive({ status: 'VERIFIED', expiresAt: past })).toBe(false);
    expect(isBadgeActive({ status: 'VERIFIED', expiresAt: future })).toBe(true);
    expect(isBadgeActive({ status: 'VERIFIED', expiresAt: null })).toBe(true);
    expect(effectiveStatus(null)).toBe('NOT_STARTED');
  });

  it('only non-terminal-success states can be (re)started', () => {
    expect(['NOT_STARTED', 'FAILED', 'EXPIRED', 'RETRY_REQUIRED'].every((s) => canStartVerification(s as never))).toBe(true);
    expect(canStartVerification('VERIFIED')).toBe(false);
    expect(canStartVerification('PENDING')).toBe(false);
  });

  it('maps provider outcomes onto user-facing states', () => {
    expect(transitionFor({ status: 'PENDING' })).toEqual({ next: 'PENDING' });
    expect(transitionFor({ status: 'FAILED', failureCode: 'X', retryable: true })).toEqual({ next: 'RETRY_REQUIRED', failureCode: 'X' });
    expect(transitionFor({ status: 'FAILED', failureCode: 'X', retryable: false })).toEqual({ next: 'FAILED', failureCode: 'X' });
    expect(transitionFor({ status: 'CANCELLED' })).toEqual({ next: 'RETRY_REQUIRED', failureCode: 'CANCELLED_BY_USER' });
    expect(transitionFor({ status: 'EXPIRED' })).toEqual({ next: 'EXPIRED', failureCode: 'SESSION_EXPIRED' });
  });

  it('messages explain a duplicate identity without revealing anything', () => {
    expect(statusMessage('IDENTITY', 'FAILED', 'DUPLICATE_IDENTITY')).toMatch(/already been used/);
    expect(statusMessage('IDENTITY', 'VERIFIED')).toBe('Your identity is verified.');
  });
});
