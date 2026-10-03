import type { ErrorCode } from '@app/types';

/**
 * The only error type handlers should throw on purpose. Anything else that
 * reaches the error middleware is treated as a bug and reported as a 500
 * without leaking its message.
 */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ErrorCode,
    message: string,
    public readonly details?: Record<string, string[]>,
    public readonly headers?: Record<string, string>,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const Errors = {
  validation: (details: Record<string, string[]>, message = 'Some fields need your attention.') =>
    new AppError(400, 'VALIDATION_ERROR', message, details),
  field: (field: string, message: string) => new AppError(400, 'VALIDATION_ERROR', message, { [field]: [message] }),
  badRequest: (message: string) => new AppError(400, 'VALIDATION_ERROR', message),
  unauthenticated: (message = 'Please sign in to continue.') => new AppError(401, 'UNAUTHENTICATED', message),
  invalidCredentials: () => new AppError(401, 'INVALID_CREDENTIALS', 'Incorrect sign-in details. Please try again.'),
  locked: (retryAfterSec: number) =>
    new AppError(
      423,
      'ACCOUNT_LOCKED',
      'Too many failed attempts. This account is temporarily locked; try again later or reset your password.',
      undefined,
      { 'Retry-After': String(retryAfterSec) },
    ),
  suspended: (message: string) => new AppError(403, 'ACCOUNT_SUSPENDED', message),
  contactNotVerified: () =>
    new AppError(403, 'CONTACT_NOT_VERIFIED', 'Verify your email address or mobile number to do this.'),
  csrf: () => new AppError(403, 'CSRF_FAILED', 'Security check failed. Refresh the page and try again.'),
  forbidden: (message = 'You do not have permission to do this.') => new AppError(403, 'FORBIDDEN', message),
  restricted: (message: string) => new AppError(403, 'RESTRICTED', message),
  notFound: (what = 'Resource') => new AppError(404, 'NOT_FOUND', `${what} not found.`),
  conflict: (message: string, details?: Record<string, string[]>) => new AppError(409, 'CONFLICT', message, details),
  gone: (message: string) => new AppError(410, 'GONE', message),
  contentRejected: (message: string) => new AppError(422, 'CONTENT_REJECTED', message),
  rateLimited: (retryAfterSec: number) =>
    new AppError(429, 'RATE_LIMITED', 'You are doing that too often. Please slow down.', undefined, {
      'Retry-After': String(Math.max(1, retryAfterSec)),
    }),
  featureDisabled: (message: string) => new AppError(501, 'FEATURE_DISABLED', message),
  provider: (message: string) => new AppError(502, 'PROVIDER_ERROR', message),
  unavailable: (message = 'Service temporarily unavailable.') => new AppError(503, 'SERVICE_UNAVAILABLE', message),
};
