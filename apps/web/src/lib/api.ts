import { brand } from '@app/config/brand';
import type { ApiResponse, ErrorCode } from '@app/types';

/**
 * Typed fetch wrapper for the API.
 *
 *  - Same-origin requests to /api/v1 (proxied to the API), cookies included.
 *  - Sends the CSRF cookie back as a header on every state-changing request.
 *  - On an expired access token, refreshes once (single-flight, so parallel
 *    requests share one refresh) and retries the original request.
 *  - Unwraps the `{ ok, data }` envelope and throws `ApiError` otherwise.
 */

const BASE = '/api/v1';
const CSRF_COOKIE = `${brand.slug}_csrf`;
export const AUTH_MARKER_COOKIE = `${brand.slug}_auth`;

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ErrorCode | 'NETWORK_ERROR',
    message: string,
    public readonly details?: Record<string, string[]>,
    public readonly requestId?: string,
    /** From `Retry-After` on a 429: seconds until the request may be repeated. */
    public readonly retryAfterSec?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** First validation message for a field, if the server reported one. */
  field(name: string): string | undefined {
    return this.details?.[name]?.[0];
  }
}

export function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.split('; ').find((c) => c.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : null;
}

type Query = Record<string, string | number | boolean | null | undefined>;

function buildUrl(path: string, query?: Query): string {
  if (!query) return BASE + path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${BASE}${path}?${qs}` : BASE + path;
}

let refreshing: Promise<boolean> | null = null;

async function ensureCsrf(): Promise<string | null> {
  const existing = readCookie(CSRF_COOKIE);
  if (existing) return existing;
  try {
    await fetch(`${BASE}/auth/csrf`, { credentials: 'same-origin' });
  } catch {
    return null;
  }
  return readCookie(CSRF_COOKIE);
}

/** Exchange the refresh cookie for a new access token. Shared by concurrent callers. */
function refreshSession(): Promise<boolean> {
  refreshing ??= (async () => {
    try {
      const csrf = await ensureCsrf();
      const res = await fetch(`${BASE}/auth/refresh`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: csrf ? { 'X-CSRF-Token': csrf } : {},
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      // Allow a later expiry to refresh again.
      setTimeout(() => {
        refreshing = null;
      }, 0);
    }
  })();
  return refreshing;
}

interface RequestOptions {
  query?: Query;
  body?: unknown;
  signal?: AbortSignal;
  /** Do not attempt a token refresh on 401 (used by the auth endpoints). */
  noRefresh?: boolean;
}

const NO_REFRESH_PATHS = ['/auth/login', '/auth/register', '/auth/refresh', '/auth/logout', '/auth/google'];

async function request<T>(method: string, path: string, options: RequestOptions = {}, retried = false): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') {
    const csrf = readCookie(CSRF_COOKIE);
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }

  let response: Response;
  try {
    response = await fetch(buildUrl(path, options.query), {
      method,
      headers,
      credentials: 'same-origin',
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiError(0, 'NETWORK_ERROR', 'You appear to be offline. Check your connection and try again.');
  }

  let payload: ApiResponse<T> | null = null;
  try {
    payload = (await response.json()) as ApiResponse<T>;
  } catch {
    payload = null;
  }

  if (payload?.ok) return payload.data;

  const error = payload && !payload.ok ? payload.error : null;
  const canRefresh =
    response.status === 401 &&
    error?.code === 'UNAUTHENTICATED' &&
    !retried &&
    !options.noRefresh &&
    !NO_REFRESH_PATHS.includes(path) &&
    readCookie(AUTH_MARKER_COOKIE) !== null;

  if (canRefresh && (await refreshSession())) return request<T>(method, path, options, true);

  throw new ApiError(
    response.status,
    (error?.code as ErrorCode) ?? 'INTERNAL_ERROR',
    error?.message ?? 'Something went wrong. Please try again.',
    error?.details,
    error?.requestId,
    Number(response.headers.get('Retry-After')) || undefined,
  );
}

export const api = {
  get: <T>(path: string, query?: Query, signal?: AbortSignal) => request<T>('GET', path, { query, signal }),
  post: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'body'>) => request<T>('POST', path, { ...options, body }),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, { body }),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, { body }),
  delete: <T>(path: string, body?: unknown) => request<T>('DELETE', path, { body }),
};

/** A message safe to show a user for any thrown value. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return 'Something went wrong. Please try again.';
}
