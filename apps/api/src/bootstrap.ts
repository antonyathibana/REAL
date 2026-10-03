import { Redis } from 'ioredis';
import { getEnv, productionNotices, type Env } from '@app/config';
import { getPrisma } from '@app/database';
import { JobProducer, createQueueConnection } from '@app/jobs';
import { createSearchProvider } from '@app/search';
import { getStorage } from '@app/storage';
import { createVerificationProvider, type KeyValueStore } from '@app/verification';
import { initDeps, type Deps } from './core/deps';
import { createErrorReporter } from '@app/observability';
import { createLogger, getErrorReporter, setErrorReporter } from './core/logger';
import { NullRealtime } from './core/realtime';

/** Redis-backed key-value store for provider adapters that need short-lived state. */
function redisKeyValueStore(redis: Redis): KeyValueStore {
  return {
    get: (key) => redis.get(key),
    set: async (key, value, ttlSeconds) => {
      await redis.set(key, value, 'EX', ttlSeconds);
    },
    del: async (key) => {
      await redis.del(key);
    },
  };
}

export interface BootResult {
  deps: Deps;
  /**
   * Close every connection opened here. `keepDatabase` leaves the shared
   * Prisma client connected — for callers (the test harness) that boot the
   * app several times in one process and so share that client.
   */
  shutdown(options?: { keepDatabase?: boolean }): Promise<void>;
}

/**
 * Construct every external dependency and register it. This is the only
 * place concrete implementations are chosen; everything else sees interfaces.
 */
export function boot(overrides: Partial<Deps> = {}, env: Env = getEnv()): BootResult {
  const logger = createLogger(env, 'api');
  setErrorReporter(
    createErrorReporter({
      dsn: env.SENTRY_DSN,
      service: 'api',
      environment: env.NODE_ENV,
      release: process.env.RELEASE_VERSION,
      onFailure: (reason) => logger.warn({ reason }, 'error report not delivered'),
    }),
  );
  const prisma = getPrisma();
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3, enableReadyCheck: true });
  redis.on('error', (err) => logger.error({ err }, 'redis connection error'));
  const queueConnection = createQueueConnection(env.REDIS_URL);
  queueConnection.on('error', (err) => logger.error({ err }, 'queue connection error'));
  const jobs = new JobProducer(queueConnection);

  const values: Deps = {
    env,
    logger,
    prisma,
    redis,
    jobs,
    storage: getStorage(),
    search: createSearchProvider(prisma),
    verification: createVerificationProvider(
      {
        provider: env.VERIFICATION_PROVIDER,
        nodeEnv: env.NODE_ENV,
        appUrl: env.APP_URL,
        baseUrl: env.VERIFICATION_PROVIDER_URL,
        apiKey: env.VERIFICATION_PROVIDER_KEY,
        webhookSecret: env.VERIFICATION_WEBHOOK_SECRET,
      },
      redisKeyValueStore(redis),
    ),
    realtime: new NullRealtime(),
    flags: { rateLimit: true },
    startedAt: new Date(),
    ...overrides,
  };
  initDeps(values);

  if (values.verification.available && values.verification.environment === 'development') {
    logger.warn('verification provider is MOCK — DEVELOPMENT ONLY, performs no real identity checks');
  }
  if (env.isProduction) {
    // Say plainly, once, which optional capabilities this deployment runs without.
    for (const notice of productionNotices(env)) logger.warn({ notice }, `configuration: ${notice}`);
  }

  return {
    deps: values,
    async shutdown(options = {}) {
      await getErrorReporter().flush();
      await values.realtime.close();
      await jobs.close();
      queueConnection.disconnect();
      redis.disconnect();
      if (!options.keepDatabase) await prisma.$disconnect();
    },
  };
}
