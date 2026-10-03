import { onboardingSchema } from '@app/types';
import { createModuleRouter } from '../../core/http';
import { campusMembership, completeOnboarding, onboardingOptions } from './campus.service';

/**
 * Campus membership, once an account exists.
 *
 * Sign-up itself is not here: `POST /auth/signup/*` lives with the rest of the
 * auth routes, because those three requests have to work without a session.
 * Everything below requires both a session and an active college membership,
 * which `requireMembership` enforces on the server.
 */
const { router, route } = createModuleRouter('campus', '/campus');

route({
  method: 'get',
  path: '/me',
  summary: 'The caller’s own college membership',
  description: 'College, role, department, course, batch and year of study. Never the student’s email address.',
  handler: ({ userId }) => campusMembership(userId),
});

route({
  method: 'get',
  path: '/onboarding',
  summary: 'Departments and courses for the caller’s own college',
  description: 'Scoped to the membership’s college, so a client cannot ask for another campus’s catalogue.',
  handler: ({ userId }) => onboardingOptions(userId),
});

route({
  method: 'post',
  path: '/onboarding',
  summary: 'Set (or later correct) your department, course and year',
  description:
    'Each id is re-checked against the membership’s college and against each other, on every call. A department ' +
    'or course from another college, or a year outside the course length, is rejected. The year is stored as a ' +
    'batch, which is what lets it advance every academic year without being rewritten.',
  rateLimit: 'writeContent',
  body: onboardingSchema,
  handler: ({ userId, body, meta }) => completeOnboarding(userId, body, meta),
});

export { router as campusRouter };