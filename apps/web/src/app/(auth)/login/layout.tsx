import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { brand } from '@app/config/brand';

export const metadata: Metadata = { title: 'Log in', description: `Log in to ${brand.name}.` };

export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
