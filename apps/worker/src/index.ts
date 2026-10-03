import { Worker, type ConnectionOptions, type Job, type Processor } from 'bullmq';
import { queuePrefix, type JobData, type JobName, type QueueName } from '@app/jobs';
import type { WorkerContext } from './context';
import { sendEmail, sendPush, sendSms } from './processors/delivery';
import {
  aggregateDaily,
  buildDataExport,
  cleanStaleUploads,
  expireStories,
  expireVerifications,
  processAccountDeletions,
  purgeDeleted,
} from './processors/maintenance';
import { cleanupMedia, processMedia } from './processors/media';
import { expireEnforcement, flushViews, recordAffinity, refreshTrending, runModerationCheck, syncSearchIndex } from './processors/signals';

export type { WorkerContext } from './context';
export { mediaToolsAvailable } from './lib/ffmpeg';

type Handler<Q extends QueueName, N extends JobName<Q>> = (ctx: WorkerContext, job: Job<JobData<Q, N>>) => Promise<unknown>;
type Handlers = { [Q in QueueName]: { [N in JobName<Q>]: Handler<Q, N> } };

/** Every job name in every queue must have a handler; the compiler enforces it. */
const HANDLERS: Handlers = {
  media: { process: processMedia, cleanup: cleanupMedia },
  notifications: { push: sendPush },
  email: { send: sendEmail },
  sms: { send: sendSms },
  search: { index: syncSearchIndex },
  moderation: { check: runModerationCheck, 'expire-enforcement': (ctx) => expireEnforcement(ctx) },
  feed: { 'refresh-trending': (ctx) => refreshTrending(ctx), 'flush-views': (ctx) => flushViews(ctx), affinity: recordAffinity },
  analytics: { 'aggregate-daily': aggregateDaily },
  maintenance: {
    'expire-stories': (ctx) => expireStories(ctx),
    'expire-verifications': (ctx) => expireVerifications(ctx),
    'purge-deleted': (ctx) => purgeDeleted(ctx),
    'process-account-deletions': (ctx) => processAccountDeletions(ctx),
    'data-export': buildDataExport,
    'stale-uploads': (ctx) => cleanStaleUploads(ctx),
  },
};

/** How many jobs of each queue run at once in one worker process. */
const CONCURRENCY: Record<QueueName, number> = {
  media: 2, // CPU-bound (ffmpeg / sharp): scale by adding worker replicas
  notifications: 10,
  email: 5,
  sms: 5,
  search: 10,
  moderation: 5,
  feed: 10,
  analytics: 1,
  maintenance: 1,
};

export interface RunningWorkers {
  workers: Worker[];
  close(): Promise<void>;
}

export interface StartOptions {
  /** Restrict to some queues (e.g. a dedicated media-worker deployment). */
  queues?: QueueName[];
}

/**
 * Start one BullMQ worker per queue. `connectionFactory` must return a fresh
 * connection each time: BullMQ workers block on Redis and cannot share one.
 */
export function startWorkers(ctx: WorkerContext, connectionFactory: () => ConnectionOptions, options: StartOptions = {}): RunningWorkers {
  const names = options.queues ?? (Object.keys(HANDLERS) as QueueName[]);
  const workers = names.map((queue) => {
    const processor: Processor = async (job) => {
      const handler = (HANDLERS[queue] as Record<string, Handler<QueueName, never> | undefined>)[job.name];
      if (!handler) throw new Error(`no handler for ${queue}:${job.name}`);
      return handler(ctx, job as never);
    };
    const worker = new Worker(queue, processor, {
      connection: connectionFactory(),
      prefix: queuePrefix(),
      concurrency: CONCURRENCY[queue],
    });
    worker.on('failed', (job, err) => {
      ctx.logger.error({ queue, job: job?.name, jobId: job?.id, attempt: job?.attemptsMade, err }, 'job failed');
      // Report once a job is out of retries (or can never succeed): that is a
      // failure someone has to look at. Earlier attempts are just retries, and
      // a rejected upload is the user's file, not a fault.
      const exhausted = !job || job.attemptsMade >= (job.opts.attempts ?? 1) || err.name === 'UnrecoverableError';
      if (exhausted && err.name !== 'MediaRejected') {
        ctx.errors?.capture(err, { kind: 'job', queue, job: job?.name, jobId: job?.id, attempt: job?.attemptsMade });
      }
    });
    worker.on('error', (err) => ctx.logger.error({ queue, err }, 'worker error'));
    return worker;
  });

  return {
    workers,
    async close() {
      // Lets in-flight jobs finish before the connections are dropped.
      await Promise.all(workers.map((w) => w.close()));
    },
  };
}

const MINUTE = 60_000;

/** Register the recurring jobs. Idempotent: safe to call from every replica. */
export async function scheduleRecurringJobs(ctx: WorkerContext): Promise<void> {
  const { jobs } = ctx;
  await Promise.all([
    jobs.schedule('feed', 'flush-views', 30_000, {}),
    jobs.schedule('feed', 'refresh-trending', 5 * MINUTE, {}),
    jobs.schedule('moderation', 'expire-enforcement', 5 * MINUTE, {}),
    jobs.schedule('analytics', 'aggregate-daily', 30 * MINUTE, {}),
    jobs.schedule('maintenance', 'expire-stories', 15 * MINUTE, {}),
    jobs.schedule('maintenance', 'expire-verifications', 15 * MINUTE, {}),
    jobs.schedule('maintenance', 'stale-uploads', 60 * MINUTE, {}),
    jobs.schedule('maintenance', 'process-account-deletions', 60 * MINUTE, {}),
    jobs.schedule('maintenance', 'purge-deleted', 24 * 60 * MINUTE, {}),
  ]);
}
