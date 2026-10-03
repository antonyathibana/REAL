import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';

/**
 * Error tracking.
 *
 * Every unhandled error in the API and the worker goes through an
 * `ErrorReporter`. With no DSN configured that is a no-op (the error is still
 * in the structured log). With SENTRY_DSN set, errors are sent to Sentry — or
 * any service that accepts the Sentry envelope protocol, such as a
 * self-hosted GlitchTip — using a plain HTTPS request, so no vendor SDK is
 * bundled or initialised.
 *
 * Privacy: an error report contains the exception, the service name, the
 * route template and ids used for correlation (request id, trace id, user
 * id). It never contains request bodies, headers, cookies, query strings or
 * message / post content.
 */

export interface ErrorContext {
  requestId?: string;
  traceId?: string;
  userId?: string | null;
  /** Route template or job name — never a raw URL. */
  route?: string;
  method?: string;
  kind?: string;
  [key: string]: unknown;
}

export interface ErrorReporter {
  readonly enabled: boolean;
  capture(error: unknown, context?: ErrorContext): void;
  /** Wait for in-flight reports (call before the process exits). */
  flush(timeoutMs?: number): Promise<void>;
}

export interface ErrorReporterOptions {
  dsn?: string;
  /** e.g. "api" or "worker". */
  service: string;
  environment: string;
  release?: string;
  /** Called when a report could not be delivered. */
  onFailure?: (reason: string) => void;
  /** Injected for tests. */
  fetch?: typeof fetch;
}

class NoopReporter implements ErrorReporter {
  readonly enabled = false;
  capture(): void {}
  async flush(): Promise<void> {}
}

interface ParsedDsn {
  publicKey: string;
  endpoint: string;
}

/** `https://<key>@<host>/<project>` -> ingestion endpoint + public key. */
export function parseDsn(dsn: string): ParsedDsn | null {
  try {
    const url = new URL(dsn);
    const projectId = url.pathname.replace(/^\/+|\/+$/g, '').split('/').pop();
    if (!url.username || !projectId || !/^https?:$/.test(url.protocol)) return null;
    const prefix = url.pathname.replace(/^\/+|\/+$/g, '').split('/').slice(0, -1).join('/');
    return { publicKey: url.username, endpoint: `${url.protocol}//${url.host}${prefix ? `/${prefix}` : ''}/api/${projectId}/envelope/` };
  } catch {
    return null;
  }
}

const ALLOWED_CONTEXT = new Set(['requestId', 'traceId', 'userId', 'route', 'method', 'kind', 'queue', 'job', 'jobId', 'attempt']);

function frames(stack: string | undefined): { function?: string; filename?: string; lineno?: number; colno?: number; in_app: boolean }[] {
  if (!stack) return [];
  const out = [];
  for (const line of stack.split('\n').slice(1, 40)) {
    const match = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line);
    if (!match) continue;
    const filename = match[2]!;
    out.push({ function: match[1], filename, lineno: Number(match[3]), colno: Number(match[4]), in_app: !filename.includes('node_modules') && !filename.startsWith('node:') });
  }
  // Sentry expects the most recent call last.
  return out.reverse();
}

class SentryHttpReporter implements ErrorReporter {
  readonly enabled = true;
  private readonly pending = new Set<Promise<void>>();
  /** A burst of identical failures must not become a flood of reports. */
  private readonly recent = new Map<string, number>();

  constructor(
    private readonly target: ParsedDsn,
    private readonly options: ErrorReporterOptions,
  ) {}

  capture(error: unknown, context: ErrorContext = {}): void {
    const err = error instanceof Error ? error : new Error(typeof error === 'string' ? error : 'Non-error value thrown');
    const signature = `${err.name}:${err.message}:${context.route ?? context.kind ?? ''}`;
    const now = Date.now();
    const last = this.recent.get(signature);
    if (last && now - last < 10_000) return;
    this.recent.set(signature, now);
    if (this.recent.size > 500) this.recent.clear();

    const eventId = randomUUID().replace(/-/g, '');
    const tags: Record<string, string> = { service: this.options.service };
    for (const [key, value] of Object.entries(context)) {
      if (ALLOWED_CONTEXT.has(key) && key !== 'userId' && value !== undefined && value !== null) tags[key] = String(value).slice(0, 200);
    }
    const event = {
      event_id: eventId,
      timestamp: now / 1000,
      platform: 'node',
      level: 'error',
      logger: this.options.service,
      server_name: hostname(),
      environment: this.options.environment,
      release: this.options.release,
      tags,
      user: context.userId ? { id: String(context.userId) } : undefined,
      exception: { values: [{ type: err.name, value: err.message.slice(0, 2000), stacktrace: { frames: frames(err.stack) } }] },
    };
    const envelope = `${JSON.stringify({ event_id: eventId, sent_at: new Date(now).toISOString() })}\n${JSON.stringify({ type: 'event' })}\n${JSON.stringify(event)}\n`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const request = (this.options.fetch ?? fetch)(this.target.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-sentry-envelope',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_client=real-http/1.0, sentry_key=${this.target.publicKey}`,
      },
      body: envelope,
      signal: controller.signal,
    })
      .then((response) => {
        if (!response.ok) this.options.onFailure?.(`error tracker responded HTTP ${response.status}`);
      })
      .catch((cause: unknown) => this.options.onFailure?.(`error tracker unreachable: ${cause instanceof Error ? cause.message : 'unknown'}`))
      .finally(() => {
        clearTimeout(timer);
        this.pending.delete(request);
      });
    this.pending.add(request);
  }

  async flush(timeoutMs = 3000): Promise<void> {
    if (this.pending.size === 0) return;
    await Promise.race([Promise.allSettled([...this.pending]), new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
  }
}

/** The reporter for this process: real when a valid DSN is configured, otherwise a no-op. */
export function createErrorReporter(options: ErrorReporterOptions): ErrorReporter {
  if (!options.dsn) return new NoopReporter();
  const target = parseDsn(options.dsn);
  if (!target) {
    options.onFailure?.('SENTRY_DSN is not a valid DSN; error tracking is disabled');
    return new NoopReporter();
  }
  return new SentryHttpReporter(target, options);
}
