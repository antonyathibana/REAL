import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

// The monorepo keeps a single `.env` at the repository root. Load it here so
// NEXT_PUBLIC_* values and INTERNAL_API_URL are available to Next.js too.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// NODE_ENV is owned by the Next.js command being run (see scripts/next-env.mjs),
// never by the `.env` file: a development value leaking into `next build`
// breaks prerendering. Everything else in `.env` is loaded, without
// overriding variables that are already set.
const nodeEnv = process.env.NODE_ENV;
dotenv.config({ path: path.join(root, '.env'), override: false, quiet: true });
if (nodeEnv === undefined) delete process.env.NODE_ENV;
else process.env.NODE_ENV = nodeEnv;

// A missing INTERNAL_API_URL is reported per request by the /api proxy
// (src/app/api/[...path]/route.ts) instead of being defaulted here, so the
// failure names the variable rather than silently pointing at localhost.
if (!process.env.INTERNAL_API_URL && process.env.NODE_ENV === 'production') {
  console.warn('[web] INTERNAL_API_URL is not set: every /api request will fail with a 500 that names it.');
}

const isProduction = process.env.NODE_ENV === 'production';

/** @type {import('next').NextConfig} */
const nextConfig = {
  // The end-to-end suite builds into its own directory so it can run next to
  // a development server without the two overwriting each other's output.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  reactStrictMode: true,
  poweredByHeader: false,
  // Self-contained server bundle for the Docker image (Dockerfile.web sets
  // NEXT_OUTPUT=standalone). Left off otherwise so `next start` serves a
  // normal build locally and in the end-to-end suite.
  output: process.env.NEXT_OUTPUT === 'standalone' ? 'standalone' : undefined,
  outputFileTracingRoot: root,
  // Workspace packages ship TypeScript source; let Next compile them.
  transpilePackages: ['@app/types', '@app/config', '@app/auth'],
  typescript: { ignoreBuildErrors: false },
  eslint: { ignoreDuringBuilds: true },

  // The browser only ever talks to its own origin. In development the route
  // handler at src/app/api/[...path]/route.ts proxies to the API; in
  // production the reverse proxy does. (This used to be a `rewrites()` entry,
  // but a failed rewrite answers with a bare `500 Internal Server Error` and
  // no explanation, so the proxy is a route handler now.)

  // Static security headers. The Content-Security-Policy is set per request
  // in src/middleware.ts because it carries a nonce.
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(self), geolocation=(), payment=()' },
          ...(isProduction
            ? [{ key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' }]
            : []),
        ],
      },
    ];
  },
};

export default nextConfig;
