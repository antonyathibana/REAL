import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { features } from '@/lib/features';

export const metadata: Metadata = { title: 'Business hub', robots: { index: false, follow: false } };

/** Not part of the campus beta: the route does not exist while its feature is off. */
export default function Layout({ children }: { children: ReactNode }) {
  if (!features.professionalAccounts) notFound();
  return children;
}
