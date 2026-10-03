import type { Metadata } from 'next';
import type { ReactNode } from 'react';

/**
 * A student's profile is visible to signed-in students only, so its metadata
 * is fixed: no name, bio or picture is ever put into a page title, a search
 * result or a link preview. (The page sets the tab title once it has loaded
 * for a signed-in viewer.)
 */
export const metadata: Metadata = { title: 'Profile', robots: { index: false, follow: false } };

export default function ProfileLayout({ children }: { children: ReactNode }) {
  return children;
}
