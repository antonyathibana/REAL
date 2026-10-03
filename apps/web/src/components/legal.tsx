import Link from 'next/link';
import type { ReactNode } from 'react';
import { brand } from '@app/config/brand';
import { RealWordmark } from './brand';

export function LegalPage({ title, updated, children }: { title: string; updated: string; children: ReactNode }) {
  return (
    <div className="min-h-dvh">
      <header className="mx-auto flex max-w-3xl items-center justify-between px-5 py-5">
        <RealWordmark />
        <Link href="/" className="text-sm font-semibold text-primary hover:underline">
          Home
        </Link>
      </header>
      <main id="main" className="mx-auto max-w-3xl px-5 pb-20">
        <h1 className="font-display text-4xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-2 text-sm text-fg-muted">Version {updated}</p>
        <div role="note" className="mt-6 rounded-2xl border border-warning/50 bg-primary-soft p-4 text-sm leading-relaxed">
          <strong>Placeholder — not legal advice.</strong> This page describes how {brand.name} is built to behave. Before launch it must be replaced with a document reviewed by
          qualified counsel for the Digital Personal Data Protection Act, 2023 and the Information Technology Act and Rules.
        </div>
        <div className="mt-8 space-y-8 leading-relaxed [&_h2]:font-display [&_h2]:text-2xl [&_h2]:font-semibold [&_a]:underline [&_a]:underline-offset-2 [&_li]:mt-1.5 [&_p]:mt-2 [&_ul]:mt-2 [&_ul]:list-disc [&_ul]:pl-6">{children}</div>
        <p className="mt-12 border-t border-border pt-6 text-sm text-fg-muted">
          Questions? Contact {brand.supportEmail}.{' '}
          <Link href="/privacy" className="text-primary underline underline-offset-2">
            Privacy
          </Link>{' '}
          ·{' '}
          <Link href="/terms" className="text-primary underline underline-offset-2">
            Terms
          </Link>
        </p>
      </main>
    </div>
  );
}
