import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

/**
 * Same-origin proxy to the API.
 *
 * This used to be a `rewrites()` entry in next.config.mjs. A rewrite that
 * cannot reach the API has no way to explain itself: Next answers the browser
 * with a bare `500` whose body is the plain text `Internal Server Error`, with
 * no indication of which variable is wrong or which host is down. That is the
 * error the root page used to trigger, because it called `GET /auth/me` from
 * `/` (see src/app/redirect-signed-in.tsx).
 *
 * A route handler can say what actually went wrong, so the proxy does that:
 * a missing `INTERNAL_API_URL` and an unreachable API each get a named,
 * loggable failure with a matching status code.
 */

export const runtime = 'nodejs';
/** The result depends on live API state and the caller's cookies. */
export const dynamic = 'force-dynamic';

/** RFC 9110 hop-by-hop headers, which must not be forwarded. */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
]);

function failure(status: number, code: string, message: string, detail: string) {
  return NextResponse.json(
    { ok: false, error: { code, message, requestId: crypto.randomUUID(), detail } },
    { status, headers: { 'x-real-proxy-error': code } },
  );
}

async function proxy(request: NextRequest, path: string[]) {
  const base = process.env.INTERNAL_API_URL?.replace(/\/+$/, '');
  if (!base) {
    return failure(
      500,
      'INTERNAL_ERROR',
      'The web app cannot reach the API because INTERNAL_API_URL is not set.',
      'Set INTERNAL_API_URL in the repository-root .env (see .env.example).',
    );
  }

  const target = new URL(`${base}/api/${path.map(encodeURIComponent).join('/')}`);
  target.search = request.nextUrl.search;

  const headers = new Headers();
  for (const [name, value] of request.headers) {
    if (!HOP_BY_HOP.has(name.toLowerCase())) headers.set(name, value);
  }

  const method = request.method;
  const body = method === 'GET' || method === 'HEAD' ? undefined : await request.arrayBuffer();

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method,
      headers,
      body,
      redirect: 'manual',
      // @ts-expect-error -- Node's fetch needs this to stream request bodies.
      duplex: 'half',
      cache: 'no-store',
    });
  } catch (err) {
    return failure(503, 'SERVICE_UNAVAILABLE', `The API at ${base} is not reachable.`, err instanceof Error ? err.message : String(err));
  }

  const responseHeaders = new Headers();
  upstream.headers.forEach((value, name) => {
    if (!HOP_BY_HOP.has(name.toLowerCase())) responseHeaders.set(name, value);
  });
  // getSetCookie() keeps every Set-Cookie header separate, which a plain
  // headers.get() would collapse. The session and CSRF cookies depend on it.
  for (const cookie of upstream.headers.getSetCookie()) responseHeaders.append('set-cookie', cookie);

  return new NextResponse(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: responseHeaders });
}

type Context = { params: Promise<{ path: string[] }> };

const handler = (request: NextRequest, { params }: Context) => params.then((resolved) => proxy(request, resolved.path));

export const GET = handler;
export const POST = handler;
export const PUT = handler;
export const PATCH = handler;
export const DELETE = handler;
export const HEAD = handler;
export const OPTIONS = handler;
