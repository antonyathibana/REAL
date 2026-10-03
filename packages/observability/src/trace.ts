/**
 * Trace correlation.
 *
 * REAL does not bundle a tracing SDK. What it does guarantee is that every
 * log line and error report produced while handling a request carries:
 *
 *   requestId  our own id (X-Request-Id), echoed to the client;
 *   traceId    the W3C Trace Context trace id, when the request arrived with a
 *              `traceparent` header (set by a load balancer, a service mesh
 *              or an OpenTelemetry-instrumented caller).
 *
 * That is enough to join application logs to an existing distributed trace.
 * To produce spans as well, start an OpenTelemetry Node SDK in a `--import`
 * preload script; it instruments http / express / pg / ioredis without code
 * changes here, and the ids below will match its spans. See
 * docs/operations.md ("Tracing").
 */

const TRACEPARENT = /^[0-9a-f]{2}-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/;

export interface TraceContext {
  traceId: string;
  parentSpanId: string;
}

/** Parse a W3C `traceparent` header. Returns null for a missing or malformed value. */
export function parseTraceparent(header: string | undefined | null): TraceContext | null {
  if (!header) return null;
  const match = TRACEPARENT.exec(header.trim().toLowerCase());
  if (!match) return null;
  const [, traceId, parentSpanId] = match;
  // All-zero ids are invalid per the specification.
  if (/^0+$/.test(traceId!) || /^0+$/.test(parentSpanId!)) return null;
  return { traceId: traceId!, parentSpanId: parentSpanId! };
}
