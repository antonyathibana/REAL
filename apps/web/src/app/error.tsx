'use client';

import Link from 'next/link';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { brand } from '@app/config/brand';
import { RealWordmark } from '@/components/brand';

export default function RouteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main id="main" className="weave min-h-dvh px-5">
      <header className="mx-auto max-w-6xl py-5">
        <RealWordmark />
      </header>
      <section className="mx-auto flex min-h-[70vh] max-w-lg flex-col items-center justify-center text-center">
        <AlertTriangle className="size-10 text-warning" aria-hidden />
        <h1 className="mt-4 font-display text-3xl font-semibold">Something went wrong</h1>
        <p className="mt-2 text-fg-muted">{brand.name} couldn’t load this page. Try again, or return to the home page.</p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <button type="button" onClick={reset} className="inline-flex h-11 items-center gap-2 rounded-full bg-primary px-5 font-semibold text-white hover:bg-primary-hover">
            <RotateCcw className="size-4" aria-hidden /> Try again
          </button>
          <Link href="/" className="inline-flex h-11 items-center rounded-full border border-border bg-surface px-5 font-semibold hover:bg-muted">
            Go home
          </Link>
        </div>
        {error.digest && <p className="mt-8 text-xs text-fg-muted">Reference: {error.digest}</p>}
      </section>
    </main>
  );
}
