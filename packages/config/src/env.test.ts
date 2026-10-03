import { describe, expect, it } from 'vitest';
import { brand } from './brand';
import { EnvValidationError, parseEnv, productionNotices } from './env';
import { rateLimits, uploadRules } from './limits';

const secret = (seed: string) => seed.repeat(8).slice(0, 48);

const valid = {
  DATABASE_URL: 'postgresql://app:pw@db:5432/app',
  REDIS_URL: 'redis://redis:6379',
  JWT_SECRET: secret('jwt-secret-'),
  SESSION_SECRET: secret('session-secret-'),
  IDENTITY_FINGERPRINT_PEPPER: secret('pepper-value-'),
  STORAGE_ACCESS_KEY: 'access-key',
  STORAGE_SECRET_KEY: 'secret-key-value',
  CDN_URL: 'https://cdn.example.org',
};

const production = {
  ...valid,
  NODE_ENV: 'production',
  APP_URL: 'https://app.example.org',
  API_URL: 'https://api.example.org',
  CORS_ORIGINS: 'https://app.example.org',
  COOKIE_SECURE: 'true',
  VERIFICATION_PROVIDER: 'production',
  VERIFICATION_PROVIDER_KEY: 'key',
  VERIFICATION_PROVIDER_URL: 'https://kyc.example.org/v1',
  VERIFICATION_WEBHOOK_SECRET: secret('webhook-secret-'),
  EMAIL_PROVIDER: 'smtp',
  EMAIL_FROM: 'App <no-reply@app-mail.test>',
  SMTP_HOST: 'smtp.example.org',
  EMAIL_PROVIDER_KEY: 'smtp-password',
  SMS_PROVIDER: 'http',
  SMS_HTTP_URL: 'https://sms.example.org/send',
  SMS_PROVIDER_KEY: 'sms-key',
  STORAGE_ENDPOINT: 'https://s3.example.org',
  CLAMAV_HOST: 'clamav',
};

/** The smallest honest production deployment: optional capabilities switched off. */
const minimalProduction = {
  ...production,
  VERIFICATION_PROVIDER: 'none',
  VERIFICATION_PROVIDER_KEY: undefined,
  VERIFICATION_PROVIDER_URL: undefined,
  VERIFICATION_WEBHOOK_SECRET: undefined,
  SMS_PROVIDER: 'none',
  SMS_HTTP_URL: undefined,
  SMS_PROVIDER_KEY: undefined,
  CLAMAV_HOST: undefined,
};

const problemsOf = (source: Record<string, string | undefined>): string[] => {
  try {
    parseEnv(source);
    return [];
  } catch (err) {
    if (err instanceof EnvValidationError) return err.problems;
    throw err;
  }
};

describe('parseEnv', () => {
  it('accepts a complete development configuration and derives helpers', () => {
    const env = parseEnv({ ...valid, CORS_ORIGINS: 'http://a.test, http://b.test' });
    expect(env.isDevelopment).toBe(true);
    expect(env.corsOrigins).toEqual(['http://a.test', 'http://b.test']);
    expect(env.buckets).toEqual({ media: 'real-media', uploads: 'real-media-uploads', private: 'real-media-private' });
    expect(env.VERIFICATION_PROVIDER).toBe('mock');
  });

  it('has no default for any secret', () => {
    for (const key of ['JWT_SECRET', 'SESSION_SECRET', 'IDENTITY_FINGERPRINT_PEPPER', 'DATABASE_URL', 'REDIS_URL', 'STORAGE_ACCESS_KEY', 'STORAGE_SECRET_KEY'] as const) {
      const source: Record<string, string | undefined> = { ...valid, [key]: undefined };
      expect(problemsOf(source).join(' '), key).toContain(key);
    }
  });

  it('rejects short secrets and leftover placeholders', () => {
    expect(problemsOf({ ...valid, JWT_SECRET: 'short' }).join(' ')).toMatch(/at least 32 characters/);
    expect(problemsOf({ ...valid, SESSION_SECRET: '__GENERATE_ME__' }).length).toBeGreaterThan(0);
  });

  it('production refuses every development-only setting', () => {
    const problems = problemsOf({ ...valid, NODE_ENV: 'production' }).join('\n');
    expect(problems).toMatch(/COOKIE_SECURE must be true/);
    expect(problems).toMatch(/APP_URL must use https/);
    expect(problems).toMatch(/VERIFICATION_PROVIDER=mock is DEVELOPMENT ONLY/);
    expect(problems).toMatch(/EMAIL_PROVIDER=console is DEVELOPMENT ONLY/);
    expect(problems).toMatch(/SMS_PROVIDER=console is DEVELOPMENT ONLY/);
  });

  it('production requires distinct secrets and real provider credentials', () => {
    expect(problemsOf({ ...production, SESSION_SECRET: production.JWT_SECRET }).join(' ')).toMatch(/must differ/);
    expect(problemsOf({ ...production, IDENTITY_FINGERPRINT_PEPPER: production.JWT_SECRET }).join(' ')).toMatch(/IDENTITY_FINGERPRINT_PEPPER must differ/);
    expect(problemsOf({ ...production, VERIFICATION_PROVIDER_KEY: '' }).join(' ')).toMatch(/VERIFICATION_PROVIDER_KEY/);
    expect(problemsOf({ ...production, VERIFICATION_WEBHOOK_SECRET: 'short' }).join(' ')).toMatch(/VERIFICATION_WEBHOOK_SECRET/);
    expect(problemsOf({ ...production, VERIFICATION_PROVIDER_URL: 'http://kyc.example.org' }).join(' ')).toMatch(/VERIFICATION_PROVIDER_URL must use https/);
    expect(problemsOf({ ...production, STORAGE_SECRET_KEY: '__SET_ME__' }).join(' ')).toMatch(/placeholders/);
    expect(problemsOf({ ...production, SMS_HTTP_URL: undefined }).join(' ')).toMatch(/SMS_HTTP_URL/);
    expect(problemsOf({ ...production, SMTP_HOST: undefined }).join(' ')).toMatch(/SMTP_HOST/);
    expect(problemsOf({ ...production, EMAIL_FROM: 'REAL <no-reply@real.example>' }).join(' ')).toMatch(/EMAIL_FROM/);
    expect(problemsOf({ ...production, CDN_URL: 'http://cdn.example.org' }).join(' ')).toMatch(/CDN_URL must use https/);
    expect(problemsOf({ ...production, STORAGE_ENDPOINT: 'http://minio:9000' }).join(' ')).toMatch(/STORAGE_ENDPOINT must use https/);
    expect(problemsOf({ ...production, API_URL: 'http://api.example.org' }).join(' ')).toMatch(/API_URL must use https/);
    expect(problemsOf({ ...production, CORS_ORIGINS: 'https://app.example.org,http://evil.test' }).join(' ')).toMatch(/CORS_ORIGINS/);
    expect(problemsOf({ ...production, VAPID_PUBLIC_KEY: 'public-only' }).join(' ')).toMatch(/VAPID/);
  });

  it('production never accepts a sandbox identity provider', () => {
    expect(problemsOf({ ...production, VERIFICATION_PROVIDER: 'sandbox' }).join(' ')).toMatch(/sandbox would issue test verifications/);
  });

  it('accepts a fully configured production environment', () => {
    const env = parseEnv(production);
    expect(env.isProduction).toBe(true);
    expect(env.features).toEqual({ phone: true, identityVerification: true, fileAttachments: true, webPush: false });
  });

  it('accepts a production environment with optional capabilities switched off, and says what is off', () => {
    const env = parseEnv(minimalProduction);
    expect(env.features).toEqual({ phone: false, identityVerification: false, fileAttachments: false, webPush: false });
    const notices = productionNotices(env).join('\n');
    expect(notices).toMatch(/identity verification is OFF/);
    expect(notices).toMatch(/SMS is OFF/);
    expect(notices).toMatch(/document attachments in messages are disabled/);
  });

  it('development keeps every capability available for local testing', () => {
    expect(parseEnv(valid).features).toEqual({ phone: true, identityVerification: true, fileAttachments: true, webPush: false });
  });
});

describe('static configuration', () => {
  it('brand colours are valid hex values', () => {
    const flat = [
      brand.colors.primary,
      brand.colors.primaryHover,
      brand.colors.accent,
      brand.colors.danger,
      ...Object.values(brand.colors.light),
      ...Object.values(brand.colors.dark),
      brand.colors.chart.light,
      brand.colors.chart.dark,
      ...brand.colors.avatarTints,
    ];
    for (const colour of flat) expect(colour).toMatch(/^#[0-9A-Fa-f]{6}$/);
  });

  it('upload rules never allow executable or script-capable types', () => {
    const allowed = Object.values(uploadRules).flatMap((r) => [...r.mime]);
    for (const banned of ['image/svg+xml', 'text/html', 'application/javascript', 'application/x-msdownload', 'application/x-sh']) {
      expect(allowed).not.toContain(banned);
    }
  });

  it('authentication endpoints are limited more tightly than general traffic', () => {
    const perMinute = (l: { limit: number; windowSec: number }) => (l.limit / l.windowSec) * 60;
    expect(perMinute(rateLimits.authLogin)).toBeLessThan(perMinute(rateLimits.global));
    expect(perMinute(rateLimits.authRegister)).toBeLessThan(perMinute(rateLimits.authLogin));
  });
});
