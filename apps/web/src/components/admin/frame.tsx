'use client';

import { ArrowLeft, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { ADMIN_SECTIONS, useAdminIdentity } from '@/components/admin/nav';
import { RealWordmark } from '@/components/brand';
import { EmptyState, ErrorState, Pill, Spinner, cn } from '@/components/ui';
import { ApiError, errorMessage } from '@/lib/api';
import { useRequireAuth } from '@/lib/auth';

/**
 * Admin frame. The navigation only lists sections the role may use, but that
 * is presentation: every admin API call is authorised on the server against
 * the role stored in the database.
 */
export function AdminFrame({ children }: { children: ReactNode }) {
  const me = useRequireAuth();
  const pathname = usePathname();
  const identity = useAdminIdentity();
  if (!me) return null;

  if (identity.isLoading) return <Spinner className="h-dvh w-full" />;
  if (identity.isError) {
    const forbidden = identity.error instanceof ApiError && identity.error.status === 403;
    return (
      <main id="main" className="flex min-h-dvh items-center justify-center">
        {forbidden ? (
          <EmptyState
            icon={ShieldCheck}
            title="Staff only"
            description="Your account does not have access to the admin dashboard."
            action={
              <Link href="/home" className="font-semibold text-primary hover:underline">
                Back to the app
              </Link>
            }
          />
        ) : (
          <ErrorState message={errorMessage(identity.error)} onRetry={() => void identity.refetch()} />
        )}
      </main>
    );
  }

  const allowed = ADMIN_SECTIONS.filter((s) => identity.data!.permissions.includes(s.permission));
  const current = pathname.replace(/^\/admin\/?/, '').split('/')[0] ?? '';

  return (
    <div className="mx-auto flex min-h-dvh max-w-[1400px] flex-col md:flex-row">
      <aside className="shrink-0 border-b border-border md:sticky md:top-0 md:h-dvh md:w-60 md:overflow-y-auto md:border-b-0 md:border-r">
        <div className="flex items-center justify-between gap-2 px-4 py-3">
          <RealWordmark href="/admin" width={96} />
          <Pill tone="accent">{identity.data!.role.replace('_', ' ').toLowerCase()}</Pill>
        </div>
        <nav aria-label="Admin sections">
          <ul className="scrollbar-none flex gap-1 overflow-x-auto px-2 pb-2 md:block md:space-y-0.5 md:pb-4">
            {allowed.map(({ slug, label, icon: Icon }) => {
              const active = current === slug;
              return (
                <li key={slug} className="shrink-0">
                  <Link
                    href={slug ? `/admin/${slug}` : '/admin'}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'flex items-center gap-3 whitespace-nowrap rounded-xl px-3 py-2 text-sm font-medium transition-colors hover:bg-muted',
                      active ? 'bg-primary-soft font-semibold text-primary' : 'text-fg-muted',
                    )}
                  >
                    <Icon className="size-4 shrink-0" aria-hidden />
                    {label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <Link href="/home" className="mx-2 mb-3 hidden items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium text-fg-muted hover:bg-muted md:flex">
          <ArrowLeft className="size-4" aria-hidden /> Back to the app
        </Link>
      </aside>
      <main id="main" className="min-w-0 flex-1 p-4 md:p-6">
        {children}
      </main>
    </div>
  );
}
