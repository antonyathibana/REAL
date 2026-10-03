import { hash, verify } from '@node-rs/argon2';

/**
 * Argon2id with parameters at or above the OWASP baseline
 * (19 MiB memory, 2 iterations, 1 lane). Parameters are encoded in the hash,
 * so they can be raised later and `needsRehash` upgrades users at login.
 */
const ARGON2_OPTIONS = {
  // 2 = Argon2id. (The enum is a `const enum`, which isolatedModules cannot import.)
  algorithm: 2,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
} as const;

export async function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    // Malformed hash: treat as a failed verification, never as an exception path.
    return false;
  }
}

/** True when the stored hash was produced with weaker parameters than today's. */
export function needsRehash(passwordHash: string): boolean {
  const match = /^\$argon2id\$v=\d+\$m=(\d+),t=(\d+),p=(\d+)\$/.exec(passwordHash);
  if (!match) return true;
  const [, m, t] = match;
  return Number(m) < ARGON2_OPTIONS.memoryCost || Number(t) < ARGON2_OPTIONS.timeCost;
}

/**
 * A fixed hash to verify against when the account does not exist, so the
 * login endpoint takes the same time either way (no user enumeration by
 * timing). Computed once, lazily.
 */
let dummyHash: Promise<string> | undefined;
export function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword('dummy-password-for-constant-time-comparison');
  return dummyHash;
}

const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password12', 'password123', 'passw0rd123', '1234567890', '12345678910', 'qwertyuiop',
  'qwerty12345', 'iloveyou123', 'india12345', 'welcome123', 'admin12345', 'letmein123', 'abcdefghij', '0987654321',
  'qwerty123456', '1q2w3e4r5t', 'aaaaaaaaaa', '1111111111', '0000000000', 'sachin12345', 'krishna12345',
]);

export interface PasswordContext {
  username?: string | null;
  email?: string | null;
  displayName?: string | null;
}

/**
 * Length-first policy (NIST 800-63B style): no composition rules, but reject
 * very common passwords, single-character repeats and passwords built from
 * the user's own identifiers. Returns a problem description or null.
 */
export function checkPasswordPolicy(password: string, ctx: PasswordContext = {}): string | null {
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) return 'That password is too common. Choose something harder to guess.';
  if (/^(.)\1+$/.test(password)) return 'Do not use a single repeated character.';
  const emailLocal = ctx.email?.split('@')[0]?.toLowerCase();
  const personal = [ctx.username?.toLowerCase(), emailLocal].filter((v): v is string => Boolean(v) && v!.length >= 4);
  if (personal.some((p) => lower.includes(p))) return 'Do not include your username or email in your password.';
  return null;
}
