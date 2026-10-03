'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { canManageRole } from '@app/auth/rbac';
import {
  ADMIN_ROLES,
  REPORT_REASON_LABELS,
  type AdminContentRow,
  type AdminRole,
  type AdminStaffView,
  type AdminUserView,
  type AdminVerificationRow,
  type AuditLogView,
  type ConfigEntryView,
  type ReportView,
  type SuspensionView,
} from '@app/types';
import { Button, Card, Dialog, ErrorState, Field, Input, Pill, Select, Skeleton, Switch } from '@/components/ui';
import { ApiError, api, errorMessage } from '@/lib/api';
import { formatCount, formatDate, formatDateTime, timeAgo } from '@/lib/format';
import { qk, useInfiniteList } from '@/lib/queries';
import { toast } from '@/stores/ui';
import { useAdminIdentity } from './nav';
import { DataTable, FilterRow, FilterSelect, ReasonDialog, SearchInput, SectionHeader, UserCell, useCan } from './shared';

const statusTone = (status: string): 'neutral' | 'accent' | 'danger' | 'warning' | 'primary' =>
  ['ACTIVE', 'VERIFIED', 'RESOLVED'].includes(status)
    ? 'accent'
    : ['SUSPENDED', 'BANNED', 'REMOVED', 'FAILED'].includes(status)
      ? 'danger'
      : ['PENDING', 'HELD', 'OPEN', 'IN_REVIEW', 'PROCESSING', 'QUEUED'].includes(status)
        ? 'primary'
        : 'neutral';

export const StatusPill = ({ status }: { status: string }) => <Pill tone={statusTone(status)}>{status.replace(/_/g, ' ').toLowerCase()}</Pill>;

/** Run a privileged action, surface the outcome, refresh the affected lists. */
function useAdminAction() {
  const qc = useQueryClient();
  return async (run: () => Promise<unknown>, success: string, ...invalidate: string[]) => {
    try {
      await run();
      toast.success(success);
      await Promise.all(invalidate.map((part) => qc.invalidateQueries({ queryKey: qk.admin(part) })));
      return true;
    } catch (err) {
      toast.error(errorMessage(err));
      return false;
    }
  };
}

// ------------------------------------------------------------------- users --

export function UsersSection() {
  const can = useCan();
  const act = useAdminAction();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [target, setTarget] = useState<AdminUserView | null>(null);
  const [type, setType] = useState<'TEMPORARY' | 'PERMANENT' | 'BAN'>('TEMPORARY');
  const [days, setDays] = useState(7);
  const users = useInfiniteList<AdminUserView>(qk.admin('users', q, status), '/admin/users', { q, status });

  return (
    <>
      <SectionHeader title="Users" description="Search accounts and act on abuse. Email and phone are shown only to roles permitted to see contact details." />
      <FilterRow>
        <SearchInput value={q} onChange={setQ} placeholder="Search username, name or exact email" />
        <FilterSelect
          label="Status"
          value={status}
          onChange={setStatus}
          options={[{ value: '', label: 'All' }, ...['ACTIVE', 'SUSPENDED', 'BANNED', 'PENDING_DELETION'].map((s) => ({ value: s, label: s.replace('_', ' ').toLowerCase() }))]}
        />
      </FilterRow>
      <DataTable
        query={users}
        rowKey={(u) => u.id}
        empty="No accounts match."
        columns={[
          { header: 'Account', cell: (u) => <UserCell user={u} /> },
          ...(can('users.view_contact')
            ? [
                {
                  header: 'Contact',
                  cell: (u: AdminUserView) => (
                    <span className="text-xs">
                      {u.email ?? '—'}
                      {u.email && !u.emailVerified && <span className="text-warning"> (unverified)</span>}
                      <br />
                      {u.phone ?? ''}
                    </span>
                  ),
                },
              ]
            : []),
          {
            header: 'Status',
            cell: (u) => (
              <span className="flex flex-col items-start gap-1">
                <StatusPill status={u.status} />
                {u.adminRole && <Pill tone="accent">staff · {u.adminRole.replace('_', ' ').toLowerCase()}</Pill>}
                {u.activeSuspension?.endsAt && <span className="text-xs text-fg-muted">until {formatDate(u.activeSuspension.endsAt)}</span>}
              </span>
            ),
          },
          { header: 'Followers', className: 'text-right', cell: (u) => <span className="tabular-nums">{formatCount(u.followersCount)}</span> },
          { header: 'Posts', className: 'text-right', cell: (u) => <span className="tabular-nums">{formatCount(u.postCount)}</span> },
          { header: 'Joined', cell: (u) => <span className="whitespace-nowrap text-fg-muted">{formatDate(u.createdAt)}</span> },
          {
            header: '',
            className: 'text-right',
            cell: (u) =>
              can('users.suspend') && u.status === 'ACTIVE' ? (
                <Button size="sm" variant="outline" onClick={() => setTarget(u)}>
                  Suspend
                </Button>
              ) : null,
          },
        ]}
      />

      <ReasonDialog
        open={target !== null}
        title={`Suspend @${target?.username ?? ''}`}
        description="The account is signed out everywhere immediately and cannot sign in while suspended."
        confirmLabel={type === 'BAN' ? 'Ban account' : 'Suspend account'}
        destructive
        onClose={() => setTarget(null)}
        onConfirm={async (reason) => {
          const ok = await act(
            () => api.post(`/admin/users/${target!.id}/suspend`, { type, reason, durationDays: type === 'TEMPORARY' ? days : undefined }),
            'Account suspended.',
            'users',
            'suspensions',
          );
          if (ok) setTarget(null);
        }}
      >
        <div className="mb-4 grid gap-3 sm:grid-cols-2">
          <Field label="Type">
            {(p) => (
              <Select {...p} value={type} onChange={(e) => setType(e.target.value as typeof type)}>
                <option value="TEMPORARY">Temporary suspension</option>
                <option value="PERMANENT">Permanent suspension</option>
                <option value="BAN">Ban</option>
              </Select>
            )}
          </Field>
          {type === 'TEMPORARY' && (
            <Field label="Duration (days)">{(p) => <Input {...p} type="number" min={1} max={365} value={days} onChange={(e) => setDays(Math.max(1, Math.min(365, Number(e.target.value) || 1)))} />}</Field>
          )}
        </div>
      </ReasonDialog>
    </>
  );
}

// ------------------------------------------------------------ verification --

export function VerificationSection() {
  const can = useCan();
  const act = useAdminAction();
  const [status, setStatus] = useState('PENDING');
  const [type, setType] = useState('');
  const [pending, setPending] = useState<{ row: AdminVerificationRow; action: 'approve' | 'reject' | 'revoke' } | null>(null);
  const rows = useInfiniteList<AdminVerificationRow>(qk.admin('verification', status, type), '/admin/verification', { status, type });

  return (
    <>
      <SectionHeader
        title="Verification"
        description="Identity verification is decided by the provider. Business and creator applications are reviewed here. Provider references and KYC data are never shown — not even to staff."
      />
      <FilterRow>
        <FilterSelect
          label="Status"
          value={status}
          onChange={setStatus}
          options={[{ value: '', label: 'All' }, ...['PENDING', 'VERIFIED', 'FAILED', 'EXPIRED', 'RETRY_REQUIRED'].map((s) => ({ value: s, label: s.replace('_', ' ').toLowerCase() }))]}
        />
        <FilterSelect
          label="Track"
          value={type}
          onChange={setType}
          options={[
            { value: '', label: 'All' },
            { value: 'IDENTITY', label: 'identity' },
            { value: 'BUSINESS', label: 'business' },
            { value: 'CREATOR', label: 'creator' },
          ]}
        />
      </FilterRow>
      <DataTable
        query={rows}
        rowKey={(r) => r.id}
        empty="Nothing to review."
        columns={[
          { header: 'Account', cell: (r) => <UserCell user={r.user} /> },
          { header: 'Track', cell: (r) => <Pill>{r.type.toLowerCase()}</Pill> },
          { header: 'Status', cell: (r) => <StatusPill status={r.status} /> },
          { header: 'Provider', cell: (r) => <span className="text-fg-muted">{r.provider ?? '—'}{r.method ? ` · ${r.method.toLowerCase().replace(/_/g, ' ')}` : ''}</span> },
          { header: 'Applicant note', cell: (r) => <span className="line-clamp-3 max-w-xs text-fg-muted">{r.applicantNote ?? '—'}</span> },
          { header: 'Updated', cell: (r) => <span className="whitespace-nowrap text-fg-muted">{timeAgo(r.updatedAt)}</span> },
          {
            header: '',
            className: 'text-right',
            cell: (r) =>
              !can('verification.decide') ? null : r.status === 'PENDING' && r.type !== 'IDENTITY' ? (
                <span className="flex justify-end gap-1.5">
                  <Button size="sm" onClick={() => setPending({ row: r, action: 'approve' })}>
                    Approve
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setPending({ row: r, action: 'reject' })}>
                    Reject
                  </Button>
                </span>
              ) : r.status === 'VERIFIED' ? (
                <Button size="sm" variant="outline" onClick={() => setPending({ row: r, action: 'revoke' })}>
                  Revoke
                </Button>
              ) : null,
          },
        ]}
      />
      <ReasonDialog
        open={pending !== null}
        title={pending ? `${pending.action === 'approve' ? 'Approve' : pending.action === 'reject' ? 'Reject' : 'Revoke'} ${pending.row.type.toLowerCase()} verification` : ''}
        description={pending?.action === 'revoke' ? 'The badge is removed immediately.' : undefined}
        confirmLabel={pending?.action === 'approve' ? 'Approve' : pending?.action === 'reject' ? 'Reject' : 'Revoke'}
        destructive={pending?.action !== 'approve'}
        onClose={() => setPending(null)}
        onConfirm={async (reason) => {
          const { row, action } = pending!;
          const ok = await act(
            () => (action === 'revoke' ? api.post(`/admin/verification/${row.id}/revoke`, { reason }) : api.post(`/admin/verification/${row.id}/decide`, { approve: action === 'approve', reason })),
            'Verification updated.',
            'verification',
          );
          if (ok) setPending(null);
        }}
      />
    </>
  );
}

// ----------------------------------------------------------------- content --

export function ContentSection({ kind }: { kind: 'posts' | 'comments' }) {
  const can = useCan();
  const act = useAdminAction();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [pending, setPending] = useState<{ row: AdminContentRow; action: 'remove' | 'restore' } | null>(null);
  const rows = useInfiniteList<AdminContentRow>(qk.admin(kind, q, status), `/admin/${kind}`, { q, status });
  const noun = kind === 'posts' ? 'post' : 'comment';

  return (
    <>
      <SectionHeader title={kind === 'posts' ? 'Posts' : 'Comments'} description={`Browse ${kind} and remove ones that break the rules. Removal notifies the author and is logged.`} />
      <FilterRow>
        <SearchInput value={q} onChange={setQ} placeholder="Search text or exact username" />
        <FilterSelect
          label="Status"
          value={status}
          onChange={setStatus}
          options={[{ value: '', label: 'All' }, ...['ACTIVE', 'HELD', 'REMOVED', 'PROCESSING'].map((s) => ({ value: s, label: s.toLowerCase() }))]}
        />
      </FilterRow>
      <DataTable
        query={rows}
        rowKey={(r) => r.id}
        empty={`No ${kind} match.`}
        columns={[
          { header: 'Author', cell: (r) => <UserCell user={r.author} /> },
          {
            header: 'Content',
            cell: (r) => (
              <Link href={`/post/${r.postId ?? r.id}`} target="_blank" className="block max-w-md hover:underline">
                <span className="line-clamp-3 whitespace-pre-wrap break-words">{r.content || <em className="text-fg-muted">No text</em>}</span>
                {r.mediaCount > 0 && <span className="text-xs text-fg-muted">{r.mediaCount} attachment(s)</span>}
              </Link>
            ),
          },
          {
            header: 'Status',
            cell: (r) => (
              <span className="flex flex-col items-start gap-1">
                <StatusPill status={r.deleted ? 'DELETED' : r.status} />
                {r.openReports > 0 && <Pill tone="danger">{r.openReports} open report(s)</Pill>}
              </span>
            ),
          },
          { header: 'Likes', className: 'text-right', cell: (r) => <span className="tabular-nums">{formatCount(r.likeCount)}</span> },
          { header: 'Posted', cell: (r) => <span className="whitespace-nowrap text-fg-muted">{timeAgo(r.createdAt)}</span> },
          {
            header: '',
            className: 'text-right',
            cell: (r) =>
              !can('content.remove') || r.deleted ? null : r.status === 'REMOVED' || r.status === 'HELD' ? (
                <Button size="sm" variant="outline" onClick={() => setPending({ row: r, action: 'restore' })}>
                  Restore
                </Button>
              ) : (
                <Button size="sm" variant="outline" onClick={() => setPending({ row: r, action: 'remove' })}>
                  Remove
                </Button>
              ),
          },
        ]}
      />
      <ReasonDialog
        open={pending !== null}
        title={pending?.action === 'remove' ? `Remove this ${noun}` : `Restore this ${noun}`}
        confirmLabel={pending?.action === 'remove' ? 'Remove' : 'Restore'}
        destructive={pending?.action === 'remove'}
        onClose={() => setPending(null)}
        onConfirm={async (reason) => {
          const { row, action } = pending!;
          if (await act(() => api.post(`/admin/${kind}/${row.id}/${action}`, { reason }), action === 'remove' ? 'Removed.' : 'Restored.', kind)) setPending(null);
        }}
      />
    </>
  );
}

// ----------------------------------------------------------------- reports --

export function ReportsSection() {
  const [status, setStatus] = useState('OPEN');
  const rows = useInfiniteList<ReportView & { caseId: string | null }>(qk.admin('reports', status), '/admin/reports', { status });
  return (
    <>
      <SectionHeader title="Reports" description="Every report users have filed. Reports on the same item are grouped into one moderation case." />
      <FilterRow>
        <FilterSelect
          label="Status"
          value={status}
          onChange={setStatus}
          options={[{ value: '', label: 'All' }, ...['OPEN', 'IN_REVIEW', 'RESOLVED', 'DISMISSED'].map((s) => ({ value: s, label: s.replace('_', ' ').toLowerCase() }))]}
        />
      </FilterRow>
      <DataTable
        query={rows}
        rowKey={(r) => r.id}
        empty="No reports."
        columns={[
          { header: 'Reported by', cell: (r) => <UserCell user={r.reporter ?? null} /> },
          { header: 'Target', cell: (r) => <Pill>{r.targetType.toLowerCase()}</Pill> },
          { header: 'Reason', cell: (r) => <span className="font-medium">{REPORT_REASON_LABELS[r.reason]}</span> },
          { header: 'Details', cell: (r) => <span className="line-clamp-2 max-w-xs text-fg-muted">{r.details ?? '—'}</span> },
          { header: 'Status', cell: (r) => <StatusPill status={r.status} /> },
          { header: 'Filed', cell: (r) => <span className="whitespace-nowrap text-fg-muted">{timeAgo(r.createdAt)}</span> },
          {
            header: '',
            className: 'text-right',
            cell: (r) =>
              r.caseId ? (
                <Link href={`/admin/moderation?case=${r.caseId}`} className="font-semibold text-primary hover:underline">
                  Open case
                </Link>
              ) : null,
          },
        ]}
      />
    </>
  );
}

// ------------------------------------------------------------- suspensions --

export function SuspensionsSection() {
  const can = useCan();
  const act = useAdminAction();
  const [status, setStatus] = useState('active');
  const [lifting, setLifting] = useState<SuspensionView | null>(null);
  const rows = useInfiniteList<SuspensionView>(qk.admin('suspensions', status), '/admin/suspensions', { status });
  return (
    <>
      <SectionHeader title="Suspensions" description="Temporary suspensions lift automatically when they end." />
      <FilterRow>
        <FilterSelect
          label="Show"
          value={status}
          onChange={setStatus}
          options={[
            { value: 'active', label: 'Active' },
            { value: '', label: 'All' },
          ]}
        />
      </FilterRow>
      <DataTable
        query={rows}
        rowKey={(r) => r.id}
        empty="No suspensions."
        columns={[
          { header: 'Account', cell: (r) => <UserCell user={r.user} /> },
          { header: 'Type', cell: (r) => <Pill tone={r.type === 'TEMPORARY' ? 'warning' : 'danger'}>{r.type.toLowerCase()}</Pill> },
          { header: 'Reason', cell: (r) => <span className="line-clamp-2 max-w-sm">{r.reason}</span> },
          { header: 'Started', cell: (r) => <span className="whitespace-nowrap text-fg-muted">{formatDate(r.startsAt)}</span> },
          { header: 'Ends', cell: (r) => <span className="whitespace-nowrap text-fg-muted">{r.liftedAt ? `lifted ${formatDate(r.liftedAt)}` : r.endsAt ? formatDate(r.endsAt) : 'never'}</span> },
          {
            header: '',
            className: 'text-right',
            cell: (r) =>
              r.active && can('suspensions.lift') ? (
                <Button size="sm" variant="outline" onClick={() => setLifting(r)}>
                  Lift
                </Button>
              ) : null,
          },
        ]}
      />
      <ReasonDialog
        open={lifting !== null}
        title={`Lift suspension for @${lifting?.user.username ?? ''}`}
        confirmLabel="Lift suspension"
        onClose={() => setLifting(null)}
        onConfirm={async (reason) => {
          if (await act(() => api.post(`/admin/suspensions/${lifting!.id}/lift`, { reason }), 'Suspension lifted.', 'suspensions', 'users')) setLifting(null);
        }}
      />
    </>
  );
}

// ---------------------------------------------------------------- hashtags --

interface HashtagRow {
  id: string;
  tag: string;
  postCount: number;
  followers: number;
  isBlocked: boolean;
  createdAt: string;
}

export function HashtagsSection() {
  const act = useAdminAction();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const rows = useInfiniteList<HashtagRow>(qk.admin('hashtags', q, status), '/admin/hashtags', { q, status });
  return (
    <>
      <SectionHeader title="Hashtags" description="Blocked hashtags never trend, are never suggested and do not appear in search." />
      <FilterRow>
        <SearchInput value={q} onChange={setQ} placeholder="Search hashtags" />
        <FilterSelect
          label="Show"
          value={status}
          onChange={setStatus}
          options={[
            { value: '', label: 'All' },
            { value: 'blocked', label: 'Blocked' },
          ]}
        />
      </FilterRow>
      <DataTable
        query={rows}
        rowKey={(r) => r.id}
        empty="No hashtags match."
        columns={[
          {
            header: 'Hashtag',
            cell: (r) => (
              <Link href={`/hashtag/${encodeURIComponent(r.tag)}`} target="_blank" className="font-medium hover:underline">
                #{r.tag}
              </Link>
            ),
          },
          { header: 'Posts', className: 'text-right', cell: (r) => <span className="tabular-nums">{formatCount(r.postCount)}</span> },
          { header: 'Followers', className: 'text-right', cell: (r) => <span className="tabular-nums">{formatCount(r.followers)}</span> },
          { header: 'First used', cell: (r) => <span className="text-fg-muted">{formatDate(r.createdAt)}</span> },
          { header: 'Status', cell: (r) => (r.isBlocked ? <Pill tone="danger">blocked</Pill> : <Pill tone="accent">allowed</Pill>) },
          {
            header: '',
            className: 'text-right',
            cell: (r) => (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void act(() => api.patch(`/admin/hashtags/${r.id}`, { isBlocked: !r.isBlocked }), r.isBlocked ? `#${r.tag} unblocked.` : `#${r.tag} blocked.`, 'hashtags')}
              >
                {r.isBlocked ? 'Unblock' : 'Block'}
              </Button>
            ),
          },
        ]}
      />
    </>
  );
}

// ------------------------------------------------------------------- audit --

export function AuditSection() {
  const [action, setAction] = useState('');
  const rows = useInfiniteList<AuditLogView>(qk.admin('audit', action), '/admin/audit-logs', { action });
  return (
    <>
      <SectionHeader title="Audit logs" description="An append-only record of privileged and security-relevant actions." />
      <FilterRow>
        <FilterSelect
          label="Area"
          value={action}
          onChange={setAction}
          options={[
            { value: '', label: 'Everything' },
            { value: 'auth.', label: 'Authentication' },
            { value: 'moderation.', label: 'Moderation' },
            { value: 'admin.', label: 'Admin actions' },
            { value: 'verification.', label: 'Verification' },
            { value: 'user.', label: 'Account changes' },
            { value: 'report.', label: 'Reports' },
          ]}
        />
      </FilterRow>
      <DataTable
        query={rows}
        rowKey={(r) => r.id}
        empty="No audit entries."
        columns={[
          { header: 'When', cell: (r) => <span className="whitespace-nowrap text-fg-muted">{formatDateTime(r.createdAt)}</span> },
          { header: 'Actor', cell: (r) => (r.actor ? <UserCell user={r.actor} sub={r.actorType.toLowerCase()} /> : <Pill>{r.actorType.toLowerCase()}</Pill>) },
          { header: 'Action', cell: (r) => <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{r.action}</code> },
          { header: 'Target', cell: (r) => <span className="text-xs text-fg-muted">{r.entityType ? `${r.entityType.toLowerCase()} ${r.entityId?.slice(0, 8) ?? ''}` : '—'}</span> },
          {
            header: 'Details',
            cell: (r) => (
              <span className="line-clamp-2 max-w-xs break-all font-mono text-xs text-fg-muted">{Object.keys(r.metadata).length ? JSON.stringify(r.metadata) : '—'}</span>
            ),
          },
        ]}
      />
    </>
  );
}

// ------------------------------------------------------------------ config --

function ConfigRow({ entry, editable }: { entry: ConfigEntryView; editable: boolean }) {
  const act = useAdminAction();
  const [text, setText] = useState(typeof entry.value === 'string' ? entry.value : '');
  const save = (value: unknown) => act(() => api.put(`/admin/config/${encodeURIComponent(entry.key)}`, { value }), 'Configuration saved.', 'config');

  if (typeof entry.value === 'boolean') {
    return <Switch label={entry.key} description={entry.description} checked={entry.value} disabled={!editable} onChange={(v) => void save(v)} />;
  }
  return (
    <div className="py-3">
      <p className="font-medium">{entry.key}</p>
      <p className="text-sm text-fg-muted">{entry.description}</p>
      <div className="mt-2 flex gap-2">
        <Input value={text} onChange={(e) => setText(e.target.value)} disabled={!editable} maxLength={200} aria-label={entry.key} />
        {editable && (
          <Button variant="outline" onClick={() => void save(text)} disabled={text === entry.value}>
            Save
          </Button>
        )}
      </div>
    </div>
  );
}

export function ConfigSection() {
  const can = useCan();
  const config = useQuery({ queryKey: qk.admin('config'), queryFn: () => api.get<ConfigEntryView[]>('/admin/config') });
  return (
    <>
      <SectionHeader title="Configuration" description="Operational switches that take effect within seconds, without a deploy. Secrets and infrastructure settings live in environment variables, not here." />
      {config.isLoading ? (
        <Skeleton className="h-48 w-full rounded-2xl" />
      ) : config.isError ? (
        <ErrorState message={errorMessage(config.error)} onRetry={() => void config.refetch()} />
      ) : (
        <Card className="divide-y divide-border px-5 py-1">
          {config.data!.map((entry) => (
            <ConfigRow key={`${entry.key}:${String(entry.updatedAt)}`} entry={entry} editable={can('config.edit')} />
          ))}
        </Card>
      )}
      {!can('config.edit') && <p className="mt-3 text-sm text-fg-muted">Your role can view configuration but not change it.</p>}
    </>
  );
}

// ------------------------------------------------------------------- staff --

export function StaffSection() {
  const identity = useAdminIdentity().data;
  const act = useAdminAction();
  const staff = useQuery({ queryKey: qk.admin('staff'), queryFn: () => api.get<AdminStaffView[]>('/admin/staff') });
  const [adding, setAdding] = useState(false);
  const [username, setUsername] = useState('');
  const [role, setRole] = useState<AdminRole>('MODERATOR');
  const [error, setError] = useState<string | null>(null);
  const grantable = ADMIN_ROLES.filter((r) => identity && canManageRole(identity.role, r));

  const add = async () => {
    setError(null);
    try {
      await api.post('/admin/staff', { username: username.trim().toLowerCase().replace(/^@/, ''), role });
      await staff.refetch();
      setAdding(false);
      setUsername('');
      toast.success('Staff member added.');
    } catch (err) {
      setError(err instanceof ApiError ? (err.field('username') ?? err.message) : errorMessage(err));
    }
  };

  return (
    <>
      <SectionHeader
        title="Staff"
        description="Roles control what each staff member may do. You can only grant or change roles below your own."
        action={<Button onClick={() => setAdding(true)}>Add staff member</Button>}
      />
      {staff.isLoading ? (
        <Skeleton className="h-48 w-full rounded-2xl" />
      ) : staff.isError ? (
        <ErrorState message={errorMessage(staff.error)} onRetry={() => void staff.refetch()} />
      ) : (
        <Card className="divide-y divide-border">
          {staff.data!.map((member) => {
            const manageable = Boolean(identity && canManageRole(identity.role, member.role));
            return (
              <div key={member.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <UserCell user={member.user} />
                </div>
                {!member.isActive && <Pill tone="danger">deactivated</Pill>}
                <Select
                  aria-label={`Role for ${member.user.displayName}`}
                  value={member.role}
                  disabled={!manageable}
                  onChange={(e) => void act(() => api.patch(`/admin/staff/${member.id}`, { role: e.target.value }), 'Role updated.', 'staff')}
                  className="h-9 w-40"
                >
                  {ADMIN_ROLES.map((r) => (
                    <option key={r} value={r} disabled={!grantable.includes(r) && r !== member.role}>
                      {r.replace('_', ' ').toLowerCase()}
                    </option>
                  ))}
                </Select>
                {manageable && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void act(() => api.patch(`/admin/staff/${member.id}`, { isActive: !member.isActive }), member.isActive ? 'Staff access removed.' : 'Staff access restored.', 'staff')}
                  >
                    {member.isActive ? 'Deactivate' : 'Reactivate'}
                  </Button>
                )}
              </div>
            );
          })}
        </Card>
      )}
      <Dialog
        open={adding}
        onClose={() => setAdding(false)}
        title="Add staff member"
        size="sm"
        footer={
          <Button onClick={() => void add()} disabled={username.trim().length < 3}>
            Grant access
          </Button>
        }
      >
        <div className="space-y-4">
          <Field label="Username" error={error ?? undefined}>
            {(p) => <Input {...p} value={username} onChange={(e) => setUsername(e.target.value)} autoCapitalize="none" autoFocus />}
          </Field>
          <Field label="Role">
            {(p) => (
              <Select {...p} value={role} onChange={(e) => setRole(e.target.value as AdminRole)}>
                {grantable.map((r) => (
                  <option key={r} value={r}>
                    {r.replace('_', ' ').toLowerCase()}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
      </Dialog>
    </>
  );
}
