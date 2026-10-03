import { z } from 'zod';
import { createCsrfToken } from '@app/auth';
import { DEV_OUTBOX_KEY } from '@app/jobs';
import {
  addEmailSchema,
  addPhoneSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  googleSignInSchema,
  loginSchema,
  recoveryCompleteSchema,
  recoveryStartSchema,
  resetPasswordSchema,
  signupCompleteSchema,
  signupStartSchema,
  signupVerifySchema,
  verifyEmailSchema,
  verifyPhoneSchema,
} from '@app/types';
import { audit } from '../../core/audit';
import { COOKIE, clearSessionCookies, setCsrfCookie, setSessionCookies } from '../../core/cookies';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';
import { createModuleRouter, idParams } from '../../core/http';
import {
  buildMe,
  changePassword,
  completeRecovery,
  forgotPassword,
  listLoginActivity,
  login,
  loginWithGoogle,
  logout,
  resendEmailVerification,
  resendPhoneOtp,
  resetPassword,
  setEmail,
  setPhone,
  startRecovery,
  verifyEmail,
  verifyPhone,
} from './auth.service';
import { isGoogleSignInEnabled, verifyGoogleIdToken } from './google';
import { listSessions, revokeAllSessions, revokeSession, rotateSession } from './sessions';
import { completeSignup, startSignup, verifySignupCode } from './signup.service';

const { router, route } = createModuleRouter('auth', '/auth');

route({
  method: 'get',
  path: '/csrf',
  summary: 'Issue a CSRF token',
  description: 'Sets the CSRF cookie and returns the same token. Send it back in `X-CSRF-Token` on state-changing requests.',
  auth: 'public',
  handler: ({ res }) => {
    const csrfToken = createCsrfToken(deps.env.SESSION_SECRET);
    setCsrfCookie(res, csrfToken);
    return { csrfToken };
  },
});

route({
  method: 'get',
  path: '/providers',
  summary: 'Which optional sign-in methods are enabled',
  auth: 'public',
  handler: () => ({
    google: isGoogleSignInEnabled(),
    googleClientId: deps.env.GOOGLE_CLIENT_ID ?? null,
    /** False when no SMS provider is configured: sign-up is email-only. */
    phone: deps.env.features.phone,
  }),
});

// College-email sign-up. There is no other way to create an account: the
// college is derived from the confirmed address, never taken from a request.

route({
  method: 'post',
  path: '/signup/start',
  summary: 'Sign-up step 1: email a one-time code to a college address',
  description:
    'The college is worked out from the email domain. Addresses outside a college that is accepting students are refused. ' +
    'For a supported address the response is identical whether or not it already has an account.',
  auth: 'public',
  rateLimit: 'signupStart',
  body: signupStartSchema,
  handler: ({ body, meta }) => startSignup(body.email, meta),
});

route({
  method: 'post',
  path: '/signup/verify',
  summary: 'Sign-up step 2: confirm the emailed code',
  description: 'Returns a single-use sign-up token. A code allows five guesses and can be confirmed once.',
  auth: 'public',
  rateLimit: 'signupVerify',
  body: signupVerifySchema,
  handler: ({ body }) => verifySignupCode(body.email, body.code),
});

route({
  method: 'post',
  path: '/signup/complete',
  summary: 'Sign-up step 3: create the account for a confirmed college address',
  description: 'Creates the account, its college membership (role STUDENT) and a session.',
  auth: 'public',
  rateLimit: 'authRegister',
  body: signupCompleteSchema,
  status: 201,
  handler: ({ body, meta, res }) => completeSignup(body, meta, res, buildMe),
});

route({
  method: 'post',
  path: '/login',
  summary: 'Sign in with email, mobile number or username',
  auth: 'public',
  rateLimit: 'authLogin',
  body: loginSchema,
  handler: ({ body, meta, res }) => login(body, meta, res),
});

route({
  method: 'post',
  path: '/google',
  summary: 'Sign in with a Google ID token (optional feature)',
  auth: 'public',
  rateLimit: 'authLogin',
  body: googleSignInSchema,
  handler: async ({ body, meta, res }) => loginWithGoogle(await verifyGoogleIdToken(body.idToken), meta, res),
});

route({
  method: 'post',
  path: '/refresh',
  summary: 'Rotate the refresh token and issue a new access token',
  auth: 'public',
  handler: async ({ req, res, meta }) => {
    const refreshToken = req.cookies?.[COOKIE.refresh];
    if (typeof refreshToken !== 'string' || refreshToken.length < 20) {
      clearSessionCookies(res);
      throw Errors.unauthenticated();
    }
    try {
      const session = await rotateSession(refreshToken, meta);
      setSessionCookies(res, session);
      return { user: await buildMe(session.userId) };
    } catch (err) {
      clearSessionCookies(res);
      throw err;
    }
  },
});

route({
  method: 'post',
  path: '/logout',
  summary: 'End the current session',
  auth: 'optional',
  handler: async ({ auth, res, meta }) => {
    await logout(res, auth?.sessionId ?? null, auth?.userId ?? null, meta);
    return { loggedOut: true };
  },
});

route({
  method: 'post',
  path: '/logout-all',
  summary: 'End every session on every device',
  handler: async ({ auth, res, meta, userId }) => {
    const count = await revokeAllSessions(userId, 'LOGOUT_ALL');
    clearSessionCookies(res);
    await audit({ actorType: 'USER', actorId: userId, action: 'auth.logout_all', metadata: { sessions: count }, meta });
    return { loggedOut: true, sessions: count, current: auth?.sessionId ?? null };
  },
});

route({
  method: 'get',
  path: '/me',
  summary: 'The signed-in account',
  handler: ({ userId }) => buildMe(userId),
});

route({
  method: 'get',
  path: '/sessions',
  summary: 'List active sessions and devices',
  handler: ({ userId, auth }) => listSessions(userId, auth!.sessionId),
});

route({
  method: 'delete',
  path: '/sessions/:id',
  summary: 'Revoke one session',
  params: idParams,
  handler: async ({ params, userId, meta }) => {
    const session = await deps.prisma.userSession.findFirst({
      where: { id: params.id, userId, revokedAt: null },
      select: { id: true },
    });
    // Ownership is part of the lookup: another user's session id is a 404.
    if (!session) throw Errors.notFound('Session');
    await revokeSession(session.id, 'REVOKED_BY_USER');
    await audit({ actorType: 'USER', actorId: userId, action: 'auth.session_revoked', entityType: 'SESSION', entityId: session.id, meta });
    return { revoked: true };
  },
});

route({
  method: 'get',
  path: '/login-activity',
  summary: 'Recent sign-in attempts for this account',
  handler: ({ userId }) => listLoginActivity(userId),
});

route({
  method: 'post',
  path: '/email/verify',
  summary: 'Confirm an email address with the emailed 6-digit code',
  rateLimit: 'authOtp',
  body: verifyEmailSchema,
  handler: ({ userId, body }) => verifyEmail(userId, body.code),
});

route({
  method: 'post',
  path: '/email/resend',
  summary: 'Send the email verification code again',
  rateLimit: 'authOtp',
  handler: async ({ userId }) => {
    await resendEmailVerification(userId);
    return { sent: true };
  },
});

route({
  method: 'put',
  path: '/email',
  summary: 'Ask to change the account email: a code is sent to the new address, which replaces the old one once confirmed',
  rateLimit: 'authOtp',
  body: addEmailSchema,
  handler: async ({ userId, body }) => {
    await setEmail(userId, body.email);
    return { sent: true };
  },
});

route({
  method: 'post',
  path: '/phone/verify',
  summary: 'Confirm a mobile number with the SMS code',
  rateLimit: 'authOtp',
  body: verifyPhoneSchema,
  handler: ({ userId, body }) => verifyPhone(userId, body.code),
});

route({
  method: 'post',
  path: '/phone/resend',
  summary: 'Send the SMS verification code again',
  rateLimit: 'authOtp',
  handler: async ({ userId }) => {
    await resendPhoneOtp(userId);
    return { sent: true };
  },
});

route({
  method: 'put',
  path: '/phone',
  summary: 'Add or change the account mobile number (requires re-verification)',
  rateLimit: 'authOtp',
  body: addPhoneSchema,
  handler: async ({ userId, body }) => {
    await setPhone(userId, body.phone);
    return { sent: true };
  },
});

route({
  method: 'post',
  path: '/password/forgot',
  summary: 'Email a password reset link',
  description: 'Always responds 200, whether or not the address has an account.',
  auth: 'public',
  rateLimit: 'authPasswordReset',
  body: forgotPasswordSchema,
  handler: async ({ body, meta }) => {
    await forgotPassword(body.email, meta);
    return { sent: true };
  },
});

route({
  method: 'post',
  path: '/password/reset',
  summary: 'Set a new password using a reset token',
  auth: 'public',
  rateLimit: 'authPasswordReset',
  body: resetPasswordSchema,
  handler: async ({ body, meta, res }) => {
    await resetPassword(body.token, body.password, meta);
    clearSessionCookies(res);
    return { reset: true };
  },
});

route({
  method: 'post',
  path: '/password/change',
  summary: 'Change password while signed in (ends all other sessions)',
  rateLimit: 'authPasswordReset',
  body: changePasswordSchema,
  handler: async ({ body, userId, auth, meta }) => {
    await changePassword(userId, auth!.sessionId, body.currentPassword, body.newPassword, meta);
    return { changed: true };
  },
});

route({
  method: 'post',
  path: '/recovery/start',
  summary: 'Start account recovery: send a one-time code to verified contacts',
  description: 'Always responds 200, whether or not an account matched.',
  auth: 'public',
  rateLimit: 'authPasswordReset',
  body: recoveryStartSchema,
  handler: async ({ body, meta }) => {
    await startRecovery(body.identifier, meta);
    return { sent: true };
  },
});

route({
  method: 'post',
  path: '/recovery/complete',
  summary: 'Finish account recovery with the one-time code and a new password',
  auth: 'public',
  rateLimit: 'authOtp',
  body: recoveryCompleteSchema,
  handler: async ({ body, meta, res }) => {
    await completeRecovery(body.identifier, body.code, body.password, meta);
    clearSessionCookies(res);
    return { reset: true };
  },
});

// DEVELOPMENT ONLY -----------------------------------------------------------
// Reads the dev outbox written by the console email/SMS providers so that
// developers and end-to-end tests can obtain verification links and codes.
// The route is not registered at all when NODE_ENV=production.
export function registerDevAuthRoutes(): void {
  route({
    method: 'get',
    path: '/dev/outbox',
    summary: 'DEVELOPMENT ONLY: messages "sent" by the console email/SMS providers',
    auth: 'public',
    query: z.object({ to: z.string().min(3).max(254) }),
    handler: async ({ query }) => {
      const raw = await deps.redis.lrange(DEV_OUTBOX_KEY, 0, -1);
      const wanted = query.to.trim().toLowerCase();
      return raw
        .map((entry) => JSON.parse(entry) as { to: string })
        .filter((entry) => entry.to.toLowerCase() === wanted);
    },
  });
}

export const authRouter = router;
