import type { MediaStatus } from './enums';
import type { MessageView, NotificationView } from './views';

/**
 * Socket.IO contract. The same types parameterise the server (`Server<…>`),
 * the worker's emitter and the browser client.
 */

export interface ServerToClientEvents {
  'message:new': (payload: { message: MessageView; conversationId: string }) => void;
  'message:updated': (payload: { message: MessageView; conversationId: string }) => void;
  'message:deleted': (payload: { messageId: string; conversationId: string }) => void;
  'conversation:read': (payload: { conversationId: string; userId: string; readAt: string }) => void;
  'conversation:delivered': (payload: { conversationId: string; userId: string; deliveredAt: string }) => void;
  'conversation:updated': (payload: { conversationId: string }) => void;
  typing: (payload: { conversationId: string; userId: string; typing: boolean }) => void;
  presence: (payload: { userId: string; online: boolean }) => void;
  'notification:new': (payload: { notification: NotificationView; unreadCount: number }) => void;
  'notification:count': (payload: { unreadCount: number }) => void;
  'media:status': (payload: { mediaId: string; status: MediaStatus }) => void;
  'post:published': (payload: { postId: string }) => void;
  'session:revoked': (payload: { reason: string }) => void;
}

export interface ClientToServerEvents {
  typing: (payload: { conversationId: string; typing: boolean }) => void;
  'conversation:open': (payload: { conversationId: string }, ack?: (res: { ok: boolean }) => void) => void;
  'conversation:close': (payload: { conversationId: string }) => void;
  'presence:query': (payload: { userIds: string[] }, ack: (res: { online: string[] }) => void) => void;
}

export const userRoom = (userId: string) => `user:${userId}`;
export const conversationRoom = (conversationId: string) => `conv:${conversationId}`;
