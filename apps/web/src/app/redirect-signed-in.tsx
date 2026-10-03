'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useMe } from '@/lib/queries';

/**
 * Sends an already-signed-in visitor from `/` to `/home`.
 *
 * The middleware in src/middleware.ts handles this server-side from the
 * `real_auth` marker cookie, so this is only the fallback for a client
 * navigation that reached `/` without the middleware seeing the cookie.
 *
 * Three rules, all of which the root page depends on:
 *
 *  1. It never blocks rendering. A signed-out visitor sees the login page
 *     immediately, from the server, with no request to any protected API.
 *  2. It redirects only on a *successful* `GET /auth/me`. No session, a 401,
 *     an expired session and an unreachable API all leave the visitor on the
 *     public page instead of bouncing them into a redirect loop.
 *  3. `useMe` issues no request at all when the marker cookie is absent, so a
 *     logged-out visitor makes zero API calls here.
 */
export function RedirectSignedInUsers() {
  const router = useRouter();
  const me = useMe();

  useEffect(() => {
    if (me.isSuccess && me.data) router.replace('/home');
  }, [me.isSuccess, me.data, router]);

  return null;
}
