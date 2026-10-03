import type { Metadata } from 'next';
import { WifiOff } from 'lucide-react';
import { brand } from '@app/config/brand';
import { RealWordmark } from '@/components/brand';
import { ReloadButton } from './reload-button';

export const metadata: Metadata = { title: 'You are offline', robots: { index: false, follow: false } };

/**
 * Shown by the service worker when a page cannot be loaded because the
 * device has no connection. It is honest about what it is: REAL needs a
 * connection, and nothing is available offline.
 */
export default function OfflinePage() {
  return (
    <main id="main" className="weave min-h-dvh px-5">
      <header className="mx-auto max-w-6xl py-5">
        <RealWordmark />
      </header>
      <section className="mx-auto flex min-h-[70vh] max-w-lg flex-col items-center justify-center text-center">
        <span className="inline-flex size-14 items-center justify-center rounded-2xl bg-primary-soft text-primary">
          <WifiOff className="size-7" aria-hidden />
        </span>
        <h1 className="mt-4 font-display text-3xl font-semibold">You are offline</h1>
        <p className="mt-2 text-fg-muted">
          {brand.name} needs an internet connection to load your feed and messages. Check your connection and try again.
        </p>
        <ReloadButton />
      </section>
    </main>
  );
}
