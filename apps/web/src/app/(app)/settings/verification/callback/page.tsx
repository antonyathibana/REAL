'use client';

import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, BadgeCheck, Clock, XCircle } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import type { VerificationOverview } from '@app/types';
import { Card, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { qk } from '@/lib/queries';

/**
 * Where the provider sends the user back to. This page reports nothing to the
 * server about the outcome; it only tells the server "this attempt is back",
 * and the server fetches the real result from the provider itself.
 */
function CallbackContent() {
  const params = useSearchParams();
  const qc = useQueryClient();
  const attemptId = params.get('attempt');
  const state = params.get('state');
  const [result, setResult] = useState<VerificationOverview | null>(null);
  const [error, setError] = useState<string | null>(attemptId && state ? null : 'This verification link is incomplete.');
  const called = useRef(false);

  useEffect(() => {
    if (!attemptId || !state || called.current) return;
    called.current = true;
    api
      .post<VerificationOverview>('/verification/identity/callback', { attemptId, state })
      .then((overview) => {
        setResult(overview);
        qc.setQueryData(qk.verification, overview);
        void qc.invalidateQueries({ queryKey: qk.me });
      })
      .catch((err: unknown) => setError(errorMessage(err)));
  }, [attemptId, state, qc]);

  if (error) {
    return (
      <Card className="p-8 text-center">
        <AlertTriangle className="mx-auto size-12 text-warning" aria-hidden />
        <h2 className="mt-4 font-display text-2xl font-semibold">We could not confirm the result</h2>
        <p role="alert" className="mt-2 text-fg-muted">
          {error}
        </p>
        <Link href="/settings/verification" className="mt-5 inline-block font-semibold text-primary hover:underline">
          Back to verification
        </Link>
      </Card>
    );
  }

  if (!result) {
    return (
      <Card className="flex flex-col items-center p-10 text-center">
        <Spinner />
        <p className="mt-4 text-fg-muted">Confirming your verification with our partner…</p>
      </Card>
    );
  }

  const { status, message } = result.identity;
  const view =
    status === 'VERIFIED'
      ? { icon: BadgeCheck, tone: 'text-accent', title: 'Identity verified' }
      : status === 'PENDING'
        ? { icon: Clock, tone: 'text-primary', title: 'Verification in progress' }
        : { icon: XCircle, tone: 'text-danger', title: 'Verification not completed' };

  return (
    <Card className="p-8 text-center" >
      <view.icon className={`mx-auto size-14 ${view.tone}`} aria-hidden />
      <h2 className="mt-4 font-display text-2xl font-semibold">{view.title}</h2>
      <p className="mx-auto mt-2 max-w-md text-fg-muted" role="status">
        {message}
      </p>
      {status === 'VERIFIED' && <p className="mt-4 inline-flex rounded-full bg-accent-soft px-4 py-1.5 text-sm font-semibold text-accent">Verified Identity ✓ now shows on your profile</p>}
      <div className="mt-6">
        <Link href="/settings/verification" className="inline-flex h-10 items-center rounded-full bg-primary px-5 text-sm font-semibold text-white hover:bg-primary-hover">
          {status === 'VERIFIED' ? 'Done' : 'Back to verification'}
        </Link>
      </div>
    </Card>
  );
}

export default function VerificationCallbackPage() {
  return (
    <Suspense>
      <CallbackContent />
    </Suspense>
  );
}
