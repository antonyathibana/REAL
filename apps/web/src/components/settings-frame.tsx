'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { PageHeader } from '@/components/shell';
import { cn } from '@/components/ui';
import { useRequireAuth } from '@/lib/auth';
import { features } from '@/lib/features';

const SECTIONS = [
  { href: '/settings', label: 'Account' },
  { href: '/settings/privacy', label: 'Privacy' },
  { href: '/settings/security', label: 'Security' },
  ...(features.identityVerification ? [{ href: '/settings/verification', label: 'Verification' }] : []),
];

export function SettingsFrame({ children }: { children: ReactNode }) {
  const me = useRequireAuth();
  const pathname = usePathname();
  if (!me) return null;
  return (
    <>
      <PageHeader title="Settings" subtitle={`@${me.username}`}>
        <nav aria-label="Settings sections" className="scrollbar-none flex overflow-x-auto">
          {SECTIONS.map((section) => {
            const active = section.href === '/settings' ? pathname === '/settings' : pathname.startsWith(section.href);
            return (
              <Link
                key={section.href}
                href={section.href}
                aria-current={active ? 'page' : undefined}
                className={cn('relative min-w-fit flex-1 px-4 py-3.5 text-center text-sm font-semibold transition-colors hover:bg-muted', active ? 'text-fg' : 'text-fg-muted')}
              >
                {section.label}
                {active && <span className="absolute inset-x-4 bottom-0 h-[3px] rounded-full bg-primary" aria-hidden />}
              </Link>
            );
          })}
        </nav>
      </PageHeader>
      <div className="space-y-4 p-4">{children}</div>
    </>
  );
}
