import Link from 'next/link';
import { RealWordmark } from '@/components/brand';
import { LegalLinks } from '@/components/legal-links';
import { RedirectSignedInUsers } from './redirect-signed-in';

/**
 * The public entry page at `/`: the wordmark, one line of what REAL is, and
 * the two ways in. Nothing else belongs here.
 *
 * A server component on purpose. It is the one page a logged-out visitor is
 * guaranteed to reach, so it must not depend on the API, the database, Redis
 * or the client bundle being healthy: the markup below is rendered on the
 * server and is complete in the first byte of HTML.
 *
 * Signed-in visitors are sent to `/home` by the middleware (from the session
 * marker cookie) before this renders. <RedirectSignedInUsers> is only the
 * fallback for a client-side navigation, and never gates what is painted.
 */
export default function EntryPage() {
  return (
    <div className="flex min-h-dvh flex-col bg-bg text-fg">
      <main id="main" className="flex flex-1 items-center justify-center px-6 py-10">
        <div className="w-full max-w-[340px] text-center">
          <div className="flex justify-center">
            <RealWordmark width={216} href={null} priority />
          </div>

          <h1 className="mt-2 text-[2rem] font-semibold leading-[1.15] tracking-[-0.03em] sm:text-[2.25rem]">
            Your campus.
            <br />
            Your people.
          </h1>

          <div className="mt-9 space-y-3">
            <Link
              href="/login"
              className="inline-flex h-12 w-full items-center justify-center rounded-full bg-primary px-6 text-base font-semibold text-white transition-colors hover:bg-primary-hover"
            >
              Log in
            </Link>
            <Link
              href="/register"
              className="inline-flex h-12 w-full items-center justify-center rounded-full border border-border bg-surface px-6 text-base font-semibold text-fg transition-colors hover:bg-muted"
            >
              Sign up
            </Link>
          </div>

          <p className="mt-6 text-sm text-fg-muted">Verified college students</p>
        </div>
      </main>

      <LegalLinks />
      <RedirectSignedInUsers />
    </div>
  );
}
