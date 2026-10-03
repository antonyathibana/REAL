import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { SignJWT, jwtVerify, errors as joseErrors } from 'jose';

const ISSUER = 'real-api';
const AUDIENCE = 'real-web';

export interface AccessTokenClaims {
  /** users.id */
  sub: string;
  /** user_sessions.id — lets a single session be revoked server-side. */
  sid: string;
}

export class TokenError extends Error {
  constructor(public readonly reason: 'expired' | 'invalid') {
    super(`access token ${reason}`);
    this.name = 'TokenError';
  }
}

const keyCache = new Map<string, Uint8Array>();
function key(secret: string): Uint8Array {
  let k = keyCache.get(secret);
  if (!k) {
    k = new TextEncoder().encode(secret);
    keyCache.set(secret, k);
  }
  return k;
}

/** Short-lived HS256 access token. Carries identity only — never roles. */
export async function signAccessToken(claims: AccessTokenClaims, secret: string, ttlSeconds: number): Promise<string> {
  return new SignJWT({ sid: claims.sid })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(claims.sub)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(key(secret));
}

export async function verifyAccessToken(token: string, secret: string): Promise<AccessTokenClaims> {
  try {
    const { payload } = await jwtVerify(token, key(secret), {
      issuer: ISSUER,
      audience: AUDIENCE,
      algorithms: ['HS256'],
    });
    if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string') throw new TokenError('invalid');
    return { sub: payload.sub, sid: payload.sid };
  } catch (err) {
    if (err instanceof TokenError) throw err;
    if (err instanceof joseErrors.JWTExpired) throw new TokenError('expired');
    throw new TokenError('invalid');
  }
}

/** URL-safe random token with `bytes` bytes of entropy (default 256 bits). */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** SHA-256 of a high-entropy token. Fine unkeyed because the input is random. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Keyed hash for low-entropy secrets (OTPs) and pseudonymous identifiers. */
export function keyedHash(secret: string, ...parts: string[]): string {
  return createHmac('sha256', secret).update(parts.join('\u0000')).digest('hex');
}

export function generateOtp(digits = 6): string {
  return randomInt(0, 10 ** digits)
    .toString()
    .padStart(digits, '0');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Double-submit CSRF token: `<nonce>.<hmac(nonce)>`. The server can check it
 * was minted by us without storing anything, and the browser must echo the
 * cookie value in a header, which a cross-site form cannot do.
 */
export function createCsrfToken(secret: string): string {
  const nonce = randomToken(18);
  return `${nonce}.${keyedHash(secret, 'csrf', nonce)}`;
}

export function verifyCsrfToken(token: string, secret: string): boolean {
  const [nonce, mac] = token.split('.');
  if (!nonce || !mac) return false;
  return safeEqual(mac, keyedHash(secret, 'csrf', nonce));
}
