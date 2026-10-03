import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { Env } from '@app/config';
import type { PrismaClient } from '@app/database';
import type { JobProducer } from '@app/jobs';
import type { ErrorReporter } from '@app/observability';
import type { SearchProvider } from '@app/search';
import type { ObjectStorage } from '@app/storage';
import type { ServerToClientEvents } from '@app/types';

type EventName = keyof ServerToClientEvents;

/** Everything a job processor needs. Built once in main.ts (or by tests). */
export interface WorkerContext {
  env: Env;
  logger: Logger;
  prisma: PrismaClient;
  redis: Redis;
  storage: ObjectStorage;
  jobs: JobProducer;
  search: SearchProvider;
  /** Error tracker. Optional so tests and scripts can omit it. */
  errors?: ErrorReporter;
  /** Push a realtime event to a user's sockets through the Redis adapter. */
  emit<E extends EventName>(userId: string, event: E, payload: Parameters<ServerToClientEvents[E]>[0]): void;
}
