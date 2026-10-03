import { createHmac } from 'node:crypto';

/**
 * Data-minimisation guards for the verification subsystem.
 */

/**
 * One-way fingerprint of a provider-issued identity token.
 *
 * HMAC with a server-side pepper means the stored value cannot be reversed or
 * correlated with another system's data, yet the same person always maps to
 * the same fingerprint, which is all the duplicate check needs. The pepper is
 * a secret; rotating it invalidates existing links (users re-verify).
 */
export function identityFingerprint(pepper: string, provider: string, identityToken: string): string {
  return createHmac('sha256', pepper).update(`${provider}\u0000${identityToken}`).digest('hex');
}

/** Keys that name KYC attributes. Matched case-insensitively anywhere in the key. */
const SENSITIVE_KEY =
  /aadhaar|aadhar|uidai|biometric|iris|(^|_)(uid|vid|otp|pan|dob)($|_)|date_?of_?birth|kyc_?(data|doc)|document|photo|residential|father|mother|passport|voter/i;

/** 12-digit runs (optionally grouped 4-4-4) look like Aadhaar numbers; 16 like VIDs. */
const AADHAAR_LIKE_SOURCE = '(?<!\\d)(?:\\d[ -]?){11}\\d(?!\\d)|(?<!\\d)(?:\\d[ -]?){15}\\d(?!\\d)';
const aadhaarLike = (flags = '') => new RegExp(AADHAAR_LIKE_SOURCE, flags);

export const REDACTED = '[REDACTED]';

/**
 * Defence in depth for anything persisted or logged about a verification
 * (audit metadata, error details). Drops keys that name KYC attributes and
 * masks any Aadhaar/VID-shaped number, so that even a careless adapter cannot
 * leak identity data into our database or logs.
 */
export function redactSensitive<T>(value: T, depth = 0): T {
  if (depth > 6) return REDACTED as unknown as T;
  if (typeof value === 'string') return value.replace(aadhaarLike('g'), REDACTED) as unknown as T;
  if (typeof value === 'number' || typeof value === 'bigint') {
    return (aadhaarLike().test(String(value)) ? REDACTED : value) as unknown as T;
  }
  if (Array.isArray(value)) return value.map((v) => redactSensitive(v, depth + 1)) as unknown as T;
  if (value instanceof Date) return value;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      // camelCase -> snake_case so `dateOfBirth` and `date_of_birth` match alike.
      const normalized = k.replace(/([a-z0-9])([A-Z])/g, '$1_$2');
      out[k] = SENSITIVE_KEY.test(normalized) ? REDACTED : redactSensitive(v, depth + 1);
    }
    return out as T;
  }
  return value;
}

/** True when `value` contains nothing redactSensitive would change. */
export function isFreeOfSensitiveData(value: unknown): boolean {
  return JSON.stringify(redactSensitive(value)) === JSON.stringify(value);
}
