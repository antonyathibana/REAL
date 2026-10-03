import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { hasPermission, type Permission } from '@app/auth';
import type { RateLimitName } from '@app/config';
import type { AdminRole } from '@app/types';
import { deps } from './deps';
import { Errors } from './errors';
import { enforceRateLimit } from './rate-limit';

/**
 * The route layer.
 *
 * Every endpoint is declared once with `route({...})`. From that single
 * declaration we get: input validation (Zod), authentication, the verified-
 * contact gate, RBAC, rate limiting, the response envelope and the OpenAPI
 * document. A handler therefore only ever sees validated, typed input and an
 * already-authorised caller.
 */

export interface AuthContext {
  userId: string;
  sessionId: string;
  /** How the caller authenticated: browser cookie or API bearer token. */
  via: 'cookie' | 'bearer';
}

export interface RequestMeta {
  requestId: string;
  /** W3C trace id from an inbound `traceparent` header, when there is one. */
  traceId: string | null;
  ip: string | null;
  userAgent: string | null;
  /** Long-lived device cookie value, if the browser sent one. */
  deviceToken: string | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth: AuthContext | null;
      authError?: 'expired' | 'invalid' | 'revoked';
      meta: RequestMeta;
      rawBody?: Buffer;
      /** Matched route template, for metrics labels. */
      routeTemplate?: string;
    }
  }
}

export type AuthMode = 'public' | 'optional' | 'user';

export interface RouteContext<P, Q, B> {
  req: Request;
  res: Response;
  params: P;
  query: Q;
  body: B;
  auth: AuthContext | null;
  /** Signed-in user id. Throws 401 on a public/optional route with no session. */
  readonly userId: string;
  /** Signed-in user id, or null for anonymous callers. */
  viewerId: string | null;
  meta: RequestMeta;
  /** Set for routes declared with `permission`. */
  admin: { id: string; role: AdminRole } | null;
}

export interface RouteDefinition<P, Q, B> {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  summary: string;
  description?: string;
  /** Default: 'user' (a valid session is required). */
  auth?: AuthMode;
  /** Require a verified email or mobile number (anti-abuse gate on writes). */
  verified?: boolean;
  /** Staff permission. Implies auth: 'user'. Role is re-read from the DB. */
  permission?: Permission;
  params?: z.ZodType<P>;
  query?: z.ZodType<Q>;
  body?: z.ZodType<B>;
  /** Named limit, keyed by user id when signed in, else by IP. */
  rateLimit?: RateLimitName;
  /** Success status code. Default 200. */
  status?: number;
  handler: (ctx: RouteContext<P, Q, B>) => Promise<unknown> | unknown;
}

export interface RouteRecord {
  method: string;
  path: string;
  tag: string;
  summary: string;
  description?: string;
  auth: AuthMode;
  verified: boolean;
  permission?: Permission;
  rateLimit?: RateLimitName;
  status: number;
  params?: z.ZodType;
  query?: z.ZodType;
  body?: z.ZodType;
}

/** Every declared route, in declaration order. Source of the OpenAPI document. */
export const routeRegistry: RouteRecord[] = [];

export function formatZodError(error: z.ZodError): Record<string, string[]> {
  const details: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const key = issue.path.length ? issue.path.join('.') : '_';
    (details[key] ??= []).push(issue.message);
  }
  return details;
}

function parse<T>(schema: z.ZodType<T> | undefined, value: unknown, where: string): T {
  if (!schema) return value as T;
  const result = schema.safeParse(value);
  if (!result.success) {
    throw Errors.validation(formatZodError(result.error), `Invalid request ${where}.`);
  }
  return result.data;
}

const CONTACT_VERIFIED_TTL = 24 * 3600;

/** Has this user verified an email address or mobile number? (cached when true) */
export async function isContactVerified(userId: string): Promise<boolean> {
  const key = `user:cv:${userId}`;
  if (await deps.redis.get(key)) return true;
  const user = await deps.prisma.user.findUnique({
    where: { id: userId },
    select: { emailVerifiedAt: true, phoneVerifiedAt: true },
  });
  const verified = Boolean(user?.emailVerifiedAt || user?.phoneVerifiedAt);
  if (verified) await deps.redis.set(key, '1', 'EX', CONTACT_VERIFIED_TTL);
  return verified;
}

/**
 * Load the caller's staff record and check one permission. Deliberately a
 * database read on every privileged request: revoking a role or deactivating
 * a staff member takes effect immediately, with no token to wait out.
 */
export async function requirePermission(userId: string, permission: Permission): Promise<{ id: string; role: AdminRole }> {
  const admin = await deps.prisma.adminUser.findUnique({
    where: { userId },
    select: { id: true, role: true, isActive: true, user: { select: { status: true } } },
  });
  if (!admin || !admin.isActive || admin.user.status !== 'ACTIVE' || !hasPermission(admin.role, permission)) {
    // 404 rather than 403 would hide the admin surface, but a clear 403 is
    // more useful to legitimate staff with insufficient role.
    throw Errors.forbidden('Your role does not allow this action.');
  }
  return { id: admin.id, role: admin.role };
}

export interface ModuleRouter {
  router: Router;
  route<P = Record<string, string>, Q = Record<string, unknown>, B = undefined>(def: RouteDefinition<P, Q, B>): void;
}

/**
 * Create a router for one module. `tag` groups its endpoints in the API docs
 * and `prefix` is prepended to every path (e.g. '/posts').
 */
export function createModuleRouter(tag: string, prefix = ''): ModuleRouter {
  const router = Router();

  function route<P, Q, B>(def: RouteDefinition<P, Q, B>): void {
    const auth: AuthMode = def.permission ? 'user' : (def.auth ?? 'user');
    const fullPath = `${prefix}${def.path}`;
    const status = def.status ?? 200;

    routeRegistry.push({
      method: def.method.toUpperCase(),
      path: fullPath,
      tag,
      summary: def.summary,
      description: def.description,
      auth,
      verified: Boolean(def.verified),
      permission: def.permission,
      rateLimit: def.rateLimit,
      status,
      params: def.params as z.ZodType | undefined,
      query: def.query as z.ZodType | undefined,
      body: def.body as z.ZodType | undefined,
    });

    const handler: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
      try {
        req.routeTemplate = fullPath;

        if (auth === 'user' && !req.auth) {
          throw Errors.unauthenticated(
            req.authError === 'expired' ? 'Your session has expired. Please sign in again.' : undefined,
          );
        }

        if (def.rateLimit) {
          const subject = req.auth?.userId ?? `ip:${req.meta.ip ?? 'unknown'}`;
          const result = await enforceRateLimit(def.rateLimit, subject);
          if (result) {
            res.setHeader('RateLimit-Limit', String(result.limit));
            res.setHeader('RateLimit-Remaining', String(result.remaining));
            res.setHeader('RateLimit-Reset', String(result.resetSec));
          }
        }

        const params = parse(def.params, req.params, 'path');
        const query = parse(def.query, req.query, 'query');
        const body = parse(def.body, req.body, 'body');

        let admin: { id: string; role: AdminRole } | null = null;
        if (def.permission) admin = await requirePermission(req.auth!.userId, def.permission);
        if (def.verified && req.auth && !(await isContactVerified(req.auth.userId))) {
          throw Errors.contactNotVerified();
        }

        const ctx: RouteContext<P, Q, B> = {
          req,
          res,
          params,
          query,
          body,
          auth: req.auth,
          viewerId: req.auth?.userId ?? null,
          meta: req.meta,
          admin,
          get userId(): string {
            if (!req.auth) throw Errors.unauthenticated();
            return req.auth.userId;
          },
        };

        const data = await def.handler(ctx);
        if (res.headersSent) return;
        res.status(status).json({ ok: true, data: data === undefined ? null : data });
      } catch (err) {
        next(err);
      }
    };

    router[def.method](fullPath, handler);
  }

  return { router, route: route as ModuleRouter['route'] };
}

/** `{ id: uuid }` path params, the most common shape. */
export const idParams = z.object({ id: z.uuid('Invalid id') });
export const usernameParams = z.object({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9_]{3,24}$/, 'Invalid username'),
});
