import type { AuditActorType, Db, Prisma } from '@app/database';
import type { AnalyticsEventName } from '@app/types';
import { redactSensitive } from '@app/verification';
import { deps } from './deps';
import type { RequestMeta } from './http';
import { domainEvents } from './metrics';

export interface AuditEntry {
  actorType: AuditActorType;
  actorId?: string | null;
  /** Dotted verb, e.g. `auth.login`, `moderation.case.decide`. */
  action: string;
  entityType?: string;
  entityId?: string;
  metadata?: Record<string, unknown>;
  meta?: RequestMeta;
}

/**
 * Append to the audit log. Pass the transaction handle as `db` when the
 * audited change is itself transactional, so the two commit or roll back
 * together. Metadata is passed through the redactor as a last line of defence
 * against identity data reaching the log.
 */
export async function audit(entry: AuditEntry, db: Db = deps.prisma): Promise<void> {
  await db.auditLog.create({
    data: {
      actorType: entry.actorType,
      actorId: entry.actorId ?? null,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      metadata: redactSensitive(entry.metadata ?? {}) as Prisma.InputJsonValue,
      ip: entry.meta?.ip ?? null,
      userAgent: entry.meta?.userAgent ?? null,
      requestId: entry.meta?.requestId ?? null,
    },
  });
}

/**
 * Record a product analytics event. Fire-and-forget: analytics must never
 * slow down or fail a user action. Only an allow-listed event name, the user
 * id and small non-identifying properties are stored — no IP, no user agent,
 * no content.
 */
export function track(
  name: AnalyticsEventName,
  userId: string | null,
  properties: Record<string, string | number | boolean> = {},
): void {
  domainEvents.inc({ event: name });
  deps.prisma.analyticsEvent
    .create({ data: { name, userId, properties } })
    .catch((err: unknown) => deps.logger.warn({ err, name }, 'failed to record analytics event'));
}

/** Enqueue a background job without letting queue trouble fail the request. */
export function enqueueSafely(promise: Promise<void>, what: string): void {
  promise.catch((err: unknown) => deps.logger.error({ err, what }, 'failed to enqueue job'));
}
