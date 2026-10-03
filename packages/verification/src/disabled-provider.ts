import {
  ProviderNotConfiguredError,
  type CreateSessionInput,
  type ProviderCapabilities,
  type ProviderEnvironment,
  type ProviderOutcome,
  type ProviderSession,
  type VerificationProvider,
} from './provider';

/**
 * The provider used when identity verification is switched off
 * (VERIFICATION_PROVIDER=none).
 *
 * It lets the platform run — in production too — without an identity
 * provider, and without pretending to have one: `available` is false, so the
 * API reports the feature as unavailable and the web app says so instead of
 * offering a button. Every call fails loudly; nothing here can ever produce a
 * VERIFIED outcome.
 *
 * Business and creator verification are unaffected: those are staff-reviewed
 * applications and need no external provider.
 */
export class DisabledVerificationProvider implements VerificationProvider {
  readonly name = 'none';
  readonly available = false;
  readonly capabilities: ProviderCapabilities = { uniqueIdentityToken: false, webhooks: false, methods: [] };

  constructor(readonly environment: ProviderEnvironment) {}

  async createSession(_input: CreateSessionInput): Promise<ProviderSession> {
    throw new ProviderNotConfiguredError(this.name, 'identity verification is disabled (VERIFICATION_PROVIDER=none)');
  }

  async getResult(_providerSessionId: string): Promise<ProviderOutcome> {
    throw new ProviderNotConfiguredError(this.name, 'identity verification is disabled (VERIFICATION_PROVIDER=none)');
  }
}
