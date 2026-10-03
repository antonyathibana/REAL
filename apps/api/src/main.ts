import { createServer } from 'node:http';
import { EnvValidationError } from '@app/config';
import { createApp } from './app';
import { boot } from './bootstrap';
import { deps } from './core/deps';
import { reportError } from './core/logger';
import { SocketRealtime } from './core/realtime';

async function main(): Promise<void> {
  const { shutdown } = boot();
  const { env, logger } = deps;

  const app = createApp();
  const server = createServer(app);
  // Attach the WebSocket gateway to the same HTTP server and make it the
  // realtime implementation every service uses.
  deps.realtime = new SocketRealtime(server, { env, redis: deps.redis, prisma: deps.prisma, logger });

  // Fail fast if the database is unreachable rather than serving 500s.
  await deps.prisma.$queryRaw`SELECT 1`;

  server.keepAliveTimeout = 65_000;
  server.listen(env.API_PORT, () => {
    logger.info({ port: env.API_PORT, env: env.NODE_ENV }, `API listening on http://localhost:${env.API_PORT}`);
  });

  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'shutting down');
    // Stop accepting connections, let in-flight requests finish, then close.
    const force = setTimeout(() => process.exit(1), 15_000);
    force.unref();
    server.close(() => {
      shutdown()
        .catch((err: unknown) => reportError(logger, err))
        .finally(() => process.exit(0));
    });
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('unhandledRejection', (reason) => reportError(logger, reason, { kind: 'unhandledRejection' }));
  process.on('uncaughtException', (err) => {
    reportError(logger, err, { kind: 'uncaughtException' });
    stop('uncaughtException');
  });
}

main().catch((err: unknown) => {
  if (err instanceof EnvValidationError) {
    console.error(err.message);
  } else {
    console.error('API failed to start:', err);
  }
  process.exit(1);
});
