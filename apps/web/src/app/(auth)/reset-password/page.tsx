'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { limits } from '@app/config/limits';
import { Button, Field, Input, PasswordInput } from '@/components/ui';
import { ApiError, api } from '@/lib/api';

function ResetForm() {
  const params = useSearchParams();
  const router = useRouter();
  const token = params.get('token');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!token) {
    return (
      <div className="text-center">
        <h1 className="font-display text-3xl font-semibold tracking-tight">Link not valid</h1>
        <p className="mt-2 text-fg-muted">This reset link is incomplete. Request a new one.</p>
        <Link href="/forgot-password" className="mt-6 inline-block font-semibold text-primary hover:underline">
          Request a new link
        </Link>
      </div>
    );
  }

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (password.length < limits.password.min) return setError(`Use at least ${limits.password.min} characters.`);
    if (password !== confirm) return setError('The two passwords do not match.');
    setBusy(true);
    try {
      await api.post('/auth/password/reset', { token, password });
      router.replace('/login?reset=1');
    } catch (err) {
      setError(err instanceof ApiError ? (err.field('password') ?? err.message) : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h1 className="font-display text-3xl font-semibold tracking-tight">Choose a new password</h1>
      <p className="mt-1.5 text-fg-muted">You will be signed out everywhere else.</p>
      <form onSubmit={submit} noValidate className="mt-6 space-y-4">
        <Field label="New password" hint={`At least ${limits.password.min} characters.`}>
          {(p) => <PasswordInput {...p} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />}
        </Field>
        <Field label="Confirm new password" error={error ?? undefined}>
          {(p) => <PasswordInput {...p} autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
        </Field>
        <Button type="submit" size="lg" className="w-full" loading={busy}>
          Change password
        </Button>
      </form>
    </>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense>
      <ResetForm />
    </Suspense>
  );
}
