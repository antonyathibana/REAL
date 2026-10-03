'use client';

import { useQueryClient } from '@tanstack/react-query';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect } from 'react';
import type { MeView } from '@app/types';
import { ApiError, api } from './api';
import { qk, useMe } from './queries';

/** Only ever redirect to a path on this site (never to a URL from the query string). */
export function safeNextPath(next: string | null | undefined, fallback = '/home'): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.includes('\\')) return fallback;
  return next;
}

export function useAuthActions() {
  const qc = useQueryClient();
  const router = useRouter();

  const signedIn = useCallback(
    (user: MeView, next?: string | null) => {
      qc.clear();
      qc.setQueryData(qk.me, user);
      // A student who has not picked a department, course and year does that first.
      const needsOnboarding = user.campus ? !user.campus.onboarded : false;
      router.replace(!user.contactVerified ? '/verify' : needsOnboarding ? '/onboarding' : safeNextPath(next));
      router.refresh();
    },
    [qc, router],
  );

  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout');
    } catch (err) {
      // Already signed out is fine; anything else should not trap the user.
      if (!(err instanceof ApiError)) throw err;
    }
    qc.clear();
    window.location.assign('/login');
  }, [qc]);

  return { signedIn, logout };
}

/** Map server-side field errors onto a react-hook-form instance. */
export function applyServerErrors<T extends string>(
  err: unknown,
  setError: (field: T, error: { message: string }) => void,
  fields: readonly T[],
): string | null {
  if (!(err instanceof ApiError)) return 'Something went wrong. Please try again.';
  let matched = false;
  for (const field of fields) {
    const message = err.field(field);
    if (message) {
      setError(field, { message });
      matched = true;
    }
  }
  return matched ? null : err.message;
}

/**
 * For pages that need a signed-in user. Returns the user once known, or null
 * while loading / redirecting. Like the middleware this is a UX guard only:
 * the API authorises every request on its own.
 */
export function useRequireAuth(): MeView | null {
  const me = useMe();
  const router = useRouter();
  const pathname = usePathname();
  useEffect(() => {
    if (!me.isLoading && me.data === null) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [me.isLoading, me.data, router, pathname]);
  return me.data ?? null;
}
