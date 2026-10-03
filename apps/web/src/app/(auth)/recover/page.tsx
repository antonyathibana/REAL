'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { limits } from '@app/config/limits';
import { Button, Field, Input, PasswordInput } from '@/components/ui';
import { ApiError, api, errorMessage } from '@/lib/api';

/**
 * Account recovery for people who cannot use the emailed reset link: a
 * one-time code goes to the verified contacts on the account (SMS and email).
 */
export default function RecoverPage() {
  const router = useRouter();
  const [step, setStep] = useState<'identify' | 'code'>('identify');
  const [identifier, setIdentifier] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const start = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!identifier.trim()) return setError('Enter your college email.');
    setError(null);
    setBusy(true);
    try {
      await api.post('/auth/recovery/start', { identifier });
      setStep('code');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const complete = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (password.length < limits.password.min) return setError(`Use at least ${limits.password.min} characters for the new password.`);
    setBusy(true);
    try {
      await api.post('/auth/recovery/complete', { identifier, code, password });
      router.replace('/login?reset=1');
    } catch (err) {
      setError(err instanceof ApiError ? (err.field('code') ?? err.field('password') ?? err.message) : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  if (step === 'identify') {
    return (
      <>
        <h1 className="font-display text-3xl font-semibold tracking-tight">Recover your account</h1>
        <p className="mt-1.5 text-fg-muted">We will send a one-time code to the verified contacts on your account.</p>
        <form onSubmit={start} noValidate className="mt-6 space-y-4">
          <Field label="College email" error={error ?? undefined}>
            {(p) => (
              <Input
                {...p}
                type="email"
                inputMode="email"
                autoComplete="email"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                autoCapitalize="none"
                spellCheck={false}
                placeholder="student@college.edu"
                autoFocus
              />
            )}
          </Field>
          <Button type="submit" size="lg" className="w-full" loading={busy}>
            Send recovery code
          </Button>
        </form>
        <p className="mt-6 text-center text-sm">
          <Link href="/login" className="font-semibold text-primary hover:underline">
            Back to log in
          </Link>
        </p>
      </>
    );
  }

  return (
    <>
      <h1 className="font-display text-3xl font-semibold tracking-tight">Enter your code</h1>
      <p className="mt-1.5 text-fg-muted">If an account matched, a 6-digit code is on its way. It is valid for 15 minutes.</p>
      <form onSubmit={complete} noValidate className="mt-6 space-y-4">
        <Field label="Recovery code">
          {(p) => (
            <Input
              {...p}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="000000"
              className="text-center text-xl tracking-[0.5em]"
              autoFocus
            />
          )}
        </Field>
        <Field label="New password" error={error ?? undefined} hint={`At least ${limits.password.min} characters.`}>
          {(p) => <PasswordInput {...p} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
        </Field>
        <Button type="submit" size="lg" className="w-full" loading={busy} disabled={code.length !== 6}>
          Reset password
        </Button>
      </form>
      <button type="button" onClick={() => setStep('identify')} className="mt-5 w-full text-center text-sm font-semibold text-primary hover:underline">
        Use a different account
      </button>
    </>
  );
}
