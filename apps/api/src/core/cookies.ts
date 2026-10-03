import type { CookieOptions, Response } from 'express';
import { brand } from '@app/config';
import { deps } from './deps';

/**
 * Cookie names and attributes.
 *
 *   <slug>_at    access token   HttpOnly, short-lived
 *   <slug>_rt    refresh token  HttpOnly, scoped to the auth endpoints only
 *   <slug>_csrf  CSRF token     readable by JS (double-submit pattern)
 *   <slug>_did   device id      HttpOnly, long-lived, for device recognition
 *   <slug>_auth  marker         readable; lets the web app route signed-out
 *                               visitors without exposing anything sensitive
 *
 * All are SameSite=Lax and Secure whenever COOKIE_SECURE is on (always, in
 * production — config validation refuses to boot otherwise).
 */
export const COOKIE = {
  access: `${brand.slug}_at`,
  refresh: `${brand.slug}_rt`,
  csrf: `${brand.slug}_csrf`,
  device: `${brand.slug}_did`,
  marker: `${brand.slug}_auth`,
} as const;

export const REFRESH_COOKIE_PATH = '/api/v1/auth';

function base(): CookieOptions {
  const { env } = deps;
  return {
    secure: env.COOKIE_SECURE,
    sameSite: 'lax',
    domain: env.COOKIE_DOMAIN,
    path: '/',
  };
}

export function setSessionCookies(
  res: Response,
  tokens: { accessToken: string; refreshToken?: string; csrfToken: string },
): void {
  const { env } = deps;
  const refreshMaxAge = env.REFRESH_TOKEN_TTL_DAYS * 24 * 3600 * 1000;
  res.cookie(COOKIE.access, tokens.accessToken, {
    ...base(),
    httpOnly: true,
    maxAge: env.ACCESS_TOKEN_TTL_SECONDS * 1000,
  });
  if (tokens.refreshToken) {
    res.cookie(COOKIE.refresh, tokens.refreshToken, {
      ...base(),
      httpOnly: true,
      path: REFRESH_COOKIE_PATH,
      maxAge: refreshMaxAge,
    });
    res.cookie(COOKIE.marker, '1', { ...base(), httpOnly: false, maxAge: refreshMaxAge });
  }
  res.cookie(COOKIE.csrf, tokens.csrfToken, { ...base(), httpOnly: false, maxAge: refreshMaxAge });
}

export function clearSessionCookies(res: Response): void {
  res.clearCookie(COOKIE.access, base());
  res.clearCookie(COOKIE.refresh, { ...base(), path: REFRESH_COOKIE_PATH });
  res.clearCookie(COOKIE.marker, base());
  res.clearCookie(COOKIE.csrf, base());
}

export function setDeviceCookie(res: Response, token: string): void {
  res.cookie(COOKIE.device, token, { ...base(), httpOnly: true, maxAge: 400 * 24 * 3600 * 1000 });
}

export function setCsrfCookie(res: Response, token: string): void {
  res.cookie(COOKIE.csrf, token, { ...base(), httpOnly: false, maxAge: 30 * 24 * 3600 * 1000 });
}
