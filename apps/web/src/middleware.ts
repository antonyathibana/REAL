import { NextResponse, type NextRequest } from 'next/server';
import { brand } from '@app/config/brand';
import { features } from '@/lib/features';

/**
 * Edge middleware: sets a per-request Content-Security-Policy and routes
 * signed-out visitors away from app pages.
 *
 * The routing here is a convenience, not a security boundary. It only looks
 * at a non-sensitive marker cookie; every piece of data is authorised again
 * by the API.
 */

const MARKER_COOKIE = `${brand.slug}_auth`;

/**
 * Pages that require a signed-in user. REAL is college-only, so that is every
 * page that shows students or what they post: profiles, posts, hashtags,
 * search and discovery are not public.
 */
const PROTECTED = [
  '/home',
  '/explore',
  '/search',
  '/profile',
  '/post',
  '/hashtag',
  '/messages',
  '/notifications',
  '/bookmarks',
  '/settings',
  '/onboarding',
  '/admin',
  '/creator',
  '/business',
  '/reels',
];
/**
 * Routes of features that are switched off for the campus beta
 * (src/lib/features.ts). They answer with a real 404, for everyone.
 */
const SWITCHED_OFF = [
  ...(features.reels ? [] : ['/reels']),
  ...(features.professionalAccounts ? [] : ['/creator', '/business']),
  ...(features.identityVerification ? [] : ['/settings/verification']),
];

/** Pages that make no sense once signed in. */
const GUEST_ONLY = ['/login', '/register', '/forgot-password', '/recover'];

const matches = (pathname: string, prefixes: string[]) => prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));

function contentSecurityPolicy(nonce: string): string {
  const dev = process.env.NODE_ENV !== 'production';
  const secureOrigin = (process.env.NEXT_PUBLIC_APP_URL ?? '').startsWith('https://');
  const media = process.env.NEXT_PUBLIC_MEDIA_ORIGINS ?? '';
  const ws = process.env.NEXT_PUBLIC_WS_URL ?? '';
  const wsOrigins = ws ? `${ws} ${ws.replace(/^http/, 'ws')}` : '';
  return [
    "default-src 'self'",
    // Scripts must carry this request's nonce; 'strict-dynamic' lets the
    // framework's own chunks load. No inline handlers, no eval in production.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' blob: data: ${media}`,
    `media-src 'self' blob: ${media}`,
    `connect-src 'self' ${media} ${wsOrigins}${dev ? ' ws://localhost:3000' : ''}`,
    "font-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    // Only meaningful (and only safe) when the site itself is served over
    // HTTPS: on a plain-http origin it would rewrite media and WebSocket URLs
    // to https and break them.
    ...(secureOrigin ? ['upgrade-insecure-requests'] : []),
  ]
    .map((directive) => directive.replace(/\s+/g, ' ').trim())
    .join('; ');
}

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const signedIn = request.cookies.has(MARKER_COOKIE);

  // Rewriting to a path no route answers makes Next render its not-found page
  // with a 404 status, rather than a 200 that merely looks like one.
  if (matches(pathname, SWITCHED_OFF)) return NextResponse.rewrite(new URL('/__switched-off', request.url));

  if (!signedIn && matches(pathname, PROTECTED)) {
    const login = new URL('/login', request.url);
    login.searchParams.set('next', pathname + request.nextUrl.search);
    return NextResponse.redirect(login);
  }
  if (signedIn && (matches(pathname, GUEST_ONLY) || pathname === '/')) {
    return NextResponse.redirect(new URL('/home', request.url));
  }

  const nonce = btoa(crypto.randomUUID());
  const csp = contentSecurityPolicy(nonce);
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  // Next.js reads the policy from the request to stamp the nonce on its scripts.
  headers.set('Content-Security-Policy', csp);

  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', csp);
  return response;
}

export const config = {
  // Skip the API proxy, static assets and the service worker.
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico|sw.js|icons/|brand/|manifest.webmanifest|robots.txt|sitemap.xml|opengraph-image|twitter-image).*)'],
};
