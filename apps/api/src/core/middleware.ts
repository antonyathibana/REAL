import { randomUUID } from 'node:crypto';
import type { ErrorRequestHandler, NextFunction, Request, RequestHandler, Response } from 'express';
import helmet from 'helmet';
import { z } from 'zod';
import { TokenError, verifyAccessToken, verifyCsrfToken } from '@app/auth';
import { Prisma } from '@app/database';
import { parseTraceparent } from '@app/observability';
import type { ApiErrorBody } from '@app/types';
import { COOKIE } from './cookies';
import { deps } from './deps';
import { AppError, Errors } from './errors';
import { formatZodError } from './http';
import { reportError } from './logger';
import { httpDuration } from './metrics';
import { enforceRateLimit } from './rate-limit';

const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * Assign a request id (honouring a sane inbound one from the proxy), echo it
 * on the response, and collect the caller metadata handlers need.
 */
export const requestContext: RequestHandler = (req, res, next) => {
  const inbound = req.header('x-request-id');
  const requestId = inbound && REQUEST_ID.test(inbound) ? inbound : randomUUID();
  res.setHeader('X-Request-Id', requestId);
  req.auth = null;
  req.meta = {
    requestId,
    traceId: parseTraceparent(req.header('traceparent'))?.traceId ?? null,
    ip: req.ip ?? null,
    userAgent: req.header('user-agent')?.slice(0, 400) ?? null,
    deviceToken: typeof req.cookies?.[COOKIE.device] === 'string' ? req.cookies[COOKIE.device] : null,
  };
  next();
};

/** Record request duration against the matched route template (not the raw URL). */
export const metricsMiddleware: RequestHandler = (req, res, next) => {
  const end = httpDuration.startTimer();
  res.on('finish', () => {
    end({ method: req.method, route: req.routeTemplate ?? 'unmatched', status: String(res.statusCode) });
  });
  next();
};

/** Security headers for a JSON API: nothing here should ever be framed or executed. */
export function securityHeaders(): RequestHandler {
  return helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'none'"],
      },
    },
    crossOriginResourcePolicy: { policy: 'same-site' },
    referrerPolicy: { policy: 'no-referrer' },
    strictTransportSecurity: deps.env.isProduction ? { maxAge: 63_072_000, includeSubDomains: true, preload: true } : false,
  });
}

/** Coarse per-IP ceiling in front of everything, before any work is done. */
export const globalRateLimit: RequestHandler = async (req, _res, next) => {
  try {
    await enforceRateLimit('global', `ip:${req.meta.ip ?? 'unknown'}`);
    next();
  } catch (err) {
    next(err);
  }
};

export const sessionRevokedKey = (sessionId: string) => `sess:revoked:${sessionId}`;

/**
 * Resolve the caller. Never rejects: a missing or bad token simply leaves
 * `req.auth` null, and the route layer decides whether that is acceptable.
 *
 * The access token is verified statelessly, then checked against a Redis
 * revocation marker so that logout, password change and suspension take
 * effect immediately rather than when the token expires.
 */
export const authenticate: RequestHandler = async (req, _res, next) => {
  try {
    const header = req.header('authorization');
    const bearer = header?.startsWith('Bearer ') ? header.slice(7).trim() : null;
    const cookieToken = typeof req.cookies?.[COOKIE.access] === 'string' ? (req.cookies[COOKIE.access] as string) : null;
    const token = bearer ?? cookieToken;
    if (!token) return next();

    try {
      const claims = await verifyAccessToken(token, deps.env.JWT_SECRET);
      if (await deps.redis.exists(sessionRevokedKey(claims.sid))) {
        req.authError = 'revoked';
      } else {
        req.auth = { userId: claims.sub, sessionId: claims.sid, via: bearer ? 'bearer' : 'cookie' };
      }
    } catch (err) {
      req.authError = err instanceof TokenError ? err.reason : 'invalid';
    }
    next();
  } catch (err) {
    next(err);
  }
};

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF defence for cookie-authenticated requests.
 *
 *  1. Origin check: a state-changing request that carries an Origin header
 *     must come from an allowed origin.
 *  2. Double-submit token: when the caller is authenticated by cookie, the
 *     `X-CSRF-Token` header must equal the CSRF cookie and carry a valid MAC.
 *
 * Bearer-token callers are exempt (a browser never attaches that header on
 * its own), as are provider webhooks, which authenticate by signature.
 */
export function csrfProtection(exemptPrefixes: string[]): RequestHandler {
  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();
    if (exemptPrefixes.some((p) => req.path.startsWith(p))) return next();

    const origin = req.header('origin');
    if (origin && !deps.env.corsOrigins.includes(origin)) return next(Errors.csrf());

    const usesCookies = req.auth?.via === 'cookie' || (!req.auth && Boolean(req.cookies?.[COOKIE.refresh]));
    if (!usesCookies) return next();

    const cookie = req.cookies?.[COOKIE.csrf];
    const header = req.header('x-csrf-token');
    if (
      typeof cookie !== 'string' ||
      !header ||
      cookie !== header ||
      !verifyCsrfToken(header, deps.env.SESSION_SECRET)
    ) {
      return next(Errors.csrf());
    }
    next();
  };
}

export const notFoundHandler: RequestHandler = (_req, _res, next) => next(Errors.notFound('Endpoint'));

function toAppError(err: unknown): AppError | null {
  if (err instanceof AppError) return err;
  if (err instanceof z.ZodError) return Errors.validation(formatZodError(err));
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') return Errors.conflict('That already exists.');
    if (err.code === 'P2025') return Errors.notFound();
    if (err.code === 'P2003') return Errors.badRequest('A referenced item does not exist.');
    if (err.code === 'P2023') return Errors.badRequest('Invalid identifier.');
  }
  // body-parser / express errors carry a status and a type.
  const e = err as { status?: number; statusCode?: number; type?: string };
  const status = e?.status ?? e?.statusCode;
  if (e?.type === 'entity.too.large') return new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  if (e?.type === 'entity.parse.failed') return Errors.badRequest('Request body is not valid JSON.');
  if (status === 400) return Errors.badRequest('Malformed request.');
  return null;
}

/**
 * The single place errors become responses. Every error has the same shape,
 * carries the request id, and unexpected errors never leak internals.
 */
export const errorHandler: ErrorRequestHandler = (err: unknown, req: Request, res: Response, _next: NextFunction) => {
  const requestId = req.meta?.requestId ?? 'unknown';
  const appError = toAppError(err);

  if (!appError) {
    // The route template, not the URL: paths and query strings can carry ids, search terms and tokens.
    reportError(deps.logger, err, {
      requestId,
      traceId: req.meta?.traceId ?? undefined,
      method: req.method,
      route: req.routeTemplate ?? 'unmatched',
      userId: req.auth?.userId,
    });
  } else if (appError.status >= 500) {
    deps.logger.error({ requestId, code: appError.code, path: req.path }, appError.message);
  } else {
    deps.logger.debug({ requestId, code: appError.code, path: req.path }, appError.message);
  }

  if (res.headersSent) return;
  const final = appError ?? new AppError(500, 'INTERNAL_ERROR', 'Something went wrong on our side. Please try again.');
  for (const [name, value] of Object.entries(final.headers ?? {})) res.setHeader(name, value);
  const body: ApiErrorBody = {
    ok: false,
    error: { code: final.code, message: final.message, details: final.details, requestId },
  };
  res.status(final.status).json(body);
};
