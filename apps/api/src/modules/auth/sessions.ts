import type { Response } from 'express';
import {
  createCsrfToken,
  describeUserAgent,
  hashToken,
  networkPrefix,
  randomToken,
  signAccessToken,
} from '@app/auth';
import type { SessionView } from '@app/types';
import { setDeviceCookie } from '../../core/cookies';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';
import type { RequestMeta } from '../../core/http';
import { sessionRevokedKey } from '../../core/middleware';

export interface IssuedSession {
  sessionId: string;
  accessToken: string;
  /** Absent when a concurrent refresh already rotated the token (see rotate). */
  refreshToken?: string;
  csrfToken: string;
}

/** Two tabs refreshing at once is normal; a replay after this window is theft. */
const ROTATION_GRACE_MS = 20_000;

function refreshExpiry(): Date {
  return new Date(Date.now() + deps.env.REFRESH_TOKEN_TTL_DAYS * 24 * 3600 * 1000);
}

async function mintAccess(userId: string, sessionId: string): Promise<string> {
  return signAccessToken({ sub: userId, sid: sessionId }, deps.env.JWT_SECRET, deps.env.ACCESS_TOKEN_TTL_SECONDS);
}

export interface DeviceResolution {
  deviceId: string;
  isNew: boolean;
  /** The account already had at least one other known device. */
  hadOtherDevices: boolean;
}

/**
 * Recognise (or register) the browser/app making the request, using a
 * long-lived random cookie. Only its hash is stored.
 */
export async function resolveDevice(userId: string, meta: RequestMeta, res: Response): Promise<DeviceResolution> {
  const { prisma } = deps;
  let token = meta.deviceToken;
  if (!token || token.length < 20) {
    token = randomToken(24);
    setDeviceCookie(res, token);
  }
  const fingerprintHash = hashToken(token);
  const info = describeUserAgent(meta.userAgent);

  const existing = await prisma.userDevice.findUnique({
    where: { userId_fingerprintHash: { userId, fingerprintHash } },
    select: { id: true },
  });
  if (existing) {
    await prisma.userDevice.update({
      where: { id: existing.id },
      data: { lastSeenAt: new Date(), lastIp: meta.ip, name: info.name, platform: info.platform },
    });
    return { deviceId: existing.id, isNew: false, hadOtherDevices: true };
  }

  const others = await prisma.userDevice.count({ where: { userId } });
  const created = await prisma.userDevice.create({
    data: { userId, fingerprintHash, name: info.name, platform: info.platform, lastIp: meta.ip },
    select: { id: true },
  });
  return { deviceId: created.id, isNew: true, hadOtherDevices: others > 0 };
}

/**
 * A sign-in is flagged as suspicious when it comes from a device we have not
 * seen for this account AND from a network the account has not successfully
 * signed in from in the last 90 days. First-ever sign-ins are never flagged.
 */
export async function isSuspiciousLogin(userId: string, device: DeviceResolution, meta: RequestMeta): Promise<boolean> {
  if (!device.isNew || !device.hadOtherDevices) return false;
  const prefix = networkPrefix(meta.ip);
  if (!prefix) return true;
  const since = new Date(Date.now() - 90 * 24 * 3600 * 1000);
  const recent = await deps.prisma.loginEvent.findMany({
    where: { userId, success: true, createdAt: { gte: since } },
    select: { ip: true },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  return !recent.some((e) => networkPrefix(e.ip) === prefix);
}

export async function createSession(userId: string, meta: RequestMeta, deviceId: string | null): Promise<IssuedSession> {
  const refreshToken = randomToken(32);
  const session = await deps.prisma.userSession.create({
    data: {
      userId,
      deviceId,
      refreshTokenHash: hashToken(refreshToken),
      ip: meta.ip,
      userAgent: meta.userAgent,
      expiresAt: refreshExpiry(),
    },
    select: { id: true },
  });
  return {
    sessionId: session.id,
    accessToken: await mintAccess(userId, session.id),
    refreshToken,
    csrfToken: createCsrfToken(deps.env.SESSION_SECRET),
  };
}

/**
 * Exchange a refresh token for a new access token, rotating the refresh
 * token. Presenting an already-rotated token outside the short grace window
 * means it was copied: the whole session is revoked.
 */
export async function rotateSession(refreshToken: string, meta: RequestMeta): Promise<IssuedSession & { userId: string }> {
  const { prisma } = deps;
  const tokenHash = hashToken(refreshToken);
  const now = new Date();

  const current = await prisma.userSession.findUnique({
    where: { refreshTokenHash: tokenHash },
    select: { id: true, userId: true, revokedAt: true, expiresAt: true, user: { select: { status: true } } },
  });

  if (current) {
    if (current.revokedAt || current.expiresAt <= now) throw Errors.unauthenticated('Your session has expired. Please sign in again.');
    if (current.user.status !== 'ACTIVE' && current.user.status !== 'PENDING_DELETION') {
      await revokeSession(current.id, 'ACCOUNT_NOT_ACTIVE');
      throw Errors.unauthenticated('This account is not active.');
    }
    const next = randomToken(32);
    // Conditional update: only one of several concurrent refreshes can win.
    const updated = await prisma.userSession.updateMany({
      where: { id: current.id, refreshTokenHash: tokenHash, revokedAt: null },
      data: {
        refreshTokenHash: hashToken(next),
        previousTokenHash: tokenHash,
        rotatedAt: now,
        lastUsedAt: now,
        expiresAt: refreshExpiry(),
        ip: meta.ip,
        userAgent: meta.userAgent,
      },
    });
    if (updated.count === 1) {
      return {
        userId: current.userId,
        sessionId: current.id,
        accessToken: await mintAccess(current.userId, current.id),
        refreshToken: next,
        csrfToken: createCsrfToken(deps.env.SESSION_SECRET),
      };
    }
    // Lost the race: fall through and treat our token as the previous one.
  }

  const previous = await prisma.userSession.findFirst({
    where: { previousTokenHash: tokenHash },
    select: { id: true, userId: true, revokedAt: true, rotatedAt: true, expiresAt: true },
  });
  if (!previous || previous.revokedAt || previous.expiresAt <= now) {
    throw Errors.unauthenticated('Your session has expired. Please sign in again.');
  }

  const withinGrace = previous.rotatedAt && now.getTime() - previous.rotatedAt.getTime() <= ROTATION_GRACE_MS;
  if (withinGrace) {
    // A sibling request already rotated; the new refresh cookie is on its way
    // to the same browser. Hand back an access token only.
    return {
      userId: previous.userId,
      sessionId: previous.id,
      accessToken: await mintAccess(previous.userId, previous.id),
      csrfToken: createCsrfToken(deps.env.SESSION_SECRET),
    };
  }

  await revokeSession(previous.id, 'REFRESH_TOKEN_REUSE');
  await prisma.loginEvent.create({
    data: {
      userId: previous.userId,
      success: false,
      method: 'REFRESH',
      reason: 'REFRESH_TOKEN_REUSE',
      suspicious: true,
      ip: meta.ip,
      userAgent: meta.userAgent,
    },
  });
  deps.logger.warn({ sessionId: previous.id, userId: previous.userId }, 'refresh token reuse detected; session revoked');
  throw Errors.unauthenticated('Your session was ended for security reasons. Please sign in again.');
}

async function markRevoked(sessionIds: string[]): Promise<void> {
  if (sessionIds.length === 0) return;
  // Outlives the longest access token that could still reference the session.
  const ttl = deps.env.ACCESS_TOKEN_TTL_SECONDS + 60;
  const pipeline = deps.redis.pipeline();
  for (const id of sessionIds) pipeline.set(sessionRevokedKey(id), '1', 'EX', ttl);
  await pipeline.exec();
}

export async function revokeSession(sessionId: string, reason: string): Promise<void> {
  await deps.prisma.userSession.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: new Date(), revokedReason: reason },
  });
  await markRevoked([sessionId]);
  deps.realtime.disconnectSession(sessionId, reason);
}

/** Revoke every session of a user, optionally keeping the current one. */
export async function revokeAllSessions(userId: string, reason: string, exceptSessionId?: string): Promise<number> {
  const sessions = await deps.prisma.userSession.findMany({
    where: { userId, revokedAt: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
    select: { id: true },
  });
  const ids = sessions.map((s) => s.id);
  if (ids.length === 0) return 0;
  await deps.prisma.userSession.updateMany({
    where: { id: { in: ids } },
    data: { revokedAt: new Date(), revokedReason: reason },
  });
  await markRevoked(ids);
  for (const id of ids) deps.realtime.disconnectSession(id, reason);
  return ids.length;
}

export async function listSessions(userId: string, currentSessionId: string): Promise<SessionView[]> {
  const rows = await deps.prisma.userSession.findMany({
    where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { lastUsedAt: 'desc' },
    select: {
      id: true,
      ip: true,
      userAgent: true,
      createdAt: true,
      lastUsedAt: true,
      device: { select: { name: true, platform: true } },
    },
    take: 50,
  });
  return rows.map((s) => {
    const fallback = describeUserAgent(s.userAgent);
    return {
      id: s.id,
      current: s.id === currentSessionId,
      deviceName: s.device?.name ?? fallback.name,
      platform: s.device?.platform ?? fallback.platform,
      ip: s.ip,
      createdAt: s.createdAt.toISOString(),
      lastUsedAt: s.lastUsedAt.toISOString(),
    };
  });
}
