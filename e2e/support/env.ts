import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

/**
 * The end-to-end stack is a complete, isolated copy of the product:
 *
 *   web     production build of the Next.js app        http://localhost:3100
 *   api     the real API                                http://localhost:4100
 *   worker  the real job processors                     (health on :4101)
 *   data    database `<name>_e2e`, Redis db 2, `*-e2e-*` buckets
 *
 * It never touches development data, and the DEVELOPMENT ONLY providers
 * (console email / SMS outbox, mock identity verification) stand in for the
 * external services, exactly as they do in local development.
 */
export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const WEB_PORT = 3100;
export const API_PORT = 4100;
export const WORKER_PORT = 4101;
export const WEB_URL = `http://localhost:${WEB_PORT}`;
export const API_URL = `http://localhost:${API_PORT}`;

/** Staff account created by e2e/support/prepare.ts. A throwaway credential for a throwaway database. */
export const ADMIN = { username: 'e2e_admin', email: 'e2e_admin@example.test', password: 'E2e-admin-pass-1!' };
/** Password used for every account the tests register. */
export const PASSWORD = 'E2e-member-pass-1!';

/**
 * The colleges created by e2e/support/prepare.ts. Fictional, on the reserved
 * `.test` top-level domain.
 *
 *   COLLEGE        the pilot: its students may sign up
 *   OTHER_COLLEGE  exists with its own departments, but is not open; it is
 *                  there so the tests can try to cross from one college into
 *                  another and be refused
 */
export const COLLEGE = {
  name: 'E2E Institute of Science',
  shortName: 'EIS',
  slug: 'e2e-institute-of-science',
  domain: 'students.e2e-institute.test',
  departments: { 'Computer Science': { 'B.Sc Computer Science': 3, BCA: 3 }, Management: { MBA: 2 } },
} as const;

export const OTHER_COLLEGE = {
  name: 'Other E2E College',
  shortName: 'OEC',
  slug: 'other-e2e-college',
  domain: 'other-e2e-college.test',
  departments: { Physics: { 'B.Sc Physics': 3 } },
} as const;

export function e2eEnv(): Record<string, string> {
  const envFile = path.join(repoRoot, '.env');
  const base: Record<string, string | undefined> = { ...process.env };
  if (existsSync(envFile)) Object.assign(base, dotenv.parse(readFileSync(envFile)), process.env);

  const database = new URL(base.DATABASE_URL ?? 'postgresql://localhost:5432/real_dev');
  const name = database.pathname.replace(/^\//, '').replace(/_(dev|test|e2e)$/, '') || 'real';
  database.pathname = `/${name}_e2e`;
  const redis = new URL(base.REDIS_URL ?? 'redis://localhost:6379');
  redis.pathname = '/2';
  const storageEndpoint = (base.STORAGE_ENDPOINT ?? 'http://localhost:9000').replace(/\/+$/, '');
  const secret = (key: string) => (base[key] && base[key]!.length >= 32 ? base[key]! : randomBytes(36).toString('base64url'));

  return {
    NODE_ENV: 'test',
    LOG_LEVEL: 'warn',
    APP_URL: WEB_URL,
    API_URL,
    API_PORT: String(API_PORT),
    WORKER_PORT: String(WORKER_PORT),
    CORS_ORIGINS: WEB_URL,
    TRUST_PROXY: '0',
    COOKIE_SECURE: 'false',
    COOKIE_DOMAIN: '',
    DATABASE_URL: database.toString(),
    REDIS_URL: redis.toString(),
    QUEUE_PREFIX: 'real-e2e:jobs',
    JWT_SECRET: secret('JWT_SECRET'),
    SESSION_SECRET: secret('SESSION_SECRET'),
    IDENTITY_FINGERPRINT_PEPPER: secret('IDENTITY_FINGERPRINT_PEPPER'),
    STORAGE_ENDPOINT: storageEndpoint,
    STORAGE_REGION: base.STORAGE_REGION ?? 'ap-south-1',
    STORAGE_FORCE_PATH_STYLE: 'true',
    STORAGE_ACCESS_KEY: base.STORAGE_ACCESS_KEY ?? '',
    STORAGE_SECRET_KEY: base.STORAGE_SECRET_KEY ?? '',
    STORAGE_BUCKET: 'real-e2e-media',
    STORAGE_BUCKET_UPLOADS: 'real-e2e-uploads',
    STORAGE_BUCKET_PRIVATE: 'real-e2e-private',
    CDN_URL: `${storageEndpoint}/real-e2e-media`,
    CLAMAV_HOST: '',
    EMAIL_PROVIDER: 'console',
    SMS_PROVIDER: 'console',
    VERIFICATION_PROVIDER: 'mock',
    GOOGLE_CLIENT_ID: '',
    VAPID_PUBLIC_KEY: '',
    VAPID_PRIVATE_KEY: '',
    // Web (inlined at build time).
    NEXT_PUBLIC_APP_URL: WEB_URL,
    NEXT_PUBLIC_WS_URL: API_URL,
    NEXT_PUBLIC_MEDIA_ORIGINS: storageEndpoint,
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: '',
    INTERNAL_API_URL: API_URL,
    NEXT_DIST_DIR: '.next-e2e',
    PORT: String(WEB_PORT),
  };
}
