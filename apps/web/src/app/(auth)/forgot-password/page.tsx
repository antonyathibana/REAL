'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { MailCheck } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { forgotPasswordSchema } from '@app/types';
import { Button, Field, Input } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

type Form = z.input<typeof forgotPasswordSchema>;

export default function ForgotPasswordPage() {
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Form>({ resolver: zodResolver(forgotPasswordSchema), defaultValues: { email: '' } });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      await api.post('/auth/password/forgot', values);
      setSentTo(values.email);
    } catch (err) {
      setFormError(errorMessage(err));
    }
  });

  if (sentTo) {
    return (
      <div className="text-center">
        <MailCheck className="mx-auto size-12 text-accent" aria-hidden />
        <h1 className="mt-4 font-display text-3xl font-semibold tracking-tight">Check your inbox</h1>
        <p className="mt-2 text-fg-muted">
          If an account exists for <strong className="text-fg">{sentTo}</strong>, we have sent a link to reset the password. It is valid for one hour.
        </p>
        <Link href="/login" className="mt-6 inline-block font-semibold text-primary hover:underline">
          Back to log in
        </Link>
      </div>
    );
  }

  return (
    <>
      <h1 className="font-display text-3xl font-semibold tracking-tight">Reset your password</h1>
      <p className="mt-1.5 text-fg-muted">Enter the email on your account and we will send you a reset link.</p>
      <form onSubmit={onSubmit} noValidate className="mt-6 space-y-4">
        <Field label="Email address" error={errors.email?.message}>
          {(p) => <Input {...p} type="email" autoComplete="email" autoFocus {...register('email')} />}
        </Field>
        {formError && (
          <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger">
            {formError}
          </p>
        )}
        <Button type="submit" size="lg" className="w-full" loading={isSubmitting}>
          Send reset link
        </Button>
      </form>
      <p className="mt-6 text-center text-sm text-fg-muted">
        <Link href="/login" className="font-semibold text-primary hover:underline">
          Back to log in
        </Link>
        <span className="mx-2" aria-hidden>
          ·
        </span>
        <Link href="/recover" className="hover:text-fg">
          Use a recovery code instead
        </Link>
      </p>
    </>
  );
}
