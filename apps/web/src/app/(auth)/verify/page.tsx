'use client';

import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, MailCheck, Smartphone } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, Field, Input, Spinner } from '@/components/ui';
import { ApiError, api, errorMessage } from '@/lib/api';
import { useAuthActions } from '@/lib/auth';
import { qk, useMe } from '@/lib/queries';
import { toast } from '@/stores/ui';

/**
 * Confirming a contact on an existing account, with a 6-digit code: a college
 * email address that was changed in Settings, or a mobile number.
 *
 * A new student never sees this page: their address is confirmed during
 * sign-up, before the account exists.
 */
export default function VerifyPage() {
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const { logout } = useAuthActions();

  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [resending, setResending] = useState(false);

  const user = me.data;

  if (me.isLoading) return <Spinner className="w-full py-10" />;

  if (!user) {
    return (
      <div className="text-center">
        <h1 className="font-display text-3xl font-semibold tracking-tight">Verify your account</h1>
        <p className="mt-2 text-fg-muted">Log in to confirm your email address.</p>
        <Link href="/login?next=/verify" className="mt-6 inline-flex h-12 w-full items-center justify-center rounded-full bg-primary font-semibold text-white hover:bg-primary-hover">
          Log in
        </Link>
      </div>
    );
  }

  if (user.contactVerified) {
    return (
      <div className="flex flex-col items-center py-4 text-center">
        <CheckCircle2 className="size-14 text-success" aria-hidden />
        <h1 className="mt-4 font-display text-3xl font-semibold tracking-tight">You’re verified</h1>
        <p className="mt-2 text-fg-muted">Your email address is confirmed. You can post, follow and message.</p>
        <Button size="lg" className="mt-6 w-full" onClick={() => router.replace('/home')}>
          Go to your campus
        </Button>
      </div>
    );
  }

  const usesPhone = Boolean(user.phone) && !user.email;
  const channel = usesPhone ? 'phone' : 'email';

  const resend = async () => {
    setCodeError(null);
    setResending(true);
    try {
      await api.post(`/auth/${channel}/resend`);
      setCode('');
      toast.success('We sent a new code.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setResending(false);
    }
  };

  const submitCode = async (event: React.FormEvent) => {
    event.preventDefault();
    setCodeError(null);
    setVerifying(true);
    try {
      await api.post(`/auth/${channel}/verify`, { code });
      await qc.invalidateQueries({ queryKey: qk.me });
      toast.success(usesPhone ? 'Mobile number verified.' : 'Email address verified.');
      router.replace('/home');
    } catch (err) {
      setCodeError(err instanceof ApiError ? (err.field('code') ?? err.message) : errorMessage(err));
      setCode('');
    } finally {
      setVerifying(false);
    }
  };

  return (
    <>
      <span className="inline-flex size-12 items-center justify-center rounded-2xl bg-primary-soft text-primary">
        {usesPhone ? <Smartphone className="size-6" aria-hidden /> : <MailCheck className="size-6" aria-hidden />}
      </span>
      <h1 className="mt-4 font-display text-3xl font-semibold tracking-tight">{usesPhone ? 'Enter your code' : 'Confirm your email'}</h1>
      <p className="mt-2 text-fg-muted">
        Enter the 6-digit code we sent to <strong className="text-fg [overflow-wrap:anywhere]">{usesPhone ? user.phone : user.email}</strong>. If you don’t have one, send a new code below.
      </p>

      <form onSubmit={submitCode} className="mt-6 space-y-4" noValidate>
        <Field label="6-digit code" error={codeError ?? undefined}>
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
        <Button type="submit" size="lg" className="w-full" loading={verifying} disabled={code.length !== 6}>
          Confirm
        </Button>
      </form>

      <div className="mt-4 flex flex-col gap-2">
        <Button variant="outline" onClick={() => void resend()} loading={resending}>
          Send a new code
        </Button>
        <Button variant="ghost" onClick={() => router.replace('/home')}>
          I’ll do this later
        </Button>
      </div>
      <p className="mt-6 border-t border-border pt-5 text-center text-sm text-fg-muted">
        Wrong account?{' '}
        <button type="button" onClick={() => void logout()} className="font-semibold text-primary hover:underline">
          Log out
        </button>
      </p>
    </>
  );
}
