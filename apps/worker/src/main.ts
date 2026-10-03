import { createServer } from 'node:http';
import { Emitter } from '@socket.io/redis-emitter';
import { Redis } from 'ioredis';
import pino from 'pino';
import { EnvValidationError, getEnv, productionNotices } from '@app/config';
import { getPrisma } from '@app/database';
import { JobProducer, createQueueConnection } from '@app/jobs';
import { createErrorReporter } from '@app/observability';
import { createSearchProvider } from '@app/search';
import { getStorage } from '@app/storage';
import { userRoom } from '@app/types';
import type { WorkerContext } from './context';
import { mediaToolsAvailable, scheduleRecurringJobs, startWorkers } from './index';

async function main(): Promise<void> {
  const env = getEnv();
  const logger = pino({
    name: 'worker',
    level: env.LOG_LEVEL,
    redact: { paths: ['*.params.code', '*.params.link', '*.password', '*.token'], censor: '[REDACTED]' },
    transport: env.isDevelopment
      ? { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } }
      : undefined,
  });

  const errors = createErrorReporter({
    dsn: env.SENTRY_DSN,
    service: 'worker',
    environment: env.NODE_ENV,
    release: process.env.RELEASE_VERSION,
    onFailure: (reason) => logger.warn({ reason }, 'error report not delivered'),
  });
  if (env.isProduction) for (const notice of productionNotices(env)) logger.warn({ notice }, `configuration: ${notice}`);

  const prisma = getPrisma();
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });
  redis.on('error', (err) => logger.error({ err }, 'redis connection error'));
  const producerConnection = createQueueConnection(env.REDIS_URL);
  const jobs = new JobProducer(producerConnection);
  // Realtime events reach browsers through the API's Socket.IO Redis adapter.
  const emitter = new Emitter(redis.duplicate());

  const ctx: WorkerContext = {
    env,
    logger,
    prisma,
    redis,
    storage: getStorage(),
    jobs,
    search: createSearchProvider(prisma),
    errors,
    emit: (userId, event, payload) => {
      (emitter.to(userRoom(userId)) as unknown as { emit: (e: string, p: unknown) => void }).emit(event, payload);
    },
  };

  await prisma.$queryRaw`SELECT 1`;
  if (!(await mediaToolsAvailable())) {
    logger.warn('ffmpeg / ffprobe not found: video uploads will fail until they are installed (images are unaffected)');
  }

  const running = startWorkers(ctx, () => createQueueConnection(env.REDIS_URL));
  await scheduleRecurringJobs(ctx);
  logger.info({ queues: running.workers.map((w) => w.name) }, 'worker started');

  // Minimal health endpoint for orchestrators (liveness / readiness).
  const port = Number(process.env.WORKER_PORT ?? 0);
  const health = port
    ? createServer((req, res) => {
        if (req.url !== '/health' && req.url !== '/ready') {
          res.writeHead(404).end();
          return;
        }
        Promise.all([prisma.$queryRaw`SELECT 1`, redis.ping(), ctx.storage.ping(), jobs.counts()])
          .then(() => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true })))
          .catch(() => res.writeHead(503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false })));
      }).listen(port)
    : null;

  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'worker shutting down');
    const force = setTimeout(() => process.exit(1), 30_000);
    force.unref();
    running
      .close()
      .then(() => jobs.close())
      .then(() => errors.flush())
      .then(() => prisma.$disconnect())
      .catch((err: unknown) => logger.error({ err }, 'error during shutdown'))
      .finally(() => {
        health?.close();
        producerConnection.disconnect();
        redis.disconnect();
        process.exit(0);
      });
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('unhandledRejection', (reason) => {
    logger.error({ err: reason }, 'unhandled rejection');
    errors.capture(reason, { kind: 'unhandledRejection' });
  });
}

main().catch((err: unknown) => {
  console.error(err instanceof EnvValidationError ? err.message : err);
  process.exit(1);
});
