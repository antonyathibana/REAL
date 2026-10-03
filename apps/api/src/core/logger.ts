import pino, { type Logger } from 'pino';
import type { Env } from '@app/config';
import { createErrorReporter, type ErrorContext, type ErrorReporter } from '@app/observability';

/**
 * Structured JSON logs. Credentials and tokens are redacted at the logger so
 * they cannot reach log storage even if a caller logs a whole request.
 */
export function createLogger(env: Env, name: string): Logger {
  return pino({
    name,
    level: env.isTest ? 'silent' : env.LOG_LEVEL,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-csrf-token"]',
        'res.headers["set-cookie"]',
        '*.password',
        '*.currentPassword',
        '*.newPassword',
        '*.token',
        '*.idToken',
        '*.code',
        '*.refreshToken',
        '*.passwordHash',
      ],
      censor: '[REDACTED]',
    },
    transport: env.isDevelopment
      ? { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } }
      : undefined,
  });
}

let reporter: ErrorReporter = createErrorReporter({ service: 'api', environment: 'development' });

/** Install the process-wide error reporter (called once at boot). */
export function setErrorReporter(next: ErrorReporter): void {
  reporter = next;
}

export function getErrorReporter(): ErrorReporter {
  return reporter;
}

/**
 * The single funnel for unexpected errors: every unhandled error in the API
 * is logged here and forwarded to the error tracker when one is configured
 * (SENTRY_DSN). `context` must only carry correlation ids and the route
 * template — never request bodies or headers.
 */
export function reportError(logger: Logger, err: unknown, context: ErrorContext = {}): void {
  logger.error({ err, ...context }, 'unhandled error');
  reporter.capture(err, context);
}
