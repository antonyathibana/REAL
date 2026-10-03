import type { Prisma } from '@app/database';
import type { NotificationType, NotificationView } from '@app/types';
import { enqueueSafely } from '../../core/audit';
import { deps } from '../../core/deps';
import { toUserSummary, userSummarySelect } from '../../core/users';

export interface NotifyInput {
  type: NotificationType;
  recipientId: string;
  actorId?: string | null;
  entityType?: 'POST' | 'COMMENT' | 'USER' | 'CONVERSATION' | 'STORY' | 'VERIFICATION' | 'CASE';
  entityId?: string | null;
  /** Small display payload (excerpt, status). Never anything sensitive. */
  data?: Record<string, unknown>;
  /**
   * Collapses repeats of the same event into one row: liking, unliking and
   * liking again produces a single notification, not three.
   */
  dedupeKey?: string;
}

export const notificationSelect = {
  id: true,
  type: true,
  entityType: true,
  entityId: true,
  data: true,
  readAt: true,
  createdAt: true,
  actor: { select: userSummarySelect },
} satisfies Prisma.NotificationSelect;

type NotificationRow = Prisma.NotificationGetPayload<{ select: typeof notificationSelect }>;

export function toNotificationView(row: NotificationRow): NotificationView {
  return {
    id: row.id,
    type: row.type,
    actor: row.actor ? toUserSummary(row.actor) : null,
    entityType: row.entityType,
    entityId: row.entityId,
    data: (row.data ?? {}) as Record<string, unknown>,
    read: row.readAt !== null,
    createdAt: row.createdAt.toISOString(),
  };
}

export const unreadCountKey = (userId: string) => `notif:unread:${userId}`;

export async function unreadNotificationCount(userId: string): Promise<number> {
  const cached = await deps.redis.get(unreadCountKey(userId));
  if (cached !== null) return Number(cached);
  const count = await deps.prisma.notification.count({ where: { recipientId: userId, readAt: null } });
  await deps.redis.set(unreadCountKey(userId), String(count), 'EX', 300);
  return count;
}

/** Types the user cannot switch off: account security and enforcement notices. */
const ALWAYS_DELIVERED: ReadonlySet<NotificationType> = new Set(['VERIFICATION', 'MODERATION', 'SYSTEM']);

/**
 * Create an in-app notification, push it over the socket, and queue
 * out-of-band delivery (web push) when the recipient wants it.
 *
 * Suppressed when the recipient is the actor, has blocked or muted the actor,
 * or has turned this notification type off. Never throws: a notification
 * failing must not fail the action that triggered it.
 */
export async function notify(input: NotifyInput): Promise<void> {
  try {
    const { prisma, redis, realtime, jobs } = deps;
    const actorId = input.actorId ?? null;
    if (actorId && actorId === input.recipientId) return;

    const [settings, silenced] = await Promise.all([
      prisma.userSetting.findUnique({ where: { userId: input.recipientId }, select: { notificationPrefs: true } }),
      actorId
        ? Promise.all([
            prisma.block.findFirst({
              where: {
                OR: [
                  { blockerId: input.recipientId, blockedId: actorId },
                  { blockerId: actorId, blockedId: input.recipientId },
                ],
              },
              select: { blockerId: true },
            }),
            prisma.mute.findUnique({
              where: { muterId_mutedId: { muterId: input.recipientId, mutedId: actorId } },
              select: { muterId: true },
            }),
          ]).then(([block, mute]) => Boolean(block || mute))
        : Promise.resolve(false),
    ]);
    if (silenced) return;

    const prefs = ((settings?.notificationPrefs ?? {}) as Record<string, { inApp?: boolean; push?: boolean }>)[input.type];
    const mandatory = ALWAYS_DELIVERED.has(input.type);
    if (!mandatory && prefs?.inApp === false) return;

    const data = (input.data ?? {}) as Prisma.InputJsonValue;
    const row = input.dedupeKey
      ? await prisma.notification.upsert({
          where: { dedupeKey: input.dedupeKey },
          create: {
            recipientId: input.recipientId,
            actorId,
            type: input.type,
            entityType: input.entityType,
            entityId: input.entityId ?? null,
            data,
            dedupeKey: input.dedupeKey,
          },
          // Re-surface the existing row as unread instead of adding another.
          update: { readAt: null, createdAt: new Date(), data },
          select: notificationSelect,
        })
      : await prisma.notification.create({
          data: {
            recipientId: input.recipientId,
            actorId,
            type: input.type,
            entityType: input.entityType,
            entityId: input.entityId ?? null,
            data,
          },
          select: notificationSelect,
        });

    await redis.del(unreadCountKey(input.recipientId));
    const unreadCount = await unreadNotificationCount(input.recipientId);
    realtime.toUser(input.recipientId, 'notification:new', { notification: toNotificationView(row), unreadCount });

    if (mandatory || prefs?.push !== false) {
      enqueueSafely(
        jobs.enqueue('notifications', 'push', { notificationId: row.id }, { jobId: `push:${row.id}:${Date.now()}` }),
        'notifications.push',
      );
    }
  } catch (err) {
    deps.logger.error({ err, type: input.type }, 'failed to create notification');
  }
}

/** Remove a deduplicated notification when its cause is undone (e.g. unlike). */
export async function retractNotification(dedupeKey: string): Promise<void> {
  try {
    const removed = await deps.prisma.notification.findUnique({ where: { dedupeKey }, select: { recipientId: true } });
    if (!removed) return;
    await deps.prisma.notification.delete({ where: { dedupeKey } });
    await deps.redis.del(unreadCountKey(removed.recipientId));
    deps.realtime.toUser(removed.recipientId, 'notification:count', {
      unreadCount: await unreadNotificationCount(removed.recipientId),
    });
  } catch (err) {
    deps.logger.warn({ err }, 'failed to retract notification');
  }
}

export const dedupe = {
  like: (postId: string, actorId: string) => `like:${postId}:${actorId}`,
  reaction: (postId: string, actorId: string) => `reaction:${postId}:${actorId}`,
  commentLike: (commentId: string, actorId: string) => `clike:${commentId}:${actorId}`,
  follow: (targetId: string, actorId: string) => `follow:${targetId}:${actorId}`,
  followRequest: (targetId: string, actorId: string) => `freq:${targetId}:${actorId}`,
  repost: (postId: string, actorId: string) => `repost:${postId}:${actorId}`,
  storyReaction: (storyId: string, actorId: string) => `sreact:${storyId}:${actorId}`,
  mention: (entityId: string, recipientId: string) => `mention:${entityId}:${recipientId}`,
};
