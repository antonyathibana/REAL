import { isFreeOfSensitiveData } from './minimization';
import type { ProviderOutcome, ProviderSession, VerificationProvider } from './provider';

/**
 * Provider contract checks.
 *
 * Framework-agnostic assertions every adapter must satisfy. The unit tests
 * run them against the mock provider; run them against a new adapter (in the
 * provider's sandbox) before trusting it. Each check returns a list of
 * violations — empty means the adapter conforms.
 */

export function checkSession(provider: VerificationProvider, session: ProviderSession, now = new Date()): string[] {
  const problems: string[] = [];
  if (!session.providerSessionId) problems.push('providerSessionId is empty');
  try {
    const url = new URL(session.redirectUrl);
    if (provider.environment === 'production' && url.protocol !== 'https:') {
      problems.push('production redirectUrl must be https');
    }
  } catch {
    problems.push('redirectUrl is not a valid URL');
  }
  if (!(session.expiresAt instanceof Date) || session.expiresAt <= now) problems.push('expiresAt must be in the future');
  if (!isFreeOfSensitiveData(session)) problems.push('session contains identity-like data');
  return problems;
}

export function checkOutcome(provider: VerificationProvider, outcome: ProviderOutcome): string[] {
  const problems: string[] = [];
  const allowedKeys: Record<ProviderOutcome['status'], string[]> = {
    PENDING: ['status'],
    VERIFIED: ['status', 'referenceId', 'method', 'verifiedAt', 'expiresAt', 'identityToken'],
    FAILED: ['status', 'referenceId', 'failureCode', 'retryable'],
    EXPIRED: ['status'],
    CANCELLED: ['status'],
  };
  const extra = Object.keys(outcome).filter((k) => !allowedKeys[outcome.status].includes(k));
  if (extra.length) problems.push(`outcome carries unexpected fields: ${extra.join(', ')}`);

  if (outcome.status === 'VERIFIED') {
    if (!outcome.referenceId) problems.push('VERIFIED outcome needs a referenceId');
    if (!outcome.method) problems.push('VERIFIED outcome needs a method');
    if (!(outcome.verifiedAt instanceof Date)) problems.push('verifiedAt must be a Date');
    if (provider.capabilities.uniqueIdentityToken && !outcome.identityToken) {
      problems.push('provider declares uniqueIdentityToken but returned none');
    }
    if (outcome.identityToken && /^\d{12}$|^\d{16}$/.test(outcome.identityToken.replace(/[ -]/g, ''))) {
      problems.push('identityToken looks like a raw Aadhaar number / VID — it must be an opaque token');
    }
    if (!isFreeOfSensitiveData({ referenceId: outcome.referenceId, method: outcome.method })) {
      problems.push('referenceId / method contain identity-like data');
    }
  }
  if (outcome.status === 'FAILED' && !outcome.failureCode) problems.push('FAILED outcome needs a failureCode');
  return problems;
}
