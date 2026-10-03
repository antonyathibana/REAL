import type { VerificationType } from '@app/types';

/**
 * The provider contract.
 *
 * The rest of the application talks only to this interface. Swapping KYC
 * vendors means writing one adapter that implements it; nothing else changes.
 *
 * Design rules an adapter MUST follow:
 *
 *  1. The user completes verification on the provider's own surface (redirect
 *     or hosted SDK). Aadhaar numbers, OTPs, documents and biometrics are
 *     entered there and never pass through, or get stored by, this platform.
 *  2. The adapter returns only the minimal outcome below. It must not return,
 *     log or cache raw KYC attributes (name, DOB, address, photo, UID).
 *  3. `identityToken` is an opaque, stable, provider-issued token for the
 *     verified person (for example a tokenised reference). It must NOT be the
 *     Aadhaar number or anything reversible to it. The platform immediately
 *     HMACs it and discards the original.
 *  4. Only use an entity authorised for the verification method concerned,
 *     under a contract that permits this use case.
 */

export type ProviderEnvironment = 'development' | 'sandbox' | 'production';

export interface ProviderCapabilities {
  /** Whether the provider can return a stable per-person token (rule 3). */
  uniqueIdentityToken: boolean;
  /** Whether the provider pushes results via signed webhooks. */
  webhooks: boolean;
  /** Verification methods this adapter may report, for documentation. */
  methods: readonly string[];
}

export interface CreateSessionInput {
  /** Our verification_attempts.id, passed to the provider as its client reference. */
  attemptId: string;
  type: VerificationType;
  /** Where the provider sends the user back to when they finish or cancel. */
  returnUrl: string;
  locale?: string;
}

export interface ProviderSession {
  /** Opaque provider session id. Safe to store. */
  providerSessionId: string;
  /** URL of the provider-hosted flow to send the user to. */
  redirectUrl: string;
  expiresAt: Date;
}

export type ProviderOutcome =
  | { status: 'PENDING' }
  | {
      status: 'VERIFIED';
      /** The provider's transaction reference (verification_reference_id). */
      referenceId: string;
      /** e.g. AADHAAR_OTP_EKYC, DIGILOCKER, OFFLINE_XML — as named by the provider. */
      method: string;
      verifiedAt: Date;
      /** When the provider considers the verification stale, if it says. */
      expiresAt?: Date | null;
      /** See rule 3. Null when the provider cannot supply one. */
      identityToken: string | null;
    }
  | { status: 'FAILED'; referenceId?: string; failureCode: string; retryable: boolean }
  | { status: 'EXPIRED' }
  | { status: 'CANCELLED' };

export interface WebhookInput {
  headers: Record<string, string | undefined>;
  /** The exact bytes received; signatures are computed over these. */
  rawBody: Buffer;
}

export interface VerificationProvider {
  readonly name: string;
  readonly environment: ProviderEnvironment;
  readonly capabilities: ProviderCapabilities;
  /**
   * False when no provider is configured (see DisabledVerificationProvider).
   * The product then shows identity verification as unavailable instead of
   * offering a flow that cannot complete.
   */
  readonly available: boolean;

  /** Start a hosted verification session for one attempt. */
  createSession(input: CreateSessionInput): Promise<ProviderSession>;

  /**
   * Fetch the authoritative outcome server-to-server. The platform never
   * trusts an outcome reported by the browser.
   */
  getResult(providerSessionId: string): Promise<ProviderOutcome>;

  /**
   * Authenticate an inbound webhook and return the session it refers to, or
   * null when the signature is invalid. The caller then calls getResult().
   */
  verifyWebhook?(input: WebhookInput): Promise<{ providerSessionId: string } | null>;
}

/** Tiny key-value store abstraction (Redis in practice) for adapters that need state. */
export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
}

export class ProviderNotConfiguredError extends Error {
  constructor(provider: string, detail: string) {
    super(`Verification provider "${provider}" is not configured: ${detail}`);
    this.name = 'ProviderNotConfiguredError';
  }
}

export class ProviderRequestError extends Error {
  constructor(
    provider: string,
    detail: string,
    public readonly retryable = true,
  ) {
    super(`Verification provider "${provider}" request failed: ${detail}`);
    this.name = 'ProviderRequestError';
  }
}
