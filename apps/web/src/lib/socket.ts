'use client';

import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import { io, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, ConversationView, MessageView, Page, ServerToClientEvents } from '@app/types';
import { useRealtime } from '@/stores/realtime';
import { toast } from '@/stores/ui';
import { api } from './api';
import { qk } from './queries';

type AppSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

let socket: AppSocket | null = null;

export function getSocket(): AppSocket | null {
  return socket;
}

type Messages = InfiniteData<Page<MessageView>>;

function patchMessage(qc: QueryClient, conversationId: string, messageId: string, fn: (m: MessageView) => MessageView): void {
  qc.setQueryData<Messages>(qk.messages(conversationId), (data) =>
    data
      ? { ...data, pages: data.pages.map((p) => ({ ...p, items: p.items.map((m) => (m.id === messageId ? fn(m) : m)) })) }
      : data,
  );
}

/** Insert a message into the cached thread unless it is already there. */
export function upsertMessage(qc: QueryClient, message: MessageView): void {
  qc.setQueryData<Messages>(qk.messages(message.conversationId), (data) => {
    if (!data || data.pages.length === 0) return data;
    const exists = data.pages.some((p) => p.items.some((m) => m.id === message.id));
    if (exists) {
      return { ...data, pages: data.pages.map((p) => ({ ...p, items: p.items.map((m) => (m.id === message.id ? message : m)) })) };
    }
    // An optimistic bubble carries the same clientId: replace it in place.
    if (message.clientId) {
      const pending = data.pages.some((p) => p.items.some((m) => m.clientId === message.clientId));
      if (pending) {
        return { ...data, pages: data.pages.map((p) => ({ ...p, items: p.items.map((m) => (m.clientId === message.clientId ? message : m)) })) };
      }
    }
    const [first, ...rest] = data.pages;
    return { ...data, pages: [{ ...first!, items: [message, ...first!.items] }, ...rest] };
  });
}

/**
 * Open the realtime connection and wire server events into the React Query
 * cache and the realtime store. Returns a disconnect function.
 */
export function connectSocket(qc: QueryClient, myUserId: string): () => void {
  if (socket) return () => undefined;
  const url = process.env.NEXT_PUBLIC_WS_URL || undefined; // undefined = same origin
  const s: AppSocket = io(url, {
    path: '/socket.io',
    withCredentials: true,
    transports: ['websocket', 'polling'],
    reconnectionDelay: 1000,
    reconnectionDelayMax: 15_000,
  });
  socket = s;
  const realtime = useRealtime.getState();

  s.on('connect', () => {
    realtime.setConnected(true);
    // Anything missed while offline is picked up by refetching.
    void qc.invalidateQueries({ queryKey: qk.notificationCount });
    void qc.invalidateQueries({ queryKey: qk.messageCounts });
  });
  s.on('disconnect', () => realtime.setConnected(false));
  s.on('connect_error', (err) => {
    // An expired access token: refresh through the API, then reconnect.
    if (/token|unauthenticated|revoked/i.test(err.message)) {
      api.get('/auth/me').then(
        () => s.connect(),
        () => undefined,
      );
    }
  });

  s.on('notification:new', ({ unreadCount }) => {
    qc.setQueryData(qk.notificationCount, { unreadCount });
    void qc.invalidateQueries({ queryKey: ['notifications'] });
  });
  s.on('notification:count', ({ unreadCount }) => qc.setQueryData(qk.notificationCount, { unreadCount }));

  s.on('message:new', ({ message, conversationId }) => {
    upsertMessage(qc, message);
    void qc.invalidateQueries({ queryKey: ['conversations'] });
    void qc.invalidateQueries({ queryKey: qk.messageCounts });
    if (message.sender?.id !== myUserId) {
      api.post(`/conversations/${conversationId}/delivered`).catch(() => undefined);
    }
  });
  s.on('message:updated', ({ message }) => upsertMessage(qc, message));
  s.on('message:deleted', ({ messageId, conversationId }) => {
    patchMessage(qc, conversationId, messageId, (m) => ({ ...m, deleted: true, content: '', media: [], reactions: [] }));
    void qc.invalidateQueries({ queryKey: ['conversations'] });
  });

  const applyReceipt = (conversationId: string, at: string, receipt: 'DELIVERED' | 'READ') => {
    const conversation = qc.getQueryData<ConversationView>(qk.conversation(conversationId));
    if (conversation?.type !== 'DIRECT') {
      // In a group the receipt depends on every member; ask the server.
      void qc.invalidateQueries({ queryKey: qk.messages(conversationId) });
      return;
    }
    const time = new Date(at).getTime();
    qc.setQueryData<Messages>(qk.messages(conversationId), (data) =>
      data
        ? {
            ...data,
            pages: data.pages.map((p) => ({
              ...p,
              items: p.items.map((m) =>
                m.sender?.id === myUserId && new Date(m.createdAt).getTime() <= time && m.receipt !== 'READ' ? { ...m, receipt } : m,
              ),
            })),
          }
        : data,
    );
  };
  s.on('conversation:read', ({ conversationId, readAt }) => applyReceipt(conversationId, readAt, 'READ'));
  s.on('conversation:delivered', ({ conversationId, deliveredAt }) => applyReceipt(conversationId, deliveredAt, 'DELIVERED'));
  s.on('conversation:updated', ({ conversationId }) => {
    void qc.invalidateQueries({ queryKey: ['conversations'] });
    void qc.invalidateQueries({ queryKey: qk.conversation(conversationId) });
  });

  s.on('typing', ({ conversationId, userId, typing }) => useRealtime.getState().setTyping(conversationId, userId, typing));
  s.on('presence', ({ userId, online }) => useRealtime.getState().setOnline([userId], online));

  s.on('post:published', ({ postId }) => {
    toast.success('Your post is live.');
    void qc.invalidateQueries({ queryKey: qk.post(postId) });
    void qc.invalidateQueries({ queryKey: ['feed'] });
    void qc.invalidateQueries({ queryKey: ['profile-posts'] });
  });
  s.on('session:revoked', () => {
    qc.setQueryData(qk.me, null);
    window.location.assign('/login?reason=signed-out');
  });

  const pruner = setInterval(() => useRealtime.getState().pruneTyping(), 2000);

  return () => {
    clearInterval(pruner);
    s.removeAllListeners();
    s.disconnect();
    socket = null;
    useRealtime.getState().setConnected(false);
  };
}

/** Ask which of these users are online, and subscribe to their changes. */
export function queryPresence(userIds: string[]): void {
  if (!socket || userIds.length === 0) return;
  socket.emit('presence:query', { userIds }, ({ online }) => useRealtime.getState().replaceOnline(userIds, online));
}

let typingSentAt = 0;
export function sendTyping(conversationId: string, typing: boolean): void {
  if (!socket) return;
  const now = Date.now();
  // Throttle "is typing" pings; always send the "stopped" signal.
  if (typing && now - typingSentAt < 2500) return;
  typingSentAt = typing ? now : 0;
  socket.emit('typing', { conversationId, typing });
}
