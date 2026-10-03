import type { Metadata } from 'next';
import type { ReactNode } from 'react';

/**
 * Posts are visible to signed-in students only, so the metadata is fixed: no
 * text, author or media ever reaches a page title or a link preview.
 */
export const metadata: Metadata = { title: 'Post', robots: { index: false, follow: false } };

export default function PostLayout({ children }: { children: ReactNode }) {
  return children;
}
