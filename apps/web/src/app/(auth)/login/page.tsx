'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { useForm } from 'react-hook-form';
import { emailSchema, loginSchema, type LoginInput, type MeView } from '@app/types';
import { Button, Field, Input, PasswordInput } from '@/components/ui';
import { api } from '@/lib/api';
import { applyServerErrors, useAuthActions } from '@/lib/auth';

/**
 * Sign-in is by college email only. The API still accepts a phone number or a
 * username as the identifier, so the narrower rule lives here rather than in
 * the shared schema — other clients are unaffected.
 */
const collegeEmailLoginSchema = loginSchema.extend({ identifier: emailSchema });

function LoginForm() {
  const params = useSearchParams();
  const { signedIn } = useAuthActions();
  const [formError, setFormError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<LoginInput>({ resolver: zodResolver(collegeEmailLoginSchema), defaultValues: { identifier: '', password: '' } });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      const { user } = await api.post<{ user: MeView }>('/auth/login', values);
      signedIn(user, params.get('next'));
    } catch (err) {
      setFormError(applyServerErrors(err, setError, ['identifier', 'password'] as const));
    }
  });

  return (
    <>
      <h1 className="font-display text-3xl font-semibold tracking-tight">Log in to REAL</h1>
      <p className="mt-1.5 text-fg-muted">Use your college account to continue.</p>

      {params.get('reason') === 'signed-out' && (
        <p role="status" className="mt-4 rounded-xl bg-primary-soft px-4 py-3 text-sm">
          You were signed out. Please log in again.
        </p>
      )}
      {params.get('deactivated') === '1' && (
        <p role="status" className="mt-4 rounded-xl bg-accent-soft px-4 py-3 text-sm">
          Your account is deactivated and hidden. Log in whenever you want to reactivate it.
        </p>
      )}
      {params.get('reset') === '1' && (
        <p role="status" className="mt-4 rounded-xl bg-accent-soft px-4 py-3 text-sm">
          Your password was changed. Log in with the new one.
        </p>
      )}

      <form onSubmit={onSubmit} noValidate className="mt-6 space-y-4">
        <Field label="College email" error={errors.identifier?.message}>
          {(p) => (
            <Input
              {...p}
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="student@college.edu"
              autoFocus
              {...register('identifier')}
            />
          )}
        </Field>
        <Field label="Password" error={errors.password?.message}>
          {(p) => <PasswordInput {...p} autoComplete="current-password" {...register('password')} />}
        </Field>
        {formError && (
          <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger">
            {formError}
          </p>
        )}
        <Button type="submit" size="lg" className="w-full" loading={isSubmitting}>
          Log in
        </Button>
      </form>

      <div className="mt-5 flex items-center justify-between text-sm">
        <Link href="/forgot-password" className="font-semibold text-primary hover:underline">
          Forgot password?
        </Link>
        <Link href="/recover" className="text-fg-muted hover:text-fg">
          Can’t access your email?
        </Link>
      </div>
      <p className="mt-6 border-t border-border pt-5 text-center text-sm text-fg-muted">
        New here?{' '}
        <Link href="/register" className="font-semibold text-primary hover:underline">
          Create an account
        </Link>
      </p>
    </>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
