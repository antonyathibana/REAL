import { describe, expect, it } from 'vitest';
import { describeUserAgent, networkPrefix } from './device';
import { checkPasswordPolicy, hashPassword, needsRehash, verifyPassword } from './password';
import { PERMISSIONS, ROLE_PERMISSIONS, canManageRole, hasPermission } from './rbac';
import {
  TokenError,
  createCsrfToken,
  generateOtp,
  hashToken,
  keyedHash,
  randomToken,
  signAccessToken,
  verifyAccessToken,
  verifyCsrfToken,
} from './tokens';

const SECRET = 'unit-test-secret-that-is-long-enough-000000';

describe('passwords', () => {
  it('hashes with argon2id and verifies', async () => {
    const hash = await hashPassword('correct-horse-battery');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(hash).not.toContain('correct-horse');
    expect(await verifyPassword(hash, 'correct-horse-battery')).toBe(true);
    expect(await verifyPassword(hash, 'wrong')).toBe(false);
  });

  it('produces a different hash each time (salted)', async () => {
    expect(await hashPassword('same-password-1')).not.toBe(await hashPassword('same-password-1'));
  });

  it('treats a malformed hash as a failed verification, not an exception', async () => {
    expect(await verifyPassword('not-a-hash', 'x')).toBe(false);
  });

  it('flags hashes made with weaker parameters for rehash', async () => {
    expect(needsRehash(await hashPassword('whatever-123'))).toBe(false);
    expect(needsRehash('$argon2id$v=19$m=4096,t=1,p=1$c2FsdA$aGFzaA')).toBe(true);
    expect(needsRehash('$2b$10$legacybcrypt')).toBe(true);
  });

  it('rejects common, repeated and self-referential passwords', () => {
    expect(checkPasswordPolicy('password123')).toMatch(/common/);
    expect(checkPasswordPolicy('aaaaaaaaaaaa')).toMatch(/repeated/);
    expect(checkPasswordPolicy('asha_rao_2026!', { username: 'asha_rao' })).toMatch(/username/);
    expect(checkPasswordPolicy('meera2026!!xx', { email: 'meera@example.org' })).toMatch(/email/);
    expect(checkPasswordPolicy('a-long-unrelated-passphrase', { username: 'asha_rao' })).toBeNull();
  });
});

describe('access tokens', () => {
  it('round-trips the subject and session id', async () => {
    const token = await signAccessToken({ sub: 'user-1', sid: 'session-1' }, SECRET, 60);
    expect(await verifyAccessToken(token, SECRET)).toEqual({ sub: 'user-1', sid: 'session-1' });
  });

  it('rejects a token signed with another secret', async () => {
    const token = await signAccessToken({ sub: 'u', sid: 's' }, SECRET, 60);
    await expect(verifyAccessToken(token, `${SECRET}x`)).rejects.toMatchObject({ reason: 'invalid' });
  });

  it('rejects a tampered payload', async () => {
    const token = await signAccessToken({ sub: 'user-1', sid: 's' }, SECRET, 60);
    const [header, , signature] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ sub: 'admin', sid: 's', iss: 'real-api', aud: 'real-web', exp: 9999999999 })).toString('base64url');
    await expect(verifyAccessToken(`${header}.${forged}.${signature}`, SECRET)).rejects.toBeInstanceOf(TokenError);
  });

  it('rejects the "none" algorithm', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: 'u', sid: 's', iss: 'real-api', aud: 'real-web', exp: 9999999999 })).toString('base64url');
    await expect(verifyAccessToken(`${header}.${payload}.`, SECRET)).rejects.toBeInstanceOf(TokenError);
  });

  it('reports expiry distinctly so the client knows to refresh', async () => {
    const token = await signAccessToken({ sub: 'u', sid: 's' }, SECRET, -10);
    await expect(verifyAccessToken(token, SECRET)).rejects.toMatchObject({ reason: 'expired' });
  });
});

describe('random tokens and hashes', () => {
  it('random tokens are long, URL-safe and unique', () => {
    const a = randomToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(a);
  });

  it('OTPs are always six digits', () => {
    for (let i = 0; i < 200; i += 1) expect(generateOtp()).toMatch(/^\d{6}$/);
  });

  it('keyed hashes depend on the key and are unambiguous about part boundaries', () => {
    expect(keyedHash('k1', 'a', 'b')).not.toBe(keyedHash('k2', 'a', 'b'));
    expect(keyedHash('k1', 'ab', 'c')).not.toBe(keyedHash('k1', 'a', 'bc'));
    expect(hashToken('abc')).toHaveLength(64);
  });

  it('CSRF tokens verify only with the secret that minted them', () => {
    const token = createCsrfToken(SECRET);
    expect(verifyCsrfToken(token, SECRET)).toBe(true);
    expect(verifyCsrfToken(token, 'another-secret')).toBe(false);
    expect(verifyCsrfToken(`${token.split('.')[0]}.forged`, SECRET)).toBe(false);
    expect(verifyCsrfToken('garbage', SECRET)).toBe(false);
  });
});

describe('role-based access control', () => {
  it('super admin holds every permission', () => {
    expect(ROLE_PERMISSIONS.SUPER_ADMIN).toEqual(PERMISSIONS);
  });

  it('each role has exactly the access its job needs', () => {
    expect(hasPermission('MODERATOR', 'moderation.review')).toBe(true);
    expect(hasPermission('MODERATOR', 'moderation.rules')).toBe(false);
    expect(hasPermission('MODERATOR', 'users.view_contact')).toBe(false);
    expect(hasPermission('SUPPORT', 'users.view_contact')).toBe(true);
    expect(hasPermission('SUPPORT', 'content.remove')).toBe(false);
    expect(hasPermission('ANALYST', 'analytics.view')).toBe(true);
    expect(hasPermission('ANALYST', 'users.view')).toBe(false);
    expect(hasPermission('ADMIN', 'staff.manage')).toBe(false);
    expect(hasPermission('ADMIN', 'config.edit')).toBe(false);
    expect(hasPermission(null, 'dashboard.view')).toBe(false);
  });

  it('roles can only be managed from strictly above', () => {
    expect(canManageRole('SUPER_ADMIN', 'ADMIN')).toBe(true);
    expect(canManageRole('ADMIN', 'ADMIN')).toBe(false);
    expect(canManageRole('SUPER_ADMIN', 'SUPER_ADMIN')).toBe(false);
    expect(canManageRole('MODERATOR', 'ADMIN')).toBe(false);
  });
});

describe('device helpers', () => {
  it('describes common user agents coarsely', () => {
    expect(describeUserAgent('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36').name).toBe('Chrome on Android');
    expect(describeUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1').name).toBe('Safari on iOS');
    expect(describeUserAgent(null).name).toBe('Unknown device');
  });

  it('groups addresses by network prefix', () => {
    expect(networkPrefix('203.0.113.42')).toBe('203.0.113.0/24');
    expect(networkPrefix('::ffff:203.0.113.42')).toBe('203.0.113.0/24');
    expect(networkPrefix('2001:db8:abcd:12::1')).toBe('2001:db8:abcd::/48');
    expect(networkPrefix(null)).toBeNull();
  });
});
