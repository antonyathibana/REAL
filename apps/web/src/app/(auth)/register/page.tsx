'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { campusConfig, limits } from '@app/config/limits';
import { collegeEmailProblem, signupCompleteSchema, type CollegeSummary, type SignupCompleteInput } from '@app/types';
import { Button, Field, Input, PasswordInput } from '@/components/ui';
import { ApiError, errorMessage } from '@/lib/api';
import { applyServerErrors } from '@/lib/auth';
import { campusApi } from '@/lib/campus';
import { qk, usePublicConfig } from '@/lib/queries';

/**
 * Sign-up, in three steps:
 *
 *   1. email    the student's college email address
 *   2. code     the 6-digit code emailed to it
 *   3. details  name, username and password
 *
 * The account is created by the server at the end of step 3 and not before.
 * This page only collects input: the college is worked out by the server from
 * the confirmed address, and nothing here can choose or change it.
 */

type Step = { name: 'email' } | { name: 'code'; email: string } | { name: 'details'; email: string; college: CollegeSummary; signupToken: string };

export default function RegisterPage() {
  const [step, setStep] = useState<Step>({ name: 'email' });
  const [resendAt, setResendAt] = useState(0);
  const config = usePublicConfig();
  const closed = config.data?.registrationOpen === false;
  // The college in the campus beta, for wording only. Whether an address may
  // join is decided by the server when the code is requested.
  const pilot = config.data?.campus?.college ?? null;

  if (step.name === 'code') {
    return (
      <CodeStep
        email={step.email}
        resendAt={resendAt}
        onResent={setResendAt}
        onVerified={(signupToken, college) => setStep({ name: 'details', email: step.email, college, signupToken })}
        onChangeEmail={() => setStep({ name: 'email' })}
      />
    );
  }
  if (step.name === 'details') {
    return <DetailsStep email={step.email} college={step.college} signupToken={step.signupToken} onExpired={() => setStep({ name: 'email' })} />;
  }
  return (
    <EmailStep
      closed={closed}
      pilot={pilot}
      onSent={(email, resendInSec) => {
        setResendAt(Date.now() + resendInSec * 1000);
        setStep({ name: 'code', email });
      }}
    />
  );
}

function Progress({ current }: { current: 1 | 2 | 3 }) {
  return (
    <p className="mb-3 text-xs font-semibold uppercase tracking-[0.12em] text-fg-muted" aria-label={`Step ${current} of 3`}>
      Step {current} of 3
    </p>
  );
}

function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger">
      {message}
    </p>
  );
}

// -------------------------------------------------------------------- email --

function EmailStep({
  closed,
  pilot,
  onSent,
}: {
  closed: boolean;
  pilot: { name: string; shortName: string | null } | null;
  onSent: (email: string, resendInSec: number) => void;
}) {
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const value = email.trim().toLowerCase();
    const problem = value ? collegeEmailProblem(value) : 'Enter your college email address';
    if (problem) return setError(problem);
    setError(null);
    setBusy(true);
    try {
      const result = await campusApi.startSignup(value);
      onSent(value, result.resendInSec);
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setError(err.retryAfterSec ? `A code was sent to this address a moment ago. You can ask for another in ${err.retryAfterSec} seconds.` : err.message);
      } else {
        setError(err instanceof ApiError ? (err.field('email') ?? err.message) : errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Progress current={1} />
      <h1 className="font-display text-3xl font-semibold tracking-tight">Join REAL</h1>
      <p className="mt-1.5 text-fg-muted">
        {pilot ? `REAL is in campus beta for students of ${pilot.name}.` : 'For verified college students.'} Sign up with your college email address.
      </p>

      {closed && (
        <p role="status" className="mt-4 rounded-xl bg-primary-soft px-4 py-3 text-sm">
          New sign-ups are paused at the moment. Please check back soon.
        </p>
      )}

      <form onSubmit={submit} noValidate className="mt-6 space-y-4">
        <Field label="College email" error={error ?? undefined} hint="We’ll email you a 6-digit code to confirm it’s yours.">
          {(p) => (
            <Input
              {...p}
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="you@yourcollege.ac.in"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoFocus
            />
          )}
        </Field>
        <Button type="submit" size="lg" className="w-full" loading={busy} disabled={closed}>
          Send code
        </Button>
      </form>

      <p className="mt-5 text-sm text-fg-muted">
        Your email address is used to confirm you are a student and to sign in. It is never shown on your profile or to other students.
      </p>

      <p className="mt-5 border-t border-border pt-5 text-center text-sm text-fg-muted">
        Already have an account?{' '}
        <Link href="/login" className="font-semibold text-primary hover:underline">
          Log in
        </Link>
      </p>
    </>
  );
}

// --------------------------------------------------------------------- code --

function useCountdown(until: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until <= Date.now()) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [until]);
  return Math.max(0, Math.ceil((until - now) / 1000));
}

function CodeStep({
  email,
  resendAt,
  onResent,
  onVerified,
  onChangeEmail,
}: {
  email: string;
  resendAt: number;
  onResent: (resendAt: number) => void;
  onVerified: (signupToken: string, college: CollegeSummary) => void;
  onChangeEmail: () => void;
}) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const wait = useCountdown(resendAt);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (code.length !== 6) return setError('Enter the 6-digit code');
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const { signupToken, college } = await campusApi.verifySignup(email, code);
      onVerified(signupToken, college);
    } catch (err) {
      setError(err instanceof ApiError ? (err.field('code') ?? err.message) : errorMessage(err));
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    setError(null);
    setNotice(null);
    setResending(true);
    try {
      const result = await campusApi.startSignup(email);
      onResent(Date.now() + result.resendInSec * 1000);
      setCode('');
      setNotice('We sent a new code. The earlier one no longer works.');
    } catch (err) {
      setError(errorMessage(err));
      // Asked again too soon: wait out what the server says is left.
      if (err instanceof ApiError && err.status === 429 && err.retryAfterSec) onResent(Date.now() + err.retryAfterSec * 1000);
    } finally {
      setResending(false);
    }
  };

  return (
    <>
      <Progress current={2} />
      <h1 className="font-display text-3xl font-semibold tracking-tight">Check your email</h1>
      <p className="mt-1.5 text-fg-muted">
        Look for an email from REAL at <strong className="text-fg [overflow-wrap:anywhere]">{email}</strong>. It contains a 6-digit code — or, if that address already has an account, a link
        to log in instead.
      </p>

      <form onSubmit={submit} noValidate className="mt-6 space-y-4">
        <Field label="6-digit code" error={error ?? undefined} hint={`The code is valid for ${campusConfig.signup.codeTtlMinutes} minutes.`}>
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
        {notice && (
          <p role="status" className="rounded-xl bg-accent-soft px-4 py-3 text-sm">
            {notice}
          </p>
        )}
        <Button type="submit" size="lg" className="w-full" loading={busy} disabled={code.length !== 6}>
          Confirm
        </Button>
      </form>

      <div className="mt-5 flex items-center justify-between gap-3 text-sm">
        <button type="button" onClick={onChangeEmail} className="text-fg-muted hover:text-fg">
          Use a different email
        </button>
        <button
          type="button"
          onClick={() => void resend()}
          disabled={wait > 0 || resending}
          className="font-semibold text-primary hover:underline disabled:cursor-not-allowed disabled:text-fg-muted disabled:no-underline"
        >
          {wait > 0 ? `Resend code in ${wait}s` : 'Resend code'}
        </button>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ details --

/**
 * A starting point for the username, from the student's NAME. Never from the
 * email address: a username is public, and a college address (often a roll
 * number) is not.
 */
function suggestUsername(displayName: string): string {
  const base = displayName
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, limits.username.max);
  return base.length >= limits.username.min ? base : '';
}

function DetailsStep({ email, college, signupToken, onExpired }: { email: string; college: CollegeSummary; signupToken: string; onExpired: () => void }) {
  const router = useRouter();
  const qc = useQueryClient();
  const [formError, setFormError] = useState<string | null>(null);
  const usernameEdited = useRef(false);
  const {
    register,
    handleSubmit,
    setError,
    setValue,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<SignupCompleteInput>({
    resolver: zodResolver(signupCompleteSchema),
    defaultValues: { signupToken, displayName: '', username: '', password: '', acceptTerms: false as unknown as true },
  });

  const displayName = watch('displayName');
  useEffect(() => {
    if (!usernameEdited.current) setValue('username', suggestUsername(displayName ?? ''));
  }, [displayName, setValue]);

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      const { user } = await campusApi.completeSignup(values);
      qc.clear();
      qc.setQueryData(qk.me, user);
      // A new student has not chosen a department yet.
      router.replace('/onboarding');
      router.refresh();
    } catch (err) {
      const message = applyServerErrors(err, setError, ['displayName', 'username', 'password', 'acceptTerms'] as const);
      setFormError(message);
    }
  });

  const username = register('username');

  return (
    <>
      <Progress current={3} />
      <h1 className="font-display text-3xl font-semibold tracking-tight">Create your account</h1>
      <p className="mt-1.5 text-fg-muted">
        <span className="[overflow-wrap:anywhere]">{email}</span> is confirmed. You’re joining <strong className="text-fg">{college.name}</strong>.
      </p>

      <form onSubmit={onSubmit} noValidate className="mt-6 space-y-4">
        <Field label="Full name" error={errors.displayName?.message}>
          {(p) => <Input {...p} autoComplete="name" placeholder="Your name" autoFocus {...register('displayName')} />}
        </Field>

        <Field label="Username" error={errors.username?.message} hint="Shown on your profile. Lowercase letters, numbers and underscores.">
          {(p) => (
            <Input
              {...p}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              {...username}
              onChange={(e) => {
                usernameEdited.current = true;
                void username.onChange(e);
              }}
            />
          )}
        </Field>

        <Field label="Password" error={errors.password?.message} hint={`At least ${limits.password.min} characters.`}>
          {(p) => <PasswordInput {...p} autoComplete="new-password" {...register('password')} />}
        </Field>

        <div>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-0.5 size-4 accent-(--primary)" {...register('acceptTerms')} />
            <span className="text-fg-muted">
              I agree to the{' '}
              <Link href="/terms" target="_blank" className="font-semibold text-primary hover:underline">
                Terms
              </Link>{' '}
              and{' '}
              <Link href="/privacy" target="_blank" className="font-semibold text-primary hover:underline">
                Privacy Policy
              </Link>
              .
            </span>
          </label>
          {errors.acceptTerms && (
            <p role="alert" className="mt-1.5 text-sm text-danger">
              {errors.acceptTerms.message}
            </p>
          )}
        </div>

        <FormError message={formError} />

        <Button type="submit" size="lg" className="w-full" loading={isSubmitting}>
          Create account
        </Button>
      </form>

      <p className="mt-5 text-center text-sm text-fg-muted">
        Not you?{' '}
        <button type="button" onClick={onExpired} className="font-semibold text-primary hover:underline">
          Start again
        </button>
      </p>
    </>
  );
}
