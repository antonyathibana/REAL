import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { brand } from '@app/config/brand';
import { RealWordmark } from '@/components/brand';

export const metadata: Metadata = { title: 'Page not found', robots: { index: false, follow: false } };

export default function NotFound() {
  return (
    <main id="main" className="weave min-h-dvh px-5">
      <header className="mx-auto max-w-6xl py-5">
        <RealWordmark />
      </header>
      <section className="mx-auto flex min-h-[70vh] max-w-xl flex-col items-center justify-center text-center">
        <span className="font-display text-7xl font-semibold text-primary">404</span>
        <h1 className="mt-3 font-display text-3xl font-semibold">This page isn’t here</h1>
        <p className="mt-2 text-fg-muted">The link may be old, or the page may have moved.</p>
        <nav aria-label="Recovery" className="mt-7 flex flex-wrap justify-center gap-3">
          <Link href="/" className="inline-flex h-11 items-center gap-2 rounded-full bg-primary px-5 font-semibold text-white hover:bg-primary-hover">
            <ArrowLeft className="size-4" aria-hidden /> Back to {brand.name}
          </Link>
        </nav>
      </section>
    </main>
  );
}
