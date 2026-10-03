import { Queue, type ConnectionOptions, type JobsOptions } from 'bullmq';
import { Redis, type RedisOptions } from 'ioredis';
import { brand } from '@app/config/brand';

/**
 * Background job contracts shared by the producer (API) and the consumer
 * (worker). Keeping names and payload types here means a job can never be
 * enqueued with a shape its processor does not expect.
 *
 * Payloads carry IDs, not content: the processor re-reads current state from
 * the database, so a job that runs late (or twice) still does the right thing.
 */

export type EmailTemplate =
  | 'college-signup-code'
  | 'college-signup-existing'
  | 'verify-email'
  | 'reset-password'
  | 'recovery-code'
  | 'new-login'
  | 'password-changed'
  | 'account-deletion-scheduled'
  | 'data-export-ready'
  | 'verification-result'
  | 'moderation-notice';

export type SmsTemplate = 'phone-otp' | 'recovery-code';

export interface JobMap {
  /** Image and video processing: validate, scan, transcode, thumbnail. */
  media: {
    process: { mediaId: string };
    cleanup: { mediaId: string };
  };
  /** Out-of-band delivery of an already-stored notification (web push). */
  notifications: {
    push: { notificationId: string };
  };
  email: {
    send: { to: string; template: EmailTemplate; params: Record<string, string> };
  };
  sms: {
    send: { to: string; template: SmsTemplate; params: Record<string, string> };
  };
  /** Keeps an external search index in sync (no-op for PostgreSQL FTS). */
  search: {
    index: { kind: 'user' | 'post' | 'hashtag' | 'comment'; id: string; op: 'upsert' | 'remove' };
  };
  moderation: {
    /** Run the automated rule engine over a piece of content. */
    check: { kind: 'POST' | 'COMMENT' | 'MESSAGE' | 'PROFILE'; id: string };
    'expire-enforcement': Record<string, never>;
  };
  /** Feed generation and the signals that feed it. */
  feed: {
    'refresh-trending': Record<string, never>;
    'flush-views': Record<string, never>;
    /** Record that `viewerId` interacted with `authorId` / a post's topics. */
    affinity: { viewerId: string; authorId: string; postId?: string; weight: number };
  };
  analytics: {
    'aggregate-daily': { date?: string };
  };
  maintenance: {
    'expire-stories': Record<string, never>;
    'expire-verifications': Record<string, never>;
    'purge-deleted': Record<string, never>;
    'process-account-deletions': Record<string, never>;
    'data-export': { exportId: string };
    'stale-uploads': Record<string, never>;
  };
}

export type QueueName = keyof JobMap;
export type JobName<Q extends QueueName> = keyof JobMap[Q] & string;
export type JobData<Q extends QueueName, N extends JobName<Q>> = JobMap[Q][N];

export const QUEUE_NAMES = [
  'media',
  'notifications',
  'email',
  'sms',
  'search',
  'moderation',
  'feed',
  'analytics',
  'maintenance',
] as const satisfies readonly QueueName[];

/** Per-queue defaults: retries with exponential backoff, bounded history. */
const DEFAULTS: Record<QueueName, JobsOptions> = {
  media: { attempts: 3, backoff: { type: 'exponential', delay: 10_000 } },
  notifications: { attempts: 3, backoff: { type: 'exponential', delay: 5_000 } },
  email: { attempts: 5, backoff: { type: 'exponential', delay: 15_000 } },
  sms: { attempts: 3, backoff: { type: 'exponential', delay: 10_000 } },
  search: { attempts: 5, backoff: { type: 'exponential', delay: 5_000 } },
  moderation: { attempts: 3, backoff: { type: 'exponential', delay: 5_000 } },
  feed: { attempts: 2, backoff: { type: 'fixed', delay: 5_000 } },
  analytics: { attempts: 3, backoff: { type: 'exponential', delay: 30_000 } },
  maintenance: { attempts: 3, backoff: { type: 'exponential', delay: 30_000 } },
};

const HISTORY: JobsOptions = {
  removeOnComplete: { age: 3600, count: 1000 },
  removeOnFail: { age: 7 * 24 * 3600, count: 5000 },
};

export function queuePrefix(): string {
  return process.env.QUEUE_PREFIX ?? `${brand.slug}:jobs`;
}

/**
 * Redis connection suitable for BullMQ. Blocking commands must not time out,
 * hence `maxRetriesPerRequest: null`.
 */
export function createQueueConnection(redisUrl: string, options: RedisOptions = {}): Redis {
  return new Redis(redisUrl, { maxRetriesPerRequest: null, enableReadyCheck: true, ...options });
}

/** Typed producer over all queues. Create one per process and reuse it. */
export class JobProducer {
  private readonly queues = new Map<QueueName, Queue>();

  constructor(private readonly connection: ConnectionOptions) {}

  queue(name: QueueName): Queue {
    let q = this.queues.get(name);
    if (!q) {
      q = new Queue(name, {
        connection: this.connection,
        prefix: queuePrefix(),
        defaultJobOptions: { ...HISTORY, ...DEFAULTS[name] },
      });
      this.queues.set(name, q);
    }
    return q;
  }

  /**
   * Enqueue a job. Pass `jobId` to make the enqueue idempotent: BullMQ ignores
   * an add whose id already exists, so retried requests do not duplicate work.
   */
  async enqueue<Q extends QueueName, N extends JobName<Q>>(
    queue: Q,
    name: N,
    data: JobData<Q, N>,
    options: JobsOptions = {},
  ): Promise<void> {
    // BullMQ uses ':' as its own key separator and rejects it in custom ids.
    const safe = options.jobId ? { ...options, jobId: options.jobId.replaceAll(':', '-') } : options;
    await this.queue(queue).add(name, data as object, safe);
  }

  /** Register (or update) a repeating job; safe to call on every boot. */
  async schedule<Q extends QueueName, N extends JobName<Q>>(
    queue: Q,
    name: N,
    everyMs: number,
    data: JobData<Q, N>,
  ): Promise<void> {
    await this.queue(queue).upsertJobScheduler(`${queue}:${name}`, { every: everyMs }, { name, data: data as object });
  }

  async counts(): Promise<{ name: QueueName; waiting: number; active: number; delayed: number; failed: number }[]> {
    return Promise.all(
      QUEUE_NAMES.map(async (name) => {
        const c = await this.queue(name).getJobCounts('waiting', 'active', 'delayed', 'failed');
        return { name, waiting: c.waiting ?? 0, active: c.active ?? 0, delayed: c.delayed ?? 0, failed: c.failed ?? 0 };
      }),
    );
  }

  async close(): Promise<void> {
    await Promise.all([...this.queues.values()].map((q) => q.close()));
    this.queues.clear();
  }
}

// ---------------------------------------------------------------------------
// DEVELOPMENT ONLY: outbox for the console email / SMS providers.
// When no real provider is configured the worker records each message here so
// that developers and end-to-end tests can read verification links and OTPs.
// It is never written when a real provider is active, and the API endpoint
// that reads it does not exist in production.
// ---------------------------------------------------------------------------

export const DEV_OUTBOX_KEY = `${brand.slug}:dev:outbox`;
export const DEV_OUTBOX_MAX = 200;

export interface DevOutboxEntry {
  channel: 'email' | 'sms';
  to: string;
  template: string;
  subject?: string;
  body: string;
  params: Record<string, string>;
  sentAt: string;
}
