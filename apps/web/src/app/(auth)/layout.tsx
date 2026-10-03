import type { ReactNode } from 'react';
import { RealWordmark } from '@/components/brand';
import { LegalLinks } from '@/components/legal-links';

/** Frame for the signed-out screens: wordmark, one card, legal links. */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-bg text-fg">
      <header className="flex justify-center px-4 pt-6">
        <RealWordmark width={150} href="/" />
      </header>

      <main id="main" className="flex flex-1 items-start justify-center px-4 pb-10 pt-2 sm:items-center sm:pt-0">
        <div className="w-full max-w-md rounded-3xl border border-border bg-surface p-6 shadow-pop sm:p-8">{children}</div>
      </main>

      <LegalLinks />
    </div>
  );
}
