import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express, type RequestHandler } from 'express';
import { pinoHttp } from 'pino-http';
import { deps } from './core/deps';
import {
  authenticate,
  csrfProtection,
  errorHandler,
  globalRateLimit,
  metricsMiddleware,
  notFoundHandler,
  requestContext,
  securityHeaders,
} from './core/middleware';
import { buildOpenApiDocument, renderDocsHtml } from './core/openapi';
import { adminRouter } from './modules/admin/admin.routes';
import { authRouter, registerDevAuthRoutes } from './modules/auth/auth.routes';
import { bookmarksRouter } from './modules/bookmarks/bookmarks.routes';
import { campusRouter } from './modules/campus/campus.routes';
import { commentsRouter } from './modules/comments/comments.routes';
import { communitiesRouter } from './modules/communities/communities.routes';
import { exploreRouter, feedRouter, hashtagsRouter, reelsRouter, searchRouter } from './modules/discovery/discovery.routes';
import { mediaRouter } from './modules/media/media.routes';
import { messagesRouter } from './modules/messages/messages.routes';
import { moderationRouter, reportsRouter } from './modules/moderation/moderation.routes';
import { notificationsRouter } from './modules/notifications/notifications.routes';
import { postsRouter } from './modules/posts/posts.routes';
import { storiesRouter } from './modules/stories/stories.routes';
import { analyticsRouter, billingRouter, configRouter, createHealthRouter } from './modules/system/system.routes';
import { graphRouter, profilesRouter, usersMeRouter } from './modules/users/users.routes';
import { registerMockVerificationRoutes, verificationRouter } from './modules/verification/verification.routes';

export const API_PREFIX = '/api/v1';
const WEBHOOK_PATH = `${API_PREFIX}/verification/webhook`;

let devRoutesRegistered = false;

/**
 * Mark the signed-in user as active, at most once every ten minutes, so the
 * DAU / retention metrics do not turn every request into a write.
 */
const touchActivity: RequestHandler = (req, _res, next) => {
  const userId = req.auth?.userId;
  if (userId) {
    deps.redis
      .set(`user:active:${userId}`, '1', 'EX', 600, 'NX')
      .then((fresh) => {
        if (fresh === 'OK') return deps.prisma.user.updateMany({ where: { id: userId }, data: { lastActiveAt: new Date() } });
        return undefined;
      })
      .catch(() => undefined);
  }
  next();
};

/**
 * Build the Express application. `initDeps()` must have been called first.
 *
 * Middleware order is deliberate:
 *   request id -> logging -> security headers -> CORS -> health (unthrottled)
 *   -> global rate limit -> body parsing -> authentication -> CSRF -> routes
 *   -> 404 -> error handler.
 */
export function createApp(): Express {
  const { env, logger } = deps;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY);
  // Query strings are flat key=value pairs; never parse nested objects from them.
  app.set('query parser', 'simple');

  app.use(cookieParser());
  app.use(requestContext);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).meta.requestId,
      // Join application logs to an existing distributed trace.
      customProps: (req) => {
        const traceId = (req as express.Request).meta?.traceId;
        return traceId ? { traceId } : {};
      },
      autoLogging: { ignore: (req) => req.url === '/health' || req.url === '/ready' || req.url === '/metrics' },
      customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
      serializers: {
        // Log the path without the query string: queries can carry search terms and tokens.
        req: (req: { method: string; url: string }) => ({ method: req.method, path: req.url?.split('?')[0] }),
        res: (res: { statusCode: number }) => ({ status: res.statusCode }),
      },
    }),
  );
  app.use(metricsMiddleware);
  app.use(securityHeaders());
  app.use(
    cors({
      origin: env.corsOrigins,
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token', 'X-Request-Id'],
      exposedHeaders: ['X-Request-Id', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset', 'Retry-After'],
      maxAge: 600,
    }),
  );

  app.use(createHealthRouter());
  app.use(globalRateLimit);

  // The provider webhook needs the exact bytes for signature verification.
  app.use(WEBHOOK_PATH, express.raw({ type: '*/*', limit: '256kb' }), (req, _res, next) => {
    req.rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    req.body = undefined;
    next();
  });
  app.use(express.json({ limit: '256kb' }));

  app.use(authenticate);
  app.use(touchActivity);
  app.use(csrfProtection([WEBHOOK_PATH]));

  if (!env.isProduction && !devRoutesRegistered) {
    // DEVELOPMENT ONLY endpoints: dev mail outbox and the mock verification flow.
    registerDevAuthRoutes();
    registerMockVerificationRoutes();
    devRoutesRegistered = true;
  }

  const api = express.Router();
  api.get('/openapi.json', (_req, res) => {
    res.json(buildOpenApiDocument(env.API_URL));
  });
  api.get('/docs', (_req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    res.type('html').send(renderDocsHtml());
  });

  api.use(authRouter);
  api.use(campusRouter);
  api.use(usersMeRouter);
  api.use(graphRouter);
  api.use(profilesRouter);
  api.use(postsRouter);
  api.use(commentsRouter);
  api.use(communitiesRouter);
  api.use(bookmarksRouter);
  api.use(feedRouter);
  api.use(exploreRouter);
  api.use(searchRouter);
  api.use(hashtagsRouter);
  api.use(reelsRouter);
  api.use(storiesRouter);
  api.use(mediaRouter);
  api.use(messagesRouter);
  api.use(notificationsRouter);
  api.use(verificationRouter);
  api.use(reportsRouter);
  api.use(moderationRouter);
  api.use(adminRouter);
  api.use(analyticsRouter);
  api.use(billingRouter);
  api.use(configRouter);

  app.use(API_PREFIX, api);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
