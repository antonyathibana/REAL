import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { Env } from '@app/config';
import type { PrismaClient } from '@app/database';
import type { JobProducer } from '@app/jobs';
import type { SearchProvider } from '@app/search';
import type { ObjectStorage } from '@app/storage';
import type { VerificationProvider } from '@app/verification';
import type { Realtime } from './realtime';

/**
 * Everything the API needs from the outside world, assembled once at boot
 * (see bootstrap.ts) and read by services through the `deps` object.
 *
 * Services depend on these interfaces, not on concrete clients, which is what
 * lets a module be lifted out into its own service later: give it its own
 * `Deps` and put a network call where the function call used to be.
 */
export interface Deps {
  env: Env;
  prisma: PrismaClient;
  redis: Redis;
  jobs: JobProducer;
  storage: ObjectStorage;
  search: SearchProvider;
  verification: VerificationProvider;
  realtime: Realtime;
  logger: Logger;
  flags: {
    /** Tests switch rate limiting off except where it is the thing under test. */
    rateLimit: boolean;
  };
  startedAt: Date;
}

export const deps = {} as Deps;

export function initDeps(values: Deps): void {
  Object.assign(deps, values);
}
