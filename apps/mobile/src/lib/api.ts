import type { ApiResponse } from '@app/types';
import { API_URL } from './config';

/**
 * Typed fetch wrapper for the REAL API, mirroring apps/web/src/lib/api.ts.
 *
 *  - The session lives in HttpOnly cookies, kept by the native cookie store,
 *    so every request is sent with `credentials: 'include'`.
 *  - State-changing requests carry `X-CSRF-Token`. A native app cannot read
 *    cookies, so the token comes from `GET /auth/csrf`, which returns it and
 *    sets the matching cookie. A stale token is replaced once and retried.
 *  - On an expired access token the refresh cookie is exchanged once
 *    (single-flight) and the request retried.
 *  - The `{ ok, data }` envelope is unwrapped; failures throw `ApiError`.
 */

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, string[]>,
    /** From `Retry-After` on a 429: seconds until the request may be repeated. */
    public readonly retryAfterSec?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** First validation message the server reported for a field. */
  field(name: string): string | undefined {
    return this.details?.[name]?.[0];
  }
}

type Query = Record<string, string | number | boolean | null | undefined>;

function buildUrl(path: string, query?: Query): string {
  if (!query) return API_URL + path;
  const parts: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    }
  }
  return parts.length ? `${API_URL}${path}?${parts.join('&')}` : API_URL + path;
}

let csrfToken: string | null = null;
let csrfRequest: Promise<string | null> | null = null;

function fetchCsrf(): Promise<string | null> {
  csrfRequest ??= (async () => {
    try {
      const res = await fetch(`${API_URL}/auth/csrf`, { credentials: 'include' });
      const body = (await res.json()) as ApiResponse<{ csrfToken: string }>;
      csrfToken = body.ok ? body.data.csrfToken : null;
    } catch {
      csrfToken = null;
    } finally {
      csrfRequest = null;
    }
    return csrfToken;
  })();
  return csrfRequest;
}

/** The server issues a new CSRF cookie whenever the session changes. */
const SESSION_CHANGING = new Set(['/auth/login', '/auth/signup/complete', '/auth/logout', '/auth/logout-all']);
const NO_REFRESH = new Set(['/auth/login', '/auth/signup/start', '/auth/signup/verify', '/auth/signup/complete', '/auth/logout']);

let refreshing: Promise<boolean> | null = null;

function refreshSession(): Promise<boolean> {
  refreshing ??= (async () => {
    try {
      const csrf = await fetchCsrf();
      const res = await fetch(`${API_URL}/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: csrf ? { 'X-CSRF-Token': csrf } : {},
      });
      csrfToken = null;
      return res.ok;
    } catch {
      return false;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

interface RequestOptions {
  query?: Query;
  body?: unknown;
  signal?: AbortSignal;
}

async function request<T>(
  method: string,
  path: string,
  options: RequestOptions = {},
  retry = { csrf: false, refresh: false },
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') {
    const csrf = csrfToken ?? (await fetchCsrf());
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }

  let response: Response;
  try {
    response = await fetch(buildUrl(path, options.query), {
      method,
      headers,
      credentials: 'include',
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiError(0, 'NETWORK_ERROR', "Can't reach REAL right now. Check your connection and try again.");
  }

  let payload: ApiResponse<T> | null = null;
  try {
    payload = (await response.json()) as ApiResponse<T>;
  } catch {
    payload = null;
  }

  if (payload?.ok) {
    if (SESSION_CHANGING.has(path)) csrfToken = null;
    return payload.data;
  }

  const error = payload && payload.ok === false ? payload.error : null;

  // Not the API at all (for example a dev server started before metro.config.js
  // forwarded /api/v1). Say so instead of a generic failure.
  if (!error) {
    throw new ApiError(
      response.status,
      'BAD_RESPONSE',
      __DEV__
        ? `${API_URL}${path} did not answer like the REAL API (HTTP ${response.status}). Restart Expo from apps/mobile so metro.config.js forwards /api/v1, or set EXPO_PUBLIC_API_URL.`
        : 'Something went wrong. Please try again.',
    );
  }

  if (error.code === 'CSRF_FAILED' && !retry.csrf) {
    csrfToken = null;
    return request<T>(method, path, options, { ...retry, csrf: true });
  }

  if (response.status === 401 && error?.code === 'UNAUTHENTICATED' && !retry.refresh && !NO_REFRESH.has(path)) {
    if (await refreshSession()) return request<T>(method, path, options, { ...retry, refresh: true });
  }

  throw new ApiError(
    response.status,
    error?.code ?? 'INTERNAL_ERROR',
    error?.message ?? 'Something went wrong. Please try again.',
    error?.details,
    Number(response.headers.get('Retry-After')) || undefined,
  );
}

export const api = {
  get: <T>(path: string, query?: Query, signal?: AbortSignal) => request<T>('GET', path, { query, signal }),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, { body }),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, { body }),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, { body }),
  delete: <T>(path: string, body?: unknown) => request<T>('DELETE', path, { body }),
};

/** A message that is safe to show for any thrown value. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return 'Something went wrong. Please try again.';
}
