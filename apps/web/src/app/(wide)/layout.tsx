import type { ReactNode } from 'react';
import { AppShell } from '@/components/shell';

/** Pages that use the full width and drop the right discovery panel. */
export default function WideLayout({ children }: { children: ReactNode }) {
  return <AppShell wide>{children}</AppShell>;
}
