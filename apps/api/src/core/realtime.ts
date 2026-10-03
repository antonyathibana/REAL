import type { Server as HttpServer } from 'node:http';
import { createAdapter } from '@socket.io/redis-adapter';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { Server, type Socket } from 'socket.io';
import { TokenError, verifyAccessToken } from '@app/auth';
import type { Env } from '@app/config';
import type { PrismaClient } from '@app/database';
import { userRoom, type ClientToServerEvents, type ServerToClientEvents } from '@app/types';
import { COOKIE } from './cookies';
import { websocketConnections } from './metrics';
import { sessionRevokedKey } from './middleware';

type EventName = keyof ServerToClientEvents;
type EventPayload<E extends EventName> = Parameters<ServerToClientEvents[E]>[0];

/**
 * What the rest of the API may do in real time. Services depend on this
 * interface only; `NullRealtime` satisfies it where no socket server exists
 * (unit tests, one-off scripts).
 */
export interface Realtime {
  toUser<E extends EventName>(userId: string, event: E, payload: EventPayload<E>): void;
  toUsers<E extends EventName>(userIds: string[], event: E, payload: EventPayload<E>): void;
  /** Users (among `userIds`) with at least one live connection. */
  onlineAmong(userIds: string[]): Promise<Set<string>>;
  /** Drop every socket belonging to one session (logout, revocation). */
  disconnectSession(sessionId: string, reason: string): void;
  disconnectUser(userId: string, reason: string): void;
  close(): Promise<void>;
}

export class NullRealtime implements Realtime {
  toUser(): void {}
  toUsers(): void {}
  async onlineAmong(): Promise<Set<string>> {
    return new Set();
  }
  disconnectSession(): void {}
  disconnectUser(): void {}
  async close(): Promise<void> {}
}

interface SocketData {
  userId: string;
  sessionId: string;
  /** Conversations this socket has proven membership of. */
  conversations: Set<string>;
}

type AppSocket = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;

const PRESENCE_TTL_SEC = 90;
const HEARTBEAT_MS = 30_000;
const presenceKey = (userId: string) => `presence:${userId}`;
const presenceRoom = (userId: string) => `presence-watch:${userId}`;
const sessionRoom = (sessionId: string) => `session:${sessionId}`;

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

export interface SocketRealtimeOptions {
  env: Env;
  redis: Redis;
  prisma: PrismaClient;
  logger: Logger;
}

/**
 * Socket.IO gateway.
 *
 *  - Authenticates the handshake with the same access token as the REST API.
 *  - Uses the Redis adapter, so any API replica can deliver to any socket.
 *  - Delivery is to per-user rooms; conversation fan-out is decided by the
 *    messaging service from the database, never from client-supplied room
 *    names, so a client cannot subscribe itself to someone else's chat.
 *  - Presence is a Redis hash per user with a TTL refreshed by heartbeats, so
 *    a crashed replica cannot leave users "online" forever.
 */
export class SocketRealtime implements Realtime {
  readonly io: Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;
  private readonly pub: Redis;
  private readonly sub: Redis;

  constructor(
    httpServer: HttpServer,
    private readonly options: SocketRealtimeOptions,
  ) {
    const { env, redis } = options;
    this.pub = redis.duplicate();
    this.sub = redis.duplicate();
    this.io = new Server(httpServer, {
      path: '/socket.io',
      cors: { origin: env.corsOrigins, credentials: true },
      adapter: createAdapter(this.pub, this.sub),
      serveClient: false,
      maxHttpBufferSize: 64 * 1024,
      pingInterval: 25_000,
      pingTimeout: 20_000,
    });

    this.io.use((socket, next) => {
      this.authenticate(socket as AppSocket).then(
        () => next(),
        (err: unknown) => next(err instanceof Error ? err : new Error('unauthorized')),
      );
    });
    this.io.on('connection', (socket) => this.onConnection(socket as AppSocket));
  }

  private async authenticate(socket: AppSocket): Promise<void> {
    const { env, redis } = this.options;
    const origin = socket.handshake.headers.origin;
    if (origin && !env.corsOrigins.includes(origin)) throw new Error('origin not allowed');

    const fromAuth = typeof socket.handshake.auth?.token === 'string' ? (socket.handshake.auth.token as string) : null;
    const token = fromAuth ?? parseCookies(socket.handshake.headers.cookie)[COOKIE.access];
    if (!token) throw new Error('unauthenticated');
    try {
      const claims = await verifyAccessToken(token, env.JWT_SECRET);
      if (await redis.exists(sessionRevokedKey(claims.sid))) throw new Error('session revoked');
      socket.data.userId = claims.sub;
      socket.data.sessionId = claims.sid;
      socket.data.conversations = new Set();
    } catch (err) {
      throw new Error(err instanceof TokenError ? `token ${err.reason}` : 'unauthenticated');
    }
  }

  private onConnection(socket: AppSocket): void {
    const { redis, logger, prisma } = this.options;
    const { userId, sessionId } = socket.data;
    websocketConnections.inc();

    // Event handlers are attached synchronously, before any awaited work.
    // Socket.IO delivers a client's first packets as soon as the handshake
    // completes; a handler registered after an `await` would miss anything
    // the client emits immediately on connect (e.g. `conversation:open`).
    const touch = async () => {
      await redis.multi().hset(presenceKey(userId), socket.id, Date.now()).expire(presenceKey(userId), PRESENCE_TTL_SEC).exec();
    };
    const heartbeat = setInterval(() => void touch().catch(() => undefined), HEARTBEAT_MS);
    const ready = (async () => {
      await socket.join([userRoom(userId), sessionRoom(sessionId)]);
      const wasOnline = (await redis.exists(presenceKey(userId))) === 1;
      await touch();
      if (!wasOnline) await this.announcePresence(userId, true);
    })().catch((err: unknown) => {
      logger.warn({ err, userId }, 'socket setup failed');
      socket.disconnect(true);
    });

    const isMember = async (conversationId: string): Promise<boolean> => {
      if (socket.data.conversations.has(conversationId)) return true;
      const member = await prisma.conversationMember.findUnique({
        where: { conversationId_userId: { conversationId, userId } },
        select: { status: true },
      });
      if (member?.status !== 'ACTIVE') return false;
      socket.data.conversations.add(conversationId);
      return true;
    };

    socket.on('conversation:open', (payload, ack) => {
      void (async () => {
        const ok = typeof payload?.conversationId === 'string' && (await isMember(payload.conversationId));
        ack?.({ ok });
      })().catch(() => ack?.({ ok: false }));
    });

    socket.on('conversation:close', (payload) => {
      if (typeof payload?.conversationId === 'string') socket.data.conversations.delete(payload.conversationId);
    });

    socket.on('typing', (payload) => {
      void (async () => {
        if (typeof payload?.conversationId !== 'string' || !(await isMember(payload.conversationId))) return;
        const members = await prisma.conversationMember.findMany({
          where: { conversationId: payload.conversationId, status: 'ACTIVE', userId: { not: userId } },
          select: { userId: true },
          take: 300,
        });
        this.toUsers(
          members.map((m) => m.userId),
          'typing',
          { conversationId: payload.conversationId, userId, typing: Boolean(payload.typing) },
        );
      })().catch((err: unknown) => logger.warn({ err }, 'typing relay failed'));
    });

    socket.on('presence:query', (payload, ack) => {
      void (async () => {
        const ids = Array.isArray(payload?.userIds)
          ? payload.userIds.filter((id): id is string => typeof id === 'string').slice(0, 100)
          : [];
        // Watching someone's presence subscribes this socket to their changes.
        if (ids.length) await socket.join(ids.map(presenceRoom));
        const online = await this.visibleOnline(ids);
        ack?.({ online: [...online] });
      })().catch(() => ack?.({ online: [] }));
    });

    socket.on('disconnect', () => {
      clearInterval(heartbeat);
      void (async () => {
        // Let setup finish first so its presence write cannot land after this clean-up.
        await ready;
        await redis.hdel(presenceKey(userId), socket.id);
        if ((await redis.hlen(presenceKey(userId))) === 0) {
          await redis.del(presenceKey(userId));
          await this.announcePresence(userId, false);
        }
      })().catch(() => undefined);
    });
  }

  /** Online users among `ids`, honouring each user's activity-visibility setting. */
  private async visibleOnline(ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const online = await this.onlineAmong(ids);
    if (online.size === 0) return online;
    const hidden = await this.options.prisma.userPrivacy.findMany({
      where: { userId: { in: [...online] }, activityVisible: false },
      select: { userId: true },
    });
    for (const h of hidden) online.delete(h.userId);
    return online;
  }

  private async announcePresence(userId: string, online: boolean): Promise<void> {
    const privacy = await this.options.prisma.userPrivacy.findUnique({
      where: { userId },
      select: { activityVisible: true },
    });
    if (privacy && !privacy.activityVisible) return;
    this.io.to(presenceRoom(userId)).emit('presence', { userId, online });
  }

  toUser<E extends EventName>(userId: string, event: E, payload: EventPayload<E>): void {
    // The typed emit signature cannot be expressed generically; payload shape
    // is enforced by this method's own signature.
    (this.io.to(userRoom(userId)) as unknown as { emit: (e: string, p: unknown) => void }).emit(event, payload);
  }

  toUsers<E extends EventName>(userIds: string[], event: E, payload: EventPayload<E>): void {
    if (userIds.length === 0) return;
    (this.io.to(userIds.map(userRoom)) as unknown as { emit: (e: string, p: unknown) => void }).emit(event, payload);
  }

  async onlineAmong(userIds: string[]): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();
    const pipeline = this.options.redis.pipeline();
    for (const id of userIds) pipeline.exists(presenceKey(id));
    const results = await pipeline.exec();
    const online = new Set<string>();
    results?.forEach(([, value], index) => {
      if (value === 1) online.add(userIds[index]!);
    });
    return online;
  }

  disconnectSession(sessionId: string, reason: string): void {
    this.io.to(sessionRoom(sessionId)).emit('session:revoked', { reason });
    this.io.in(sessionRoom(sessionId)).disconnectSockets(true);
  }

  disconnectUser(userId: string, reason: string): void {
    this.io.to(userRoom(userId)).emit('session:revoked', { reason });
    this.io.in(userRoom(userId)).disconnectSockets(true);
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => {
      void this.io.close(() => resolve());
    });
    this.pub.disconnect();
    this.sub.disconnect();
  }
}
