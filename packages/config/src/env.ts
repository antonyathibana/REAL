import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

/**
 * Typed, validated environment access.
 *
 * - Secrets have NO default values: a missing secret is a startup error.
 * - Production additionally refuses placeholder values, short secrets and
 *   development-only providers, so a misconfigured deploy fails fast instead
 *   of silently running insecurely.
 */

const PLACEHOLDER = /^(__.*__|change[-_ ]?me|replace[-_ ]?me|secret|password)?$/i;

const bool = z
  .union([z.boolean(), z.string()])
  .transform((v) => (typeof v === 'boolean' ? v : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== '' ? v.trim() : undefined));

const secret = (name: string) =>
  z
    .string({ error: `${name} is required` })
    .min(32, `${name} must be at least 32 characters (generate with: openssl rand -base64 48)`)
    .refine((v) => !PLACEHOLDER.test(v), `${name} is still a placeholder`);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  APP_URL: z.url().default('http://localhost:3000'),
  API_URL: z.url().default('http://localhost:4000'),
  API_PORT: z.coerce.number().int().positive().default(4000),
  CORS_ORIGINS: z.string().default('http://localhost:3000'),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),

  DATABASE_URL: z.string({ error: 'DATABASE_URL is required' }).min(1),
  REDIS_URL: z.string({ error: 'REDIS_URL is required' }).min(1),

  JWT_SECRET: secret('JWT_SECRET'),
  SESSION_SECRET: secret('SESSION_SECRET'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(180).default(30),
  COOKIE_SECURE: bool.default(false),
  COOKIE_DOMAIN: optionalString,
  GOOGLE_CLIENT_ID: optionalString,

  STORAGE_ENDPOINT: optionalString,
  STORAGE_REGION: z.string().default('ap-south-1'),
  STORAGE_FORCE_PATH_STYLE: bool.default(true),
  STORAGE_ACCESS_KEY: z.string({ error: 'STORAGE_ACCESS_KEY is required' }).min(1),
  STORAGE_SECRET_KEY: z.string({ error: 'STORAGE_SECRET_KEY is required' }).min(1),
  STORAGE_BUCKET: z.string().default('real-media'),
  STORAGE_BUCKET_UPLOADS: optionalString,
  STORAGE_BUCKET_PRIVATE: optionalString,
  CDN_URL: z.string({ error: 'CDN_URL is required' }).min(1),
  CLAMAV_HOST: optionalString,
  CLAMAV_PORT: z.coerce.number().int().default(3310),

  EMAIL_PROVIDER: z.enum(['console', 'smtp']).default('console'),
  EMAIL_PROVIDER_KEY: optionalString,
  EMAIL_FROM: z.string().default('REAL <no-reply@real.example>'),
  SMTP_HOST: optionalString,
  SMTP_PORT: z.coerce.number().int().default(587),
  SMTP_USER: optionalString,
  /**
   * none    = no SMS at all: mobile-number sign-up and phone verification are
   *           switched off and the product is email-only.
   * console = DEVELOPMENT ONLY (dev outbox, nothing is sent).
   * http    = real delivery through an HTTPS gateway (see docs/deployment).
   */
  SMS_PROVIDER: z.enum(['none', 'console', 'http']).default('console'),
  SMS_PROVIDER_KEY: optionalString,
  SMS_HTTP_URL: optionalString,
  /** Registered sender id / header (India: DLT). Passed through to the gateway. */
  SMS_SENDER_ID: optionalString,
  /** DLT template ids for the two messages the platform sends. */
  SMS_TEMPLATE_PHONE_OTP: optionalString,
  SMS_TEMPLATE_RECOVERY_CODE: optionalString,

  /**
   * none       = identity verification is off; the product says so.
   * mock       = DEVELOPMENT ONLY.
   * sandbox    = gateway adapter against a provider's test environment.
   * production = gateway adapter against a provider's live environment.
   */
  VERIFICATION_PROVIDER: z.enum(['none', 'mock', 'sandbox', 'production']).default('mock'),
  VERIFICATION_PROVIDER_KEY: optionalString,
  VERIFICATION_PROVIDER_URL: optionalString,
  VERIFICATION_WEBHOOK_SECRET: optionalString,
  IDENTITY_FINGERPRINT_PEPPER: secret('IDENTITY_FINGERPRINT_PEPPER'),

  PAYMENT_PROVIDER: z.enum(['none']).default('none'),
  PAYMENT_PROVIDER_KEY: optionalString,

  VAPID_PUBLIC_KEY: optionalString,
  VAPID_PRIVATE_KEY: optionalString,
  VAPID_SUBJECT: z.string().default('mailto:ops@real.example'),

  SENTRY_DSN: optionalString,
  METRICS_TOKEN: optionalString,

  RETENTION_ANALYTICS_DAYS: z.coerce.number().int().min(1).default(395),
  RETENTION_LOGIN_EVENTS_DAYS: z.coerce.number().int().min(1).default(180),
  RETENTION_DELETED_CONTENT_DAYS: z.coerce.number().int().min(1).default(30),
  ACCOUNT_DELETION_GRACE_DAYS: z.coerce.number().int().min(1).default(30),
});

type RawEnv = z.infer<typeof envSchema>;

export interface Env extends RawEnv {
  isProduction: boolean;
  isDevelopment: boolean;
  isTest: boolean;
  corsOrigins: string[];
  buckets: { media: string; uploads: string; private: string };
  /** Capabilities, derived from configuration, that the product may offer. */
  features: {
    /** Mobile-number sign-up and phone verification (needs an SMS provider). */
    phone: boolean;
    /** Identity verification through a provider. */
    identityVerification: boolean;
    /** Raw document attachments in messages (need a malware scanner in production). */
    fileAttachments: boolean;
    webPush: boolean;
  };
}

export class EnvValidationError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid environment configuration:\n  - ${problems.join('\n  - ')}`);
    this.name = 'EnvValidationError';
  }
}

/**
 * Extra rules that only apply when NODE_ENV=production.
 *
 * The principle: a production deployment may switch an optional capability
 * OFF (identity verification, SMS, document attachments), but it may never
 * run one in a development-only or half-configured state. So `none` is
 * always acceptable and anything else must be fully configured.
 */
function productionProblems(e: RawEnv): string[] {
  const problems: string[] = [];
  const https = (value: string | undefined) => Boolean(value?.startsWith('https://'));

  if (!e.COOKIE_SECURE) problems.push('COOKIE_SECURE must be true in production');
  if (!https(e.APP_URL)) problems.push('APP_URL must use https in production');
  if (!https(e.API_URL)) problems.push('API_URL must use https in production');
  if (e.CORS_ORIGINS.split(',').some((o) => o.trim() !== '' && !https(o.trim()))) {
    problems.push('CORS_ORIGINS must list https origins only in production');
  }
  if (e.JWT_SECRET === e.SESSION_SECRET) problems.push('JWT_SECRET and SESSION_SECRET must differ');
  if (e.IDENTITY_FINGERPRINT_PEPPER === e.JWT_SECRET || e.IDENTITY_FINGERPRINT_PEPPER === e.SESSION_SECRET) {
    problems.push('IDENTITY_FINGERPRINT_PEPPER must differ from JWT_SECRET and SESSION_SECRET');
  }

  switch (e.VERIFICATION_PROVIDER) {
    case 'none':
      break;
    case 'mock':
      problems.push('VERIFICATION_PROVIDER=mock is DEVELOPMENT ONLY and cannot run in production (use "none" to switch verification off)');
      break;
    case 'sandbox':
      problems.push('VERIFICATION_PROVIDER=sandbox would issue test verifications to real users; use "production" or "none"');
      break;
    case 'production':
      if (!e.VERIFICATION_PROVIDER_KEY || !e.VERIFICATION_PROVIDER_URL) {
        problems.push('VERIFICATION_PROVIDER_KEY and VERIFICATION_PROVIDER_URL are required for a real provider');
      } else if (!https(e.VERIFICATION_PROVIDER_URL)) {
        problems.push('VERIFICATION_PROVIDER_URL must use https');
      }
      if (!e.VERIFICATION_WEBHOOK_SECRET || e.VERIFICATION_WEBHOOK_SECRET.length < 32) {
        problems.push('VERIFICATION_WEBHOOK_SECRET (at least 32 characters) is required for a real provider');
      }
      break;
  }

  if (e.EMAIL_PROVIDER === 'console') problems.push('EMAIL_PROVIDER=console is DEVELOPMENT ONLY');
  if (e.EMAIL_PROVIDER === 'smtp' && (!e.SMTP_HOST || !e.EMAIL_PROVIDER_KEY)) {
    problems.push('SMTP_HOST and EMAIL_PROVIDER_KEY are required when EMAIL_PROVIDER=smtp');
  }
  if (/\.example>?$|@real\.example/.test(e.EMAIL_FROM)) problems.push('EMAIL_FROM still uses the placeholder example domain');

  if (e.SMS_PROVIDER === 'console') {
    problems.push('SMS_PROVIDER=console is DEVELOPMENT ONLY (use "none" for an email-only deployment)');
  } else if (e.SMS_PROVIDER === 'http') {
    if (!e.SMS_HTTP_URL || !e.SMS_PROVIDER_KEY) problems.push('SMS_HTTP_URL and SMS_PROVIDER_KEY are required when SMS_PROVIDER=http');
    else if (!https(e.SMS_HTTP_URL)) problems.push('SMS_HTTP_URL must use https');
  }

  if (PLACEHOLDER.test(e.STORAGE_ACCESS_KEY) || PLACEHOLDER.test(e.STORAGE_SECRET_KEY)) {
    problems.push('STORAGE_ACCESS_KEY / STORAGE_SECRET_KEY are placeholders');
  }
  if (!https(e.CDN_URL)) problems.push('CDN_URL must use https in production');
  if (e.STORAGE_ENDPOINT && !https(e.STORAGE_ENDPOINT)) problems.push('STORAGE_ENDPOINT must use https in production');
  if (Boolean(e.VAPID_PUBLIC_KEY) !== Boolean(e.VAPID_PRIVATE_KEY)) {
    problems.push('VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be set together (or both left empty to disable web push)');
  }
  return problems;
}

/** Non-fatal production notes: capabilities that are switched off by configuration. */
export function productionNotices(e: Pick<RawEnv, 'VERIFICATION_PROVIDER' | 'SMS_PROVIDER' | 'CLAMAV_HOST' | 'VAPID_PUBLIC_KEY' | 'SENTRY_DSN' | 'METRICS_TOKEN'>): string[] {
  const notices: string[] = [];
  if (e.VERIFICATION_PROVIDER === 'none') notices.push('identity verification is OFF (VERIFICATION_PROVIDER=none)');
  if (e.SMS_PROVIDER === 'none') notices.push('SMS is OFF: mobile-number sign-up and phone verification are disabled (SMS_PROVIDER=none)');
  if (!e.CLAMAV_HOST) notices.push('no malware scanner (CLAMAV_HOST): document attachments in messages are disabled; photos and videos are still re-encoded');
  if (!e.VAPID_PUBLIC_KEY) notices.push('web push is OFF (no VAPID keys)');
  if (!e.SENTRY_DSN) notices.push('no error-tracking DSN (SENTRY_DSN): errors go to the structured log only');
  if (!e.METRICS_TOKEN) notices.push('/metrics is disabled (no METRICS_TOKEN)');
  return notices;
}

export function parseEnv(source: Record<string, string | undefined>): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    throw new EnvValidationError(
      parsed.error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)),
    );
  }
  const e = parsed.data;
  if (e.NODE_ENV === 'production') {
    const problems = productionProblems(e);
    if (problems.length) throw new EnvValidationError(problems);
  }
  return {
    ...e,
    isProduction: e.NODE_ENV === 'production',
    isDevelopment: e.NODE_ENV === 'development',
    isTest: e.NODE_ENV === 'test',
    corsOrigins: e.CORS_ORIGINS.split(',')
      .map((o) => o.trim())
      .filter(Boolean),
    buckets: {
      media: e.STORAGE_BUCKET,
      uploads: e.STORAGE_BUCKET_UPLOADS ?? `${e.STORAGE_BUCKET}-uploads`,
      private: e.STORAGE_BUCKET_PRIVATE ?? `${e.STORAGE_BUCKET}-private`,
    },
    features: {
      phone: e.SMS_PROVIDER !== 'none',
      identityVerification: e.VERIFICATION_PROVIDER !== 'none',
      // Photos, videos and voice notes are validated and (for media) re-encoded.
      // Documents are stored as uploaded, so outside development they are only
      // accepted when every upload is scanned for malware first.
      fileAttachments: e.NODE_ENV !== 'production' || Boolean(e.CLAMAV_HOST),
      webPush: Boolean(e.VAPID_PUBLIC_KEY && e.VAPID_PRIVATE_KEY),
    },
  };
}

/** Walk up from this file to the repository root (the dir holding .env.example). */
export function findRepoRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(path.join(dir, '.env.example')) || existsSync(path.join(dir, 'docker-compose.yml'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

let loadedFile = false;

/** Load `.env` (or `.env.test` under NODE_ENV=test) from the repo root once. */
export function loadEnvFile(): void {
  if (loadedFile) return;
  loadedFile = true;
  const root = findRepoRoot();
  const candidates = process.env.NODE_ENV === 'test' ? ['.env.test', '.env'] : ['.env'];
  for (const name of candidates) {
    const file = path.join(root, name);
    if (existsSync(file)) {
      // Real environment variables always win over the file.
      dotenv.config({ path: file, override: false, quiet: true });
    }
  }
}

let cached: Env | undefined;

/** The validated environment. Parsed lazily and cached. */
export function getEnv(): Env {
  if (!cached) {
    loadEnvFile();
    cached = parseEnv(process.env);
  }
  return cached;
}

/** Test helper: drop the cache so the next getEnv() re-reads process.env. */
export function resetEnvCache(): void {
  cached = undefined;
}
