import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

/** Prometheus metrics. Scraped from GET /metrics (token-protected). */
export const metricsRegistry = new Registry();

collectDefaultMetrics({ register: metricsRegistry, prefix: 'real_api_' });

export const httpDuration = new Histogram({
  name: 'real_http_request_duration_seconds',
  help: 'HTTP request duration by route template, method and status',
  labelNames: ['method', 'route', 'status'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [metricsRegistry],
});

export const domainEvents = new Counter({
  name: 'real_domain_events_total',
  help: 'Count of product events (posts created, messages sent, reports filed, …)',
  labelNames: ['event'] as const,
  registers: [metricsRegistry],
});

export const feedGenerations = new Histogram({
  name: 'real_feed_generation_seconds',
  help: 'Time to build a ranked feed snapshot',
  labelNames: ['feed'] as const,
  buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
  registers: [metricsRegistry],
});

export const websocketConnections = new Counter({
  name: 'real_websocket_connections_total',
  help: 'WebSocket connections accepted',
  registers: [metricsRegistry],
});

/**
 * Background queue depth, refreshed on each scrape (see /metrics). `failed`
 * is the dead-letter view: jobs that ran out of retries and are kept for
 * inspection. A growing `waiting` means the workers are not keeping up.
 */
export const queueJobs = new Gauge({
  name: 'real_queue_jobs',
  help: 'Jobs per queue and state (waiting, active, delayed, failed)',
  labelNames: ['queue', 'state'] as const,
  registers: [metricsRegistry],
});
