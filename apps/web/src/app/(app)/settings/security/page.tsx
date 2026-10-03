'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Laptop, Smartphone, XCircle } from 'lucide-react';
import { useState } from 'react';
import { limits } from '@app/config/limits';
import type { LoginEventView, SessionView } from '@app/types';
import { Button, Card, Field, Input, Pill, Skeleton } from '@/components/ui';
import { ApiError, api, errorMessage } from '@/lib/api';
import { useAuthActions } from '@/lib/auth';
import { formatDateTime, timeAgo } from '@/lib/format';
import { qk, useMe } from '@/lib/queries';
import { confirmDialog, toast } from '@/stores/ui';

const METHOD_LABEL: Record<string, string> = { PASSWORD: 'Password', GOOGLE: 'Google', REGISTER: 'Sign-up', REFRESH: 'Session' };
const REASON_LABEL: Record<string, string> = {
  BAD_PASSWORD: 'Wrong password',
  LOCKED: 'Account locked after repeated failures',
  SUSPENDED: 'Account suspended',
  REFRESH_TOKEN_REUSE: 'Session ended: a login token was reused',
};

export default function SecuritySettingsPage() {
  const me = useMe().data;
  const qc = useQueryClient();
  const { logout } = useAuthActions();
  const sessions = useQuery({ queryKey: qk.sessions, queryFn: () => api.get<SessionView[]>('/auth/sessions') });
  const activity = useQuery({ queryKey: qk.loginActivity, queryFn: () => api.get<LoginEventView[]>('/auth/login-activity') });
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [errors, setErrors] = useState<{ current?: string; next?: string }>({});
  const [busy, setBusy] = useState(false);

  const changePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    setErrors({});
    if (next.length < limits.password.min) return setErrors({ next: `Use at least ${limits.password.min} characters.` });
    setBusy(true);
    try {
      await api.post('/auth/password/change', { currentPassword: current, newPassword: next });
      setCurrent('');
      setNext('');
      await qc.invalidateQueries({ queryKey: qk.sessions });
      toast.success('Password changed. Other devices were signed out.');
    } catch (err) {
      if (err instanceof ApiError) setErrors({ current: err.field('currentPassword'), next: err.field('newPassword') ?? err.field('password') ?? (err.details ? undefined : err.message) });
      else toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (session: SessionView) => {
    try {
      await api.delete(`/auth/sessions/${session.id}`);
      await sessions.refetch();
      toast.success('That device was signed out.');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const logoutEverywhere = async () => {
    const ok = await confirmDialog({
      title: 'Log out of every device?',
      description: 'You will be signed out here too and will need to log in again.',
      confirmLabel: 'Log out everywhere',
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.post('/auth/logout-all');
      await logout();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return (
    <>
      <Card className="p-5">
        <h2 className="font-display text-lg font-semibold">{me?.hasPassword ? 'Change password' : 'Set a password'}</h2>
        <p className="mt-1 text-sm text-fg-muted">Changing your password signs out every other device.</p>
        <form onSubmit={changePassword} className="mt-4 space-y-4" noValidate>
          {me?.hasPassword && (
            <Field label="Current password" error={errors.current}>
              {(p) => <Input {...p} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />}
            </Field>
          )}
          <Field label="New password" error={errors.next} hint={`At least ${limits.password.min} characters.`}>
            {(p) => <Input {...p} type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />}
          </Field>
          <Button type="submit" loading={busy} disabled={!next || (Boolean(me?.hasPassword) && !current)}>
            Update password
          </Button>
        </form>
      </Card>

      <Card className="p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-semibold">Devices and sessions</h2>
            <p className="mt-1 text-sm text-fg-muted">Where your account is signed in right now.</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => void logoutEverywhere()}>
            Log out everywhere
          </Button>
        </div>
        {sessions.isLoading ? (
          <Skeleton className="mt-4 h-16 w-full" />
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {(sessions.data ?? []).map((session) => {
              const Icon = /Android|iOS|iPadOS/.test(session.platform ?? '') ? Smartphone : Laptop;
              return (
                <li key={session.id} className="flex items-center gap-3 py-3">
                  <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted text-fg-muted">
                    <Icon className="size-5" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-2 font-medium">
                      <span className="truncate">{session.deviceName}</span>
                      {session.current && <Pill tone="accent">This device</Pill>}
                    </p>
                    <p className="truncate text-sm text-fg-muted">
                      {session.ip ?? 'Unknown network'} · active {timeAgo(session.lastUsedAt)} · signed in {formatDateTime(session.createdAt)}
                    </p>
                  </div>
                  {!session.current && (
                    <Button size="sm" variant="outline" onClick={() => void revoke(session)}>
                      Sign out
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card className="p-5">
        <h2 className="font-display text-lg font-semibold">Login activity</h2>
        <p className="mt-1 text-sm text-fg-muted">Recent sign-in attempts. If something here was not you, change your password.</p>
        {activity.isLoading ? (
          <Skeleton className="mt-4 h-24 w-full" />
        ) : (activity.data ?? []).length === 0 ? (
          <p className="mt-3 text-sm text-fg-muted">No activity recorded yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {activity.data!.map((event) => (
              <li key={event.id} className="flex items-center gap-3 py-2.5 text-sm">
                {event.suspicious ? (
                  <AlertTriangle className="size-5 shrink-0 text-warning" aria-label="Unusual" />
                ) : event.success ? (
                  <CheckCircle2 className="size-5 shrink-0 text-success" aria-label="Successful" />
                ) : (
                  <XCircle className="size-5 shrink-0 text-danger" aria-label="Failed" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {event.success ? `Signed in · ${METHOD_LABEL[event.method] ?? event.method}` : (REASON_LABEL[event.reason ?? ''] ?? 'Failed sign-in')}
                    {event.suspicious && <span className="ml-2 text-warning">New device and network</span>}
                  </p>
                  <p className="truncate text-fg-muted">
                    {event.deviceName ?? 'Unknown device'} · {event.ip ?? 'unknown network'} · {formatDateTime(event.createdAt)}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
