import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

/**
 * Point the process at isolated test resources, derived from the developer's
 * `.env` (or from the CI environment):
 *
 *   database   same server, a database whose name ends in `_test`
 *   redis      same server, logical database 1
 *   storage    same endpoint, `*-test-*` buckets
 *   queues     a separate key prefix
 *
 * Nothing here can touch development data: the harness additionally refuses
 * to truncate a database whose name does not contain "test".
 */
export function applyTestEnv(): void {
  if (process.env.__TEST_ENV_APPLIED) return;
  const envFile = path.join(root, '.env');
  if (existsSync(envFile)) dotenv.config({ path: envFile, override: false, quiet: true });

  process.env.NODE_ENV = 'test';
  process.env.LOG_LEVEL = 'silent';

  const database = new URL(process.env.DATABASE_URL ?? 'postgresql://localhost:5432/real_test');
  const name = database.pathname.replace(/^\//, '');
  if (!name.includes('test')) database.pathname = `/${name.replace(/_dev$/, '') || 'real'}_test`;
  process.env.DATABASE_URL = database.toString();

  const redis = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');
  redis.pathname = '/1';
  process.env.REDIS_URL = redis.toString();

  process.env.STORAGE_ENDPOINT ??= 'http://localhost:9000';
  process.env.STORAGE_ACCESS_KEY ??= 'test-access-key';
  process.env.STORAGE_SECRET_KEY ??= 'test-secret-key';
  process.env.STORAGE_BUCKET = 'real-test-media';
  process.env.STORAGE_BUCKET_UPLOADS = 'real-test-uploads';
  process.env.STORAGE_BUCKET_PRIVATE = 'real-test-private';
  process.env.CDN_URL = `${process.env.STORAGE_ENDPOINT.replace(/\/+$/, '')}/real-test-media`;
  process.env.QUEUE_PREFIX = 'real-test:jobs';

  // Secrets: reuse the developer's, or generate throwaway ones (CI).
  for (const key of ['JWT_SECRET', 'SESSION_SECRET', 'IDENTITY_FINGERPRINT_PEPPER']) {
    if (!process.env[key] || process.env[key]!.length < 32) process.env[key] = randomBytes(36).toString('base64url');
  }

  process.env.APP_URL = 'http://localhost:3000';
  process.env.API_URL = 'http://localhost:4000';
  process.env.CORS_ORIGINS = 'http://localhost:3000';
  process.env.COOKIE_SECURE = 'false';
  process.env.TRUST_PROXY = '0';
  process.env.VERIFICATION_PROVIDER = 'mock';
  process.env.EMAIL_PROVIDER = 'console';
  process.env.SMS_PROVIDER = 'console';
  process.env.GOOGLE_CLIENT_ID = '';
  process.env.CLAMAV_HOST = '';
  process.env.__TEST_ENV_APPLIED = '1';
}

export const repoRoot = root;
