import { z } from 'zod';
import {
  mockVerificationSchema,
  startIdentityVerificationSchema,
  verificationApplicationSchema,
  verificationCallbackSchema,
} from '@app/types';
import { deps } from '../../core/deps';
import { createModuleRouter } from '../../core/http';
import {
  applyForVerification,
  completeAttempt,
  completeMockSession,
  describeMockSession,
  getOverview,
  handleWebhook,
  startIdentityVerification,
} from './verification.service';

const { router, route } = createModuleRouter('verification', '/verification');

route({
  method: 'get',
  path: '',
  summary: 'Your verification status across all tracks',
  description:
    'Returns contact (email / phone), identity, business and creator verification as four separate things. ' +
    'Never includes provider references or any KYC data.',
  handler: ({ userId }) => getOverview(userId),
});

route({
  method: 'post',
  path: '/identity/start',
  summary: 'Start identity verification with the configured provider',
  description:
    'Requires explicit consent. Returns a URL on the provider’s own surface; identity documents and numbers ' +
    'are entered there and never pass through this API.',
  verified: true,
  rateLimit: 'verificationStart',
  body: startIdentityVerificationSchema,
  handler: ({ userId, body, meta }) => startIdentityVerification(userId, body.consentVersion, meta),
});

route({
  method: 'post',
  path: '/identity/callback',
  summary: 'Finish an attempt after returning from the provider',
  description: 'The server fetches the authoritative result from the provider; nothing in this request is trusted as the outcome.',
  body: verificationCallbackSchema,
  handler: ({ userId, body }) => completeAttempt(userId, body.attemptId, body.state),
});

route({
  method: 'post',
  path: '/business/apply',
  summary: 'Apply for official / business verification (staff review)',
  verified: true,
  rateLimit: 'verificationStart',
  body: verificationApplicationSchema,
  handler: ({ userId, body, meta }) => applyForVerification(userId, 'BUSINESS', body.note, meta),
});

route({
  method: 'post',
  path: '/creator/apply',
  summary: 'Apply for creator verification (staff review)',
  verified: true,
  rateLimit: 'verificationStart',
  body: verificationApplicationSchema,
  handler: ({ userId, body, meta }) => applyForVerification(userId, 'CREATOR', body.note, meta),
});

route({
  method: 'post',
  path: '/webhook',
  summary: 'Provider webhook (signature-authenticated, server to server)',
  auth: 'public',
  handler: async ({ req }) => {
    const headers: Record<string, string | undefined> = {};
    for (const [name, value] of Object.entries(req.headers)) headers[name] = Array.isArray(value) ? value[0] : value;
    await handleWebhook(headers, req.rawBody ?? Buffer.alloc(0));
    return { received: true };
  },
});

const sessionParams = z.object({ sessionId: z.string().regex(/^mock_[A-Za-z0-9_-]{10,60}$/) });

/**
 * DEVELOPMENT ONLY. Endpoints behind the mock provider's "hosted" page.
 * Not registered in production, and they 404 unless the mock provider is the
 * configured one.
 */
export function registerMockVerificationRoutes(): void {
  if (deps.env.isProduction) return;

  route({
    method: 'get',
    path: '/mock/:sessionId',
    summary: 'DEVELOPMENT ONLY: describe a mock verification session',
    params: sessionParams,
    handler: ({ userId, params }) => describeMockSession(userId, params.sessionId),
  });

  route({
    method: 'post',
    path: '/mock/:sessionId/complete',
    summary: 'DEVELOPMENT ONLY: choose the outcome of a mock verification session',
    params: sessionParams,
    body: mockVerificationSchema,
    handler: ({ userId, params, body }) => completeMockSession(userId, params.sessionId, body.outcome, body.persona),
  });
}

export const verificationRouter = router;
