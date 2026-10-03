import { Router } from 'express';
import { z } from 'zod';
import { safeEqual } from '@app/auth';
import { trackEventsSchema, type PublicConfig } from '@app/types';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';
import { createModuleRouter } from '../../core/http';
import { metricsRegistry, queueJobs } from '../../core/metrics';
import { getConfig } from '../../core/runtime-config';
import { getSystemHealth } from '../admin/admin.service';
import { isGoogleSignInEnabled } from '../auth/google';
import { createBillingService } from '../billing/billing.service';
import { getOpenCollege } from '../campus/campus.service';

// --------------------------------------------------------------- analytics --

const analytics = createModuleRouter('analytics', '/analytics');

analytics.route({
  method: 'post',
  path: '/events',
  summary: 'Record client-side product events',
  description:
    'Only allow-listed event names and property keys are accepted. No IP address, user agent or content is stored with an event.',
  rateLimit: 'writeContent',
  body: trackEventsSchema,
  status: 202,
  handler: async ({ userId, body }) => {
    await deps.prisma.analyticsEvent.createMany({
      data: body.events.map((e) => ({ name: e.name, userId, properties: e.properties })),
    });
    return { accepted: body.events.length };
  },
});

// ----------------------------------------------------------------- billing --

const billing = createModuleRouter('billing', '/billing');

billing.route({
  method: 'get',
  path: '/status',
  summary: 'Whether billing is enabled and which products are planned',
  auth: 'optional',
  handler: () => createBillingService(deps.env.PAYMENT_PROVIDER).status(),
});

billing.route({
  method: 'post',
  path: '/checkout',
  summary: 'Start a purchase (returns 501 until a payment provider is configured)',
  body: z.object({ product: z.string().max(40), reference: z.string().max(100) }),
  handler: () => {
    const service = createBillingService(deps.env.PAYMENT_PROVIDER);
    if (!service.enabled) throw Errors.featureDisabled('Payments are not available yet.');
    // Unreachable today: pricing and persistence are added with the provider.
    throw Errors.featureDisabled('Payments are not available yet.');
  },
});

// ------------------------------------------------------------------ config --

const config = createModuleRouter('system', '/config');

config.route({
  method: 'get',
  path: '/public',
  summary: 'Public runtime configuration the web app needs before sign-in',
  auth: 'public',
  handler: async (): Promise<PublicConfig> => {
    const [registrationOpen, banner, college] = await Promise.all([getConfig('registration.open'), getConfig('maintenance.banner'), getOpenCollege()]);
    return {
      registrationOpen,
      maintenanceBanner: banner === '' ? null : banner,
      features: {
        googleSignIn: isGoogleSignInEnabled(),
        pushNotifications: deps.env.features.webPush,
        billing: createBillingService(deps.env.PAYMENT_PROVIDER).enabled,
        phone: deps.env.features.phone,
        fileAttachments: deps.env.features.fileAttachments,
      },
      verification: {
        provider: deps.verification.name,
        developmentOnly: deps.verification.available && deps.verification.environment === 'development',
        available: deps.verification.available,
      },
      campus: { college },
    };
  },
});

export const analyticsRouter = analytics.router;
export const billingRouter = billing.router;
export const configRouter = config.router;

// ------------------------------------------------------------------ health --

/**
 * Operational endpoints, mounted at the root (outside /api/v1 and outside
 * rate limiting) so load balancers and orchestrators can reach them.
 *
 *   GET /health   liveness  — the process is up. Never touches dependencies.
 *   GET /ready    readiness — database, Redis, object storage and queue are reachable.
 *   GET /metrics  Prometheus metrics, guarded by METRICS_TOKEN.
 */
export function createHealthRouter(): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    res.json({ ok: true, status: 'ok', uptimeSec: Math.round((Date.now() - deps.startedAt.getTime()) / 1000) });
  });

  router.get('/ready', async (_req, res) => {
    const health = await getSystemHealth();
    const ready = Object.values(health.checks).every((check) => check.ok);
    res.status(ready ? 200 : 503).json({
      ok: Boolean(ready),
      status: health.status,
      checks: Object.fromEntries(Object.entries(health.checks).map(([name, c]) => [name, { ok: c.ok, latencyMs: c.latencyMs }])),
    });
  });

  router.get('/metrics', async (req, res) => {
    const token = deps.env.METRICS_TOKEN;
    const provided = req.header('authorization')?.replace(/^Bearer /, '') ?? '';
    // Without a token the endpoint only answers in development.
    const allowed = token ? safeEqual(provided, token) : deps.env.isDevelopment;
    if (!allowed) {
      res.status(404).end();
      return;
    }
    try {
      for (const queue of await deps.jobs.counts()) {
        for (const state of ['waiting', 'active', 'delayed', 'failed'] as const) queueJobs.set({ queue: queue.name, state }, queue[state]);
      }
    } catch {
      // Redis being down must not take the metrics endpoint down with it;
      // readiness reports that failure.
    }
    res.setHeader('Content-Type', metricsRegistry.contentType);
    res.send(await metricsRegistry.metrics());
  });

  return router;
}
