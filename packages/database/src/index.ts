import { Prisma, PrismaClient } from '@prisma/client';
import { getEnv } from '@app/config';

export * from '@prisma/client';
export { Prisma, PrismaClient };
export * from './visibility';

/** A client or an interactive-transaction handle; services accept either. */
export type Db = PrismaClient | Prisma.TransactionClient;

const globalForPrisma = globalThis as unknown as { __prisma?: PrismaClient };

/**
 * Process-wide Prisma client.
 *
 * Connection pooling: Prisma keeps its own pool per process, sized with the
 * `connection_limit` query parameter of DATABASE_URL. In production put
 * PgBouncer (transaction mode, `?pgbouncer=true`) in front of PostgreSQL so
 * API and worker replicas can scale without exhausting server connections.
 */
/**
 * Force every connection's session time zone to UTC.
 *
 * DateTime columns are `timestamp(3)` holding UTC. If the session time zone
 * were the server's local zone, `CURRENT_TIMESTAMP` defaults and any
 * `timestamp`/`timestamptz` comparison in raw SQL would be silently shifted.
 * Pinning the session to UTC makes the database agree with the application
 * regardless of where PostgreSQL is hosted.
 */
export function withUtcSession(databaseUrl: string): string {
  try {
    const url = new URL(databaseUrl);
    const existing = url.searchParams.get('options');
    if (existing?.includes('timezone')) return databaseUrl;
    url.searchParams.set('options', [existing, '-c timezone=UTC'].filter(Boolean).join(' '));
    return url.toString();
  } catch {
    return databaseUrl;
  }
}

export function getPrisma(): PrismaClient {
  if (!globalForPrisma.__prisma) {
    const env = getEnv();
    globalForPrisma.__prisma = new PrismaClient({
      datasourceUrl: withUtcSession(env.DATABASE_URL),
      // Query errors are thrown to the caller, which decides whether they are
      // expected (a unique-constraint conflict becomes a 409) or a real fault
      // (logged once, with the request id). Printing them here as well would
      // fill the logs with stack traces for ordinary conflicts.
      log: env.LOG_LEVEL === 'trace' ? ['query', 'warn'] : ['warn'],
    });
  }
  return globalForPrisma.__prisma;
}

export async function disconnectPrisma(): Promise<void> {
  if (globalForPrisma.__prisma) {
    await globalForPrisma.__prisma.$disconnect();
    globalForPrisma.__prisma = undefined;
  }
}

/** True when `err` is a Prisma unique-constraint violation (P2002). */
export function isUniqueViolation(err: unknown, field?: string): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') return false;
  if (!field) return true;
  const target = err.meta?.target;
  if (Array.isArray(target)) return target.some((t) => String(t).includes(field));
  return typeof target === 'string' ? target.includes(field) : false;
}

/** True when `err` is a Prisma "record not found" error (P2025). */
export function isNotFound(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025';
}
