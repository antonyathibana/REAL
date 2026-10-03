import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = { title: 'Hashtag', robots: { index: false, follow: false } };

export default function HashtagLayout({ children }: { children: ReactNode }) {
  return children;
}
