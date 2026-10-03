import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  ProviderNotConfiguredError,
  ProviderRequestError,
  type CreateSessionInput,
  type ProviderCapabilities,
  type ProviderEnvironment,
  type ProviderOutcome,
  type ProviderSession,
  type VerificationProvider,
  type WebhookInput,
} from './provider';

/**
 * Adapter for an authorised identity-verification provider, reached through
 * the REAL verification gateway contract (docs/verification/README.md).
 *
 * Why a gateway contract rather than one vendor's API: every licensed KYC
 * provider has its own API, auth scheme and webhook format, and which one a
 * deployment may use is a contractual and legal decision, not a code one. So
 * this adapter speaks one small, documented HTTP contract. An operator points
 * it either at a provider that offers a compatible hosted flow, or at a thin
 * bridge service that translates the contract to their contracted provider.
 *
 * What this adapter is NOT:
 *   - It is not an Aadhaar / UIDAI integration and never talks to UIDAI.
 *   - It never receives identity documents, numbers, OTPs or biometrics: the
 *     user completes verification on the provider's own hosted page.
 *   - It never reports success on its own: every outcome is fetched
 *     server-to-server from the configured provider.
 *
 * The contract, in full:
 *
 *   POST {baseUrl}/sessions
 *     Authorization: Bearer {apiKey}
 *     Idempotency-Key: {attemptId}
 *     { "clientReference", "type", "returnUrl", "locale" }
 *     -> 200/201 { "sessionId", "redirectUrl", "expiresAt" }
 *
 *   GET {baseUrl}/sessions/{sessionId}
 *     Authorization: Bearer {apiKey}
 *     -> 200 { "status": "PENDING" | "VERIFIED" | "FAILED" | "EXPIRED" | "CANCELLED",
 *              "referenceId"?, "method"?, "verifiedAt"?, "expiresAt"?,
 *              "identityToken"?, "failureCode"?, "retryable"? }
 *
 *   Webhook (provider -> POST /api/v1/verification/webhook)
 *     X-Verification-Timestamp: <unix seconds>
 *     X-Verification-Signature: sha256=<hex HMAC-SHA256(secret, "{timestamp}.{rawBody}")>
 *     { "sessionId" }
 *
 * Only the fields listed above are read. Anything else a provider sends is
 * ignored, so KYC attributes cannot enter the platform through this adapter.
 */

export interface HttpProviderConfig {
  baseUrl?: string;
  apiKey?: string;
  webhookSecret?: string;
  /** Request timeout for provider calls. */
  timeoutMs?: number;
  /** Accepted clock skew / replay window for webhooks. */
  webhookToleranceSec?: number;
  /** Injected for tests. Defaults to the global fetch. */
  fetch?: typeof fetch;
}

const OUTCOME_STATUSES = new Set(['PENDING', 'VERIFIED', 'FAILED', 'EXPIRED', 'CANCELLED']);
const SESSION_ID = /^[A-Za-z0-9_.:-]{6,200}$/;
/** A bare 12 or 16 digit number is an Aadhaar number / VID, never an opaque token. */
const RAW_IDENTITY_NUMBER = /^\d{12}$|^\d{16}$/;

const text = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, max) : null;

function date(value: unknown): Date | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export class HostedGatewayVerificationProvider implements VerificationProvider {
  readonly available = true;
  readonly capabilities: ProviderCapabilities = {
    uniqueIdentityToken: true,
    webhooks: true,
    // Reported per verification by the provider; not fixed by this adapter.
    methods: [],
  };

  constructor(
    readonly name: string,
    readonly environment: Exclude<ProviderEnvironment, 'development'>,
    private readonly config: HttpProviderConfig,
  ) {}

  private endpoint(path: string): string {
    const { baseUrl, apiKey } = this.config;
    if (!baseUrl || !apiKey) {
      throw new ProviderNotConfiguredError(this.name, 'VERIFICATION_PROVIDER_URL and VERIFICATION_PROVIDER_KEY must be set');
    }
    let url: URL;
    try {
      url = new URL(`${baseUrl.replace(/\/+$/, '')}${path}`);
    } catch {
      throw new ProviderNotConfiguredError(this.name, 'VERIFICATION_PROVIDER_URL is not a valid URL');
    }
    if (this.environment === 'production' && url.protocol !== 'https:') {
      throw new ProviderNotConfiguredError(this.name, 'VERIFICATION_PROVIDER_URL must use https in production');
    }
    return url.toString();
  }

  private async request(method: 'GET' | 'POST', path: string, body?: unknown, idempotencyKey?: string): Promise<Record<string, unknown>> {
    const url = this.endpoint(path);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs ?? 10_000);
    let response: Response;
    try {
      response = await (this.config.fetch ?? fetch)(url, {
        method,
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: controller.signal,
      });
    } catch (err) {
      const aborted = err instanceof Error && err.name === 'AbortError';
      throw new ProviderRequestError(this.name, aborted ? 'request timed out' : 'network error');
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      // The body is deliberately not included: it could carry identity data.
      throw new ProviderRequestError(this.name, `HTTP ${response.status}`, response.status >= 500 || response.status === 429);
    }
    try {
      const parsed: unknown = await response.json();
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
      return parsed as Record<string, unknown>;
    } catch {
      throw new ProviderRequestError(this.name, 'response was not a JSON object', false);
    }
  }

  async createSession(input: CreateSessionInput): Promise<ProviderSession> {
    const data = await this.request(
      'POST',
      '/sessions',
      { clientReference: input.attemptId, type: input.type, returnUrl: input.returnUrl, locale: input.locale ?? 'en-IN' },
      input.attemptId,
    );
    const providerSessionId = text(data.sessionId, 200);
    const redirect = text(data.redirectUrl, 2000);
    if (!providerSessionId || !SESSION_ID.test(providerSessionId) || !redirect) {
      throw new ProviderRequestError(this.name, 'session response is missing sessionId or redirectUrl', false);
    }
    let redirectUrl: URL;
    try {
      redirectUrl = new URL(redirect);
    } catch {
      throw new ProviderRequestError(this.name, 'redirectUrl is not a valid URL', false);
    }
    const insecure = redirectUrl.protocol !== 'https:';
    if (redirectUrl.protocol !== 'http:' && insecure) throw new ProviderRequestError(this.name, 'redirectUrl must be an http(s) URL', false);
    if (this.environment === 'production' && insecure) throw new ProviderRequestError(this.name, 'redirectUrl must use https', false);

    const expiresAt = date(data.expiresAt);
    return {
      providerSessionId,
      redirectUrl: redirectUrl.toString(),
      expiresAt: expiresAt && expiresAt > new Date() ? expiresAt : new Date(Date.now() + 30 * 60_000),
    };
  }

  async getResult(providerSessionId: string): Promise<ProviderOutcome> {
    if (!SESSION_ID.test(providerSessionId)) throw new ProviderRequestError(this.name, 'invalid session id', false);
    const data = await this.request('GET', `/sessions/${encodeURIComponent(providerSessionId)}`);
    const status = text(data.status, 20)?.toUpperCase();
    if (!status || !OUTCOME_STATUSES.has(status)) throw new ProviderRequestError(this.name, 'result has an unknown status', false);

    switch (status) {
      case 'PENDING':
        return { status: 'PENDING' };
      case 'EXPIRED':
        return { status: 'EXPIRED' };
      case 'CANCELLED':
        return { status: 'CANCELLED' };
      case 'FAILED':
        return {
          status: 'FAILED',
          referenceId: text(data.referenceId, 200) ?? undefined,
          failureCode: (text(data.failureCode, 60) ?? 'PROVIDER_REJECTED').toUpperCase().replace(/[^A-Z0-9_]/g, '_'),
          retryable: data.retryable !== false,
        };
      default: {
        const referenceId = text(data.referenceId, 200);
        const method = text(data.method, 60);
        if (!referenceId || !method) throw new ProviderRequestError(this.name, 'VERIFIED result is missing referenceId or method', false);
        const identityToken = text(data.identityToken, 500);
        // Rule 3 of the provider contract: an opaque token only. If a
        // provider (or a careless bridge) sends a raw identity number we
        // refuse the result outright rather than hash and keep it.
        if (identityToken && RAW_IDENTITY_NUMBER.test(identityToken.replace(/[\s-]/g, ''))) {
          throw new ProviderRequestError(this.name, 'identityToken is a raw identity number; an opaque token is required', false);
        }
        return {
          status: 'VERIFIED',
          referenceId,
          method,
          verifiedAt: date(data.verifiedAt) ?? new Date(),
          expiresAt: date(data.expiresAt),
          identityToken,
        };
      }
    }
  }

  async verifyWebhook(input: WebhookInput): Promise<{ providerSessionId: string } | null> {
    const secret = this.config.webhookSecret;
    if (!secret) throw new ProviderNotConfiguredError(this.name, 'VERIFICATION_WEBHOOK_SECRET must be set to accept webhooks');

    const timestamp = input.headers['x-verification-timestamp'];
    const signature = input.headers['x-verification-signature'];
    if (!timestamp || !signature || !/^\d{9,12}$/.test(timestamp)) return null;
    // Replay protection: the timestamp is part of the signed payload.
    const skew = Math.abs(Date.now() / 1000 - Number(timestamp));
    if (skew > (this.config.webhookToleranceSec ?? 300)) return null;
    const signed = Buffer.concat([Buffer.from(`${timestamp}.`), input.rawBody]);
    if (!verifyHmacSha256Signature(signed, signature, secret)) return null;

    try {
      const body: unknown = JSON.parse(input.rawBody.toString('utf8'));
      const sessionId = text((body as { sessionId?: unknown } | null)?.sessionId, 200);
      return sessionId && SESSION_ID.test(sessionId) ? { providerSessionId: sessionId } : null;
    } catch {
      return null;
    }
  }
}

/**
 * Constant-time check of an HMAC-SHA256 signature computed over raw bytes.
 * Accepts an optional `sha256=` prefix.
 */
export function verifyHmacSha256Signature(
  rawBody: Buffer,
  signature: string | undefined,
  secret: string,
  encoding: 'hex' | 'base64' = 'hex',
): boolean {
  if (!signature) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  let received: Buffer;
  try {
    received = Buffer.from(signature.replace(/^sha256=/, ''), encoding);
  } catch {
    return false;
  }
  return received.length === expected.length && timingSafeEqual(received, expected);
}

/** Sign a webhook body the way the gateway contract specifies (used by bridges and tests). */
export function signGatewayWebhook(rawBody: Buffer | string, secret: string, timestampSec = Math.floor(Date.now() / 1000)): { timestamp: string; signature: string } {
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody);
  const mac = createHmac('sha256', secret).update(Buffer.concat([Buffer.from(`${timestampSec}.`), body])).digest('hex');
  return { timestamp: String(timestampSec), signature: `sha256=${mac}` };
}
