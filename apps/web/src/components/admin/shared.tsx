'use client';

import type { UseInfiniteQueryResult, InfiniteData } from '@tanstack/react-query';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import type { Page, UserSummary } from '@app/types';
import { LoadMore } from '@/components/feed';
import { Avatar, Button, Dialog, ErrorState, Skeleton, Textarea, VerifiedBadges, cn } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { flatten } from '@/lib/queries';
import type { Permission } from '@app/auth/rbac';
import { useAdminIdentity } from './nav';

export function useCan(): (permission: Permission) => boolean {
  const identity = useAdminIdentity().data;
  return (permission) => identity?.permissions.includes(permission) ?? false;
}

export function SectionHeader({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return (
    <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-0.5 max-w-2xl text-sm text-fg-muted">{description}</p>}
      </div>
      {action}
    </header>
  );
}

/** Filters sit in one row above the content they scope. */
export function FilterRow({ children }: { children: ReactNode }) {
  return <div className="mb-3 flex flex-wrap items-center gap-2">{children}</div>;
}

export function SearchInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  const [draft, setDraft] = useState(value);
  return (
    <form
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        onChange(draft.trim());
      }}
      className="flex gap-2"
    >
      <input
        type="search"
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          if (e.target.value === '') onChange('');
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-9 w-64 max-w-full rounded-full border border-border bg-surface px-4 text-sm focus:border-primary focus:outline-none"
      />
      <Button type="submit" size="sm" variant="outline">
        Search
      </Button>
    </form>
  );
}

export function FilterSelect({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return (
    <label className="flex items-center gap-2 text-sm text-fg-muted">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)} className="h-9 rounded-full border border-border bg-surface px-3 text-sm text-fg">
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export interface Column<T> {
  header: string;
  cell: (row: T) => ReactNode;
  className?: string;
}

/** Paginated table with loading, empty and error states. */
export function DataTable<T>({
  query,
  columns,
  rowKey,
  empty,
}: {
  query: UseInfiniteQueryResult<InfiniteData<Page<T>>, Error>;
  columns: Column<T>[];
  rowKey: (row: T) => string;
  empty: string;
}) {
  const rows = flatten(query.data);
  if (query.isError) return <ErrorState message={errorMessage(query.error)} onRetry={() => void query.refetch()} />;
  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-surface">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead className="border-b border-border bg-muted/60 text-xs uppercase tracking-wide text-fg-muted">
            <tr>
              {columns.map((c) => (
                <th key={c.header} scope="col" className={cn('px-4 py-2.5 font-semibold', c.className)}>
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className={cn('divide-y divide-border', query.isRefetching && 'opacity-60')}>
            {query.isLoading ? (
              [0, 1, 2, 3, 4].map((i) => (
                <tr key={i}>
                  {columns.map((c) => (
                    <td key={c.header} className="px-4 py-3">
                      <Skeleton className="h-4 w-full max-w-40" />
                    </td>
                  ))}
                </tr>
              ))
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="px-4 py-12 text-center text-fg-muted">
                  {empty}
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr key={rowKey(row)} className="align-top hover:bg-muted/40">
                  {columns.map((c) => (
                    <td key={c.header} className={cn('px-4 py-3', c.className)}>
                      {c.cell(row)}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <LoadMore onVisible={() => void query.fetchNextPage()} loading={query.isFetchingNextPage} hasMore={Boolean(query.hasNextPage)} />
    </div>
  );
}

export function UserCell({ user, sub }: { user: UserSummary | null; sub?: ReactNode }) {
  if (!user) return <span className="text-fg-muted">Deleted account</span>;
  return (
    <Link href={`/profile/${user.username}`} target="_blank" className="flex items-center gap-2.5 hover:underline">
      <Avatar user={user} size={32} />
      <span className="min-w-0">
        <span className="flex items-center gap-1 font-medium">
          <span className="truncate">{user.displayName}</span>
          <VerifiedBadges badges={user.badges} size={14} />
        </span>
        <span className="block truncate text-xs text-fg-muted">{sub ?? `@${user.username}`}</span>
      </span>
    </Link>
  );
}

/** Every privileged action asks for a reason, which is written to the audit log. */
export function ReasonDialog({
  open,
  title,
  description,
  confirmLabel,
  destructive,
  onClose,
  onConfirm,
  children,
}: {
  open: boolean;
  title: string;
  description?: string;
  confirmLabel: string;
  destructive?: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
  children?: ReactNode;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await onConfirm(reason.trim());
      setReason('');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={destructive ? 'danger' : 'primary'} onClick={() => void submit()} loading={busy} disabled={reason.trim().length < 3}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {description && <p className="mb-3 text-sm text-fg-muted">{description}</p>}
      {children}
      <label htmlFor="admin-reason" className="mb-1.5 block text-sm font-medium">
        Reason <span className="font-normal text-fg-muted">(recorded in the audit log)</span>
      </label>
      <Textarea id="admin-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} />
    </Dialog>
  );
}
