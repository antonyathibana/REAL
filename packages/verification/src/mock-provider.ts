import { randomBytes } from 'node:crypto';
import type {
  CreateSessionInput,
  KeyValueStore,
  ProviderCapabilities,
  ProviderOutcome,
  ProviderSession,
  VerificationProvider,
} from './provider';

/**
 * ============================================================================
 *  DEVELOPMENT ONLY — DevelopmentVerificationProvider
 * ============================================================================
 *
 * A stand-in for a real KYC provider so the whole verification journey can be
 * exercised locally and in automated tests. It performs NO identity checks,
 * contacts NO external service and has nothing to do with UIDAI or Aadhaar.
 *
 * The "hosted flow" is a page in this app (/verify/mock) where a tester picks
 * an outcome and one of three fictional personas. Approving the same persona
 * from two accounts is how the one-person-one-identity rule is tested.
 *
 * The constructor throws under NODE_ENV=production, and config validation
 * independently refuses VERIFICATION_PROVIDER=mock in production.
 */

export const MOCK_PERSONAS = ['persona-a', 'persona-b', 'persona-c'] as const;
export type MockPersona = (typeof MOCK_PERSONAS)[number];
export type MockOutcome = 'approve' | 'reject' | 'cancel';

interface MockSessionState {
  attemptId: string;
  returnUrl: string;
  createdAt: number;
  outcome: MockOutcome | null;
  persona: MockPersona | null;
  completedAt: number | null;
}

export interface MockProviderOptions {
  store: KeyValueStore;
  /** Base URL of the web app that hosts the mock flow page. */
  appUrl: string;
  nodeEnv: string;
  sessionTtlSeconds?: number;
}

const KEY = (id: string) => `verification:mock:${id}`;

export class DevelopmentVerificationProvider implements VerificationProvider {
  readonly name = 'mock';
  readonly environment = 'development' as const;
  readonly available = true;
  readonly capabilities: ProviderCapabilities = {
    uniqueIdentityToken: true,
    webhooks: false,
    methods: ['MOCK'],
  };

  private readonly ttl: number;

  constructor(private readonly options: MockProviderOptions) {
    if (options.nodeEnv === 'production') {
      throw new Error('DevelopmentVerificationProvider is DEVELOPMENT ONLY and must never be constructed in production.');
    }
    this.ttl = options.sessionTtlSeconds ?? 30 * 60;
  }

  async createSession(input: CreateSessionInput): Promise<ProviderSession> {
    const providerSessionId = `mock_${randomBytes(18).toString('base64url')}`;
    const state: MockSessionState = {
      attemptId: input.attemptId,
      returnUrl: input.returnUrl,
      createdAt: Date.now(),
      outcome: null,
      persona: null,
      completedAt: null,
    };
    await this.options.store.set(KEY(providerSessionId), JSON.stringify(state), this.ttl);
    const redirect = new URL('/verify/mock', this.options.appUrl);
    redirect.searchParams.set('session', providerSessionId);
    return {
      providerSessionId,
      redirectUrl: redirect.toString(),
      expiresAt: new Date(Date.now() + this.ttl * 1000),
    };
  }

  async getResult(providerSessionId: string): Promise<ProviderOutcome> {
    const state = await this.read(providerSessionId);
    if (!state) return { status: 'EXPIRED' };
    switch (state.outcome) {
      case null:
        return { status: 'PENDING' };
      case 'cancel':
        return { status: 'CANCELLED' };
      case 'reject':
        return { status: 'FAILED', referenceId: `mockref_${providerSessionId.slice(5, 17)}`, failureCode: 'MOCK_REJECTED', retryable: true };
      case 'approve':
        return {
          status: 'VERIFIED',
          referenceId: `mockref_${providerSessionId.slice(5, 17)}`,
          method: 'MOCK',
          verifiedAt: new Date(state.completedAt ?? Date.now()),
          expiresAt: null,
          // A fictional, stable per-persona token. It identifies nobody.
          identityToken: `mock-identity:${state.persona ?? 'persona-a'}`,
        };
    }
  }

  // ---- DEVELOPMENT-ONLY helpers used by the mock flow page -----------------

  /** What the mock page needs to render. Null when the session is unknown/expired. */
  async describeSession(providerSessionId: string): Promise<{ returnUrl: string; completed: boolean } | null> {
    const state = await this.read(providerSessionId);
    return state ? { returnUrl: state.returnUrl, completed: state.outcome !== null } : null;
  }

  /** Record the outcome the tester picked. Returns the URL to send them back to. */
  async completeSession(providerSessionId: string, outcome: MockOutcome, persona: MockPersona): Promise<string | null> {
    const state = await this.read(providerSessionId);
    if (!state) return null;
    if (state.outcome === null) {
      state.outcome = outcome;
      state.persona = persona;
      state.completedAt = Date.now();
      await this.options.store.set(KEY(providerSessionId), JSON.stringify(state), this.ttl);
    }
    return state.returnUrl;
  }

  private async read(providerSessionId: string): Promise<MockSessionState | null> {
    if (!providerSessionId.startsWith('mock_')) return null;
    const raw = await this.options.store.get(KEY(providerSessionId));
    return raw ? (JSON.parse(raw) as MockSessionState) : null;
  }
}

/** @deprecated The class is now called DevelopmentVerificationProvider. */
export const MockVerificationProvider = DevelopmentVerificationProvider;
export type MockVerificationProvider = DevelopmentVerificationProvider;

export function isMockProvider(provider: VerificationProvider): provider is DevelopmentVerificationProvider {
  return provider instanceof DevelopmentVerificationProvider;
}
