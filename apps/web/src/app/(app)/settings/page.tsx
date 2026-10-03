'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, LogOut, Moon, MonitorSmartphone, PauseCircle, Sun, SunMoon } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { brand } from '@app/config/brand';
import { ACCOUNT_TYPES, NOTIFICATION_TYPES, batchLabel, yearOfStudyLabel, type AccountType, type NotificationType, type SettingsView } from '@app/types';
import { Button, Card, Dialog, Field, Input, Select, Switch, cn } from '@/components/ui';
import { ApiError, api, errorMessage } from '@/lib/api';
import { useAuthActions } from '@/lib/auth';
import { useCampus } from '@/lib/campus';
import { features } from '@/lib/features';
import { formatDateTime } from '@/lib/format';
import { qk, useMe, usePublicConfig } from '@/lib/queries';
import { confirmDialog, toast } from '@/stores/ui';

const ACCOUNT_TYPE_INFO: Record<AccountType, { label: string; description: string }> = {
  PERSONAL: { label: 'Personal', description: 'For individuals.' },
  CREATOR: { label: 'Creator', description: 'For public figures and people who publish content.' },
  BUSINESS: { label: 'Business', description: 'For shops, brands and service providers.' },
  ORGANIZATION: { label: 'Organisation', description: 'For institutions, NGOs and public bodies.' },
};

const NOTIFICATION_LABELS: Partial<Record<NotificationType, string>> = {
  LIKE: 'Likes',
  REACTION: 'Reactions',
  COMMENT: 'Comments',
  REPLY: 'Replies',
  COMMENT_LIKE: 'Likes on your comments',
  FOLLOW: 'New followers',
  FOLLOW_REQUEST: 'Follow requests',
  FOLLOW_ACCEPTED: 'Accepted follow requests',
  MENTION: 'Mentions',
  REPOST: 'Reposts',
  QUOTE: 'Quotes',
  MESSAGE: 'Messages',
  STORY_REACTION: 'Story reactions',
};

type Theme = SettingsView['theme'];

function applyTheme(theme: Theme) {
  localStorage.setItem('theme', theme);
  const dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

function urlBase64ToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  const padded = (value + '='.repeat((4 - (value.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

interface ExportRow {
  id: string;
  status: string;
  requestedAt: string;
  downloadUrl: string | null;
}

export default function AccountSettingsPage() {
  const me = useMe().data;
  const qc = useQueryClient();
  const config = usePublicConfig();
  const { logout } = useAuthActions();
  const campus = useCampus().data;
  const settings = useQuery({ queryKey: qk.settings, queryFn: () => api.get<SettingsView>('/users/me/settings') });
  const exports = useQuery({ queryKey: ['exports'], queryFn: () => api.get<ExportRow[]>('/users/me/exports') });
  const [username, setUsername] = useState(me?.username ?? '');
  const [usernameError, setUsernameError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [deactivating, setDeactivating] = useState(false);
  const [deactivatePassword, setDeactivatePassword] = useState('');
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker
      .getRegistration('/sw.js')
      .then((r) => r?.pushManager.getSubscription())
      .then((s) => setPushEnabled(Boolean(s)))
      .catch(() => undefined);
  }, []);

  if (!me) return null;

  const patchSettings = async (change: Partial<SettingsView>) => {
    qc.setQueryData<SettingsView>(qk.settings, (current) => (current ? { ...current, ...change } : current));
    try {
      qc.setQueryData(qk.settings, await api.patch<SettingsView>('/users/me/settings', change));
    } catch (err) {
      toast.error(errorMessage(err));
      void qc.invalidateQueries({ queryKey: qk.settings });
    }
  };

  const saveUsername = async () => {
    setUsernameError(null);
    setBusy('username');
    try {
      await api.patch('/users/me/username', { username });
      await qc.invalidateQueries({ queryKey: qk.me });
      toast.success('Username changed.');
    } catch (err) {
      setUsernameError(err instanceof ApiError ? (err.field('username') ?? err.message) : errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const changeAccountType = async (accountType: AccountType) => {
    try {
      await api.patch('/users/me/account-type', { accountType });
      await Promise.all([qc.invalidateQueries({ queryKey: qk.me }), qc.invalidateQueries({ queryKey: qk.verification })]);
      toast.success(`Switched to a ${ACCOUNT_TYPE_INFO[accountType].label.toLowerCase()} account.`);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const togglePush = async (enable: boolean) => {
    const vapid = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    try {
      if (enable) {
        if (!vapid || !('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('Push notifications are not available in this browser.');
        if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked for this site in your browser settings.');
        const registration = await navigator.serviceWorker.register('/sw.js');
        const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(vapid) });
        await api.put('/users/me/push-subscription', subscription.toJSON());
        setPushEnabled(true);
      } else {
        const registration = await navigator.serviceWorker.getRegistration('/sw.js');
        await (await registration?.pushManager.getSubscription())?.unsubscribe();
        await api.delete('/users/me/push-subscription');
        setPushEnabled(false);
      }
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : (err as Error).message);
    }
  };

  const requestExport = async () => {
    setBusy('export');
    try {
      await api.post('/users/me/export');
      await exports.refetch();
      toast.success('We are preparing your data. You will be notified when it is ready.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const scheduleDeletion = async () => {
    setDeleteError(null);
    setBusy('delete');
    try {
      await api.post('/users/me/delete', { password: deletePassword || undefined, confirm: deleteConfirm });
      await qc.invalidateQueries({ queryKey: qk.me });
      setDeleting(false);
      toast.info('Your account is scheduled for deletion.');
    } catch (err) {
      setDeleteError(err instanceof ApiError ? (err.field('password') ?? err.field('confirm') ?? err.message) : errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const deactivate = async () => {
    setDeactivateError(null);
    setBusy('deactivate');
    try {
      await api.post('/users/me/deactivate', { password: deactivatePassword });
      qc.clear();
      // The session is gone; the login page explains how to come back.
      window.location.assign('/login?deactivated=1');
    } catch (err) {
      setDeactivateError(err instanceof ApiError ? (err.field('password') ?? err.message) : errorMessage(err));
      setBusy(null);
    }
  };

  const logoutEverywhere = async () => {
    const ok = await confirmDialog({
      title: 'Log out of all devices?',
      description: 'Every browser and device signed in to your account, including this one, will be logged out.',
      confirmLabel: 'Log out everywhere',
      destructive: true,
    });
    if (!ok) return;
    setBusy('logout-all');
    try {
      await api.post('/auth/logout-all');
      qc.clear();
      window.location.assign('/login');
    } catch (err) {
      toast.error(errorMessage(err));
      setBusy(null);
    }
  };

  const cancelDeletion = async () => {
    try {
      await api.post('/users/me/delete/cancel');
      await qc.invalidateQueries({ queryKey: qk.me });
      toast.success('Deletion cancelled. Welcome back.');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const theme = settings.data?.theme ?? 'system';
  const prefs = settings.data?.notificationPrefs ?? {};
  const pushAvailable = Boolean(config.data?.features.pushNotifications && process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY);

  return (
    <>
      <Card className="p-5">
        <h2 className="font-display text-lg font-semibold">Your account</h2>
        <dl className="mt-3 space-y-2 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-fg-muted">{campus ? 'College email' : 'Email'}</dt>
            <dd className="truncate font-medium">{me.email ?? '—'} {me.email && !me.emailVerified && <Link href="/verify" className="text-primary underline">verify</Link>}</dd>
          </div>
          {me.phone && (
            <div className="flex justify-between gap-4">
              <dt className="text-fg-muted">Mobile</dt>
              <dd className="font-medium">{me.phone} {!me.phoneVerified && <Link href="/verify" className="text-primary underline">verify</Link>}</dd>
            </div>
          )}
          <div className="flex justify-between gap-4">
            <dt className="text-fg-muted">Member since</dt>
            <dd className="font-medium">{formatDateTime(me.createdAt)}</dd>
          </div>
        </dl>
        {campus && <p className="mt-3 text-sm text-fg-muted">Only you can see your email address. It is never shown on your profile or to other students.</p>}
        <div className="mt-4 flex items-end gap-2">
          <Field label="Username" error={usernameError ?? undefined} hint="You can change this once every 14 days." className="flex-1">
            {(p) => <Input {...p} value={username} onChange={(e) => setUsername(e.target.value.toLowerCase())} autoCapitalize="none" spellCheck={false} />}
          </Field>
          <Button variant="outline" className="mb-[26px]" disabled={username === me.username || username.length < 3} loading={busy === 'username'} onClick={() => void saveUsername()}>
            Save
          </Button>
        </div>
      </Card>

      {campus && (
        <Card className="p-5">
          <div className="flex items-start justify-between gap-3">
            <h2 className="font-display text-lg font-semibold">Your campus</h2>
            <Link href={campus.onboarded ? '/onboarding?edit=1' : '/onboarding'} className="text-sm font-semibold text-primary hover:underline">
              {campus.onboarded ? 'Change' : 'Set up'}
            </Link>
          </div>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-fg-muted">College</dt>
              <dd className="text-right font-medium">{campus.college.name}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-fg-muted">Department</dt>
              <dd className="text-right font-medium">{campus.department?.name ?? '—'}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-fg-muted">Course</dt>
              <dd className="text-right font-medium">{campus.course?.name ?? '—'}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-fg-muted">Year</dt>
              <dd className="text-right font-medium">
                {campus.batch ? `${campus.yearOfStudy ? `${yearOfStudyLabel(campus.yearOfStudy)} · ` : ''}Batch of ${batchLabel(campus.batch)}` : '—'}
              </dd>
            </div>
          </dl>
          <p className="mt-3 text-sm text-fg-muted">
            Your college is set by your verified college email and cannot be changed here. Who sees your department and year is under{' '}
            <Link href="/settings/privacy" className="font-semibold text-primary hover:underline">
              Privacy
            </Link>
            .
          </p>
        </Card>
      )}

      {features.professionalAccounts && (
      <Card className="p-5">
        <h2 className="font-display text-lg font-semibold">Account type</h2>
        <p className="mt-1 text-sm text-fg-muted">Creator and business accounts can apply for their own verification.</p>
        <div role="radiogroup" aria-label="Account type" className="mt-3 grid gap-2 sm:grid-cols-2">
          {ACCOUNT_TYPES.map((type) => (
            <button
              key={type}
              type="button"
              role="radio"
              aria-checked={me.accountType === type}
              onClick={() => me.accountType !== type && void changeAccountType(type)}
              className={cn('rounded-xl border px-4 py-3 text-left transition-colors', me.accountType === type ? 'border-primary bg-primary-soft' : 'border-border hover:bg-muted')}
            >
              <span className="block font-semibold">{ACCOUNT_TYPE_INFO[type].label}</span>
              <span className="text-sm text-fg-muted">{ACCOUNT_TYPE_INFO[type].description}</span>
            </button>
          ))}
        </div>
        {me.accountType !== 'PERSONAL' && (
          <Link href={me.accountType === 'CREATOR' ? '/creator' : '/business'} className="mt-3 inline-block text-sm font-semibold text-primary hover:underline">
            Open your {me.accountType === 'CREATOR' ? 'creator' : 'business'} hub →
          </Link>
        )}
      </Card>
      )}

      <Card className="p-5">
        <h2 className="font-display text-lg font-semibold">Appearance</h2>
        <div role="radiogroup" aria-label="Theme" className="mt-3 grid grid-cols-3 gap-2">
          {(
            [
              { value: 'system', label: 'System', icon: SunMoon },
              { value: 'light', label: 'Light', icon: Sun },
              { value: 'dark', label: 'Dark', icon: Moon },
            ] as const
          ).map(({ value, label, icon: Icon }) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={theme === value}
              onClick={() => {
                applyTheme(value);
                void patchSettings({ theme: value });
              }}
              className={cn('flex flex-col items-center gap-1.5 rounded-xl border py-3 text-sm font-semibold transition-colors', theme === value ? 'border-primary bg-primary-soft text-primary' : 'border-border hover:bg-muted')}
            >
              <Icon className="size-5" aria-hidden />
              {label}
            </button>
          ))}
        </div>
        <div className="mt-2 divide-y divide-border">
          <Switch label="Autoplay videos" description="Play videos automatically, muted, as you scroll." checked={settings.data?.autoplayVideos ?? true} onChange={(v) => void patchSettings({ autoplayVideos: v })} />
          <Switch
            label="Show sensitive content"
            description="Include posts their authors marked as sensitive in feeds and search."
            checked={settings.data?.showSensitiveContent ?? false}
            onChange={(v) => void patchSettings({ showSensitiveContent: v })}
          />
          <div className="flex items-center justify-between gap-4 py-3">
            <label htmlFor="language" className="font-medium">
              Language
            </label>
            <Select id="language" value={settings.data?.language ?? 'en'} onChange={(e) => void patchSettings({ language: e.target.value })} className="h-9 w-40">
              <option value="en">English</option>
              <option value="hi">हिन्दी</option>
              <option value="ta">தமிழ்</option>
              <option value="te">తెలుగు</option>
              <option value="bn">বাংলা</option>
              <option value="mr">मराठी</option>
            </Select>
          </div>
        </div>
        <p className="mt-1 text-xs text-fg-muted">The interface is in English for now. Your choice is saved and will apply once translations are available; you can already post and search in any language.</p>
      </Card>

      <Card className="p-5">
        <h2 className="font-display text-lg font-semibold">Notifications</h2>
        <p className="mt-1 text-sm text-fg-muted">Security, verification and moderation notices are always delivered.</p>
        {pushAvailable ? (
          <Switch label="Push notifications on this device" checked={pushEnabled} onChange={(v) => void togglePush(v)} />
        ) : (
          <p className="mt-3 rounded-xl bg-muted px-3 py-2 text-sm text-fg-muted">Push notifications are not enabled on this server.</p>
        )}
        <div className="divide-y divide-border">
          {NOTIFICATION_TYPES.filter((t) => NOTIFICATION_LABELS[t] && (features.stories || t !== 'STORY_REACTION')).map((type) => {
            const current = prefs[type] ?? { inApp: true, push: true, email: false };
            return (
              <Switch
                key={type}
                label={NOTIFICATION_LABELS[type]!}
                checked={current.inApp !== false}
                onChange={(v) => void patchSettings({ notificationPrefs: { ...prefs, [type]: { ...current, inApp: v, push: v && current.push } } })}
              />
            );
          })}
        </div>
      </Card>

      <Card className="p-5" >
        <h2 id="account" className="font-display text-lg font-semibold">Your data</h2>
        <p className="mt-1 text-sm text-fg-muted">Download a copy of everything you have shared on {brand.name}.</p>
        <Button variant="outline" icon={Download} className="mt-3" loading={busy === 'export'} onClick={() => void requestExport()}>
          Request data export
        </Button>
        {(exports.data ?? []).length > 0 && (
          <ul className="mt-3 divide-y divide-border text-sm">
            {exports.data!.map((row) => (
              <li key={row.id} className="flex items-center justify-between gap-3 py-2">
                <span>
                  {formatDateTime(row.requestedAt)} · <span className="text-fg-muted">{row.status.toLowerCase()}</span>
                </span>
                {row.downloadUrl && (
                  <a href={row.downloadUrl} className="font-semibold text-primary hover:underline">
                    Download
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="p-5">
        <h2 className="font-display text-lg font-semibold">Sessions</h2>
        <p className="mt-1 text-sm text-fg-muted">
          Log out here, or everywhere at once if you think someone else has access. See each device in{' '}
          <Link href="/settings/security" className="font-semibold text-primary hover:underline">
            Security
          </Link>
          .
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="outline" icon={LogOut} onClick={() => void logout()}>
            Log out
          </Button>
          <Button variant="outline" icon={MonitorSmartphone} loading={busy === 'logout-all'} onClick={() => void logoutEverywhere()}>
            Log out of all devices
          </Button>
        </div>
      </Card>

      {!me.deletionScheduledAt && (
        <Card className="p-5">
          <h2 className="font-display text-lg font-semibold">Deactivate account</h2>
          <p className="mt-1 text-sm text-fg-muted">
            Take a break. Your profile, posts and stories are hidden from everyone and you are logged out everywhere. Nothing is deleted: log in again whenever you like and
            everything comes back.
          </p>
          {me.hasPassword ? (
            <Button variant="outline" icon={PauseCircle} className="mt-3" onClick={() => setDeactivating(true)}>
              Deactivate my account
            </Button>
          ) : (
            <p className="mt-3 text-sm">
              <Link href="/settings/security" className="font-semibold text-primary hover:underline">
                Set a password
              </Link>{' '}
              first, so that you can log back in to reactivate.
            </p>
          )}
        </Card>
      )}

      <Card className="border-danger/40 p-5">
        <h2 className="font-display text-lg font-semibold text-danger">Delete account</h2>
        {me.deletionScheduledAt ? (
          <>
            <p className="mt-1 text-sm text-fg-muted">
              Your account is hidden and will be permanently erased on <strong className="text-fg">{formatDateTime(me.deletionScheduledAt)}</strong>.
            </p>
            <Button className="mt-3" onClick={() => void cancelDeletion()}>
              Cancel deletion
            </Button>
          </>
        ) : (
          <>
            <p className="mt-1 text-sm text-fg-muted">
              Your profile is hidden immediately. After a grace period your posts, messages you sent, followers and verification are permanently erased. You can cancel by logging in before then.
            </p>
            <Button variant="danger" className="mt-3" onClick={() => setDeleting(true)}>
              Delete my account
            </Button>
          </>
        )}
      </Card>

      <Dialog
        open={deactivating}
        onClose={() => setDeactivating(false)}
        title="Deactivate your account?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeactivating(false)}>
              Stay active
            </Button>
            <Button variant="danger" loading={busy === 'deactivate'} disabled={deactivatePassword.length === 0} onClick={() => void deactivate()}>
              Deactivate
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <p className="text-sm text-fg-muted">You will be logged out on every device. To come back, log in with your password.</p>
          <Field label="Your password" error={deactivateError ?? undefined}>
            {(p) => <Input {...p} type="password" autoComplete="current-password" value={deactivatePassword} onChange={(e) => setDeactivatePassword(e.target.value)} />}
          </Field>
        </div>
      </Dialog>

      <Dialog
        open={deleting}
        onClose={() => setDeleting(false)}
        title="Delete your account?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(false)}>
              Keep my account
            </Button>
            <Button variant="danger" loading={busy === 'delete'} disabled={deleteConfirm !== 'DELETE'} onClick={() => void scheduleDeletion()}>
              Schedule deletion
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {me.hasPassword && (
            <Field label="Your password">{(p) => <Input {...p} type="password" autoComplete="current-password" value={deletePassword} onChange={(e) => setDeletePassword(e.target.value)} />}</Field>
          )}
          <Field label="Type DELETE to confirm" error={deleteError ?? undefined}>
            {(p) => <Input {...p} value={deleteConfirm} onChange={(e) => setDeleteConfirm(e.target.value)} autoCapitalize="characters" />}
          </Field>
        </div>
      </Dialog>
    </>
  );
}
