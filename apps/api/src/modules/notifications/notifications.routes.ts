import { notificationsQuery, type NotificationView, type Page } from '@app/types';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';
import { createModuleRouter, idParams } from '../../core/http';
import { decodeKeyset, encodeKeyset, toPage } from '../../core/pagination';
import { notificationSelect, toNotificationView, unreadCountKey, unreadNotificationCount } from './notify';

const { router, route } = createModuleRouter('notifications', '/notifications');

route({
  method: 'get',
  path: '',
  summary: 'Notification centre, newest first',
  query: notificationsQuery,
  handler: async ({ userId, query }): Promise<Page<NotificationView>> => {
    const cursor = decodeKeyset(query.cursor);
    const rows = await deps.prisma.notification.findMany({
      where: {
        // Always scoped to the caller: there is no way to read another user's notifications.
        recipientId: userId,
        ...(query.filter === 'mentions' ? { type: 'MENTION' } : {}),
        ...(query.filter === 'unread' ? { readAt: null } : {}),
        // An actor who has since been suspended or deleted should not resurface here.
        OR: [{ actorId: null }, { actor: { status: 'ACTIVE' } }],
        ...(cursor ? { AND: [{ OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] }] } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      select: notificationSelect,
    });
    return toPage(rows, query.limit, encodeKeyset, toNotificationView);
  },
});

route({
  method: 'get',
  path: '/unread-count',
  summary: 'Number of unread notifications',
  handler: async ({ userId }) => ({ unreadCount: await unreadNotificationCount(userId) }),
});

route({
  method: 'post',
  path: '/read-all',
  summary: 'Mark every notification as read',
  handler: async ({ userId }) => {
    const updated = await deps.prisma.notification.updateMany({ where: { recipientId: userId, readAt: null }, data: { readAt: new Date() } });
    await deps.redis.del(unreadCountKey(userId));
    deps.realtime.toUser(userId, 'notification:count', { unreadCount: 0 });
    return { marked: updated.count, unreadCount: 0 };
  },
});

route({
  method: 'post',
  path: '/:id/read',
  summary: 'Mark one notification as read',
  params: idParams,
  handler: async ({ userId, params }) => {
    const updated = await deps.prisma.notification.updateMany({
      where: { id: params.id, recipientId: userId },
      data: { readAt: new Date() },
    });
    if (updated.count !== 1) throw Errors.notFound('Notification');
    await deps.redis.del(unreadCountKey(userId));
    const unreadCount = await unreadNotificationCount(userId);
    deps.realtime.toUser(userId, 'notification:count', { unreadCount });
    return { read: true, unreadCount };
  },
});

export const notificationsRouter = router;
