import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { brand } from '@app/config/brand';

export const metadata: Metadata = { title: 'Sign up', description: `Create your ${brand.name} account. It takes less than a minute.` };

export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
