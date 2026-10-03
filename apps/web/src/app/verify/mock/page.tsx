'use client';

import { useQuery } from '@tanstack/react-query';
import { FlaskConical } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { Button, Spinner, cn } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

/**
 * ============================================================================
 *  DEVELOPMENT ONLY — mock verification provider page
 * ============================================================================
 * Stands in for a real provider's hosted flow so the verification journey can
 * be tested end to end. It collects NO identity information: the tester picks
 * one of three fictional personas and an outcome. The API endpoints behind it
 * do not exist in production.
 */

const PERSONAS = [
  { id: 'persona-a', label: 'Test Persona A' },
  { id: 'persona-b', label: 'Test Persona B' },
  { id: 'persona-c', label: 'Test Persona C' },
] as const;

function MockFlow() {
  const session = useSearchParams().get('session');
  const [persona, setPersona] = useState<(typeof PERSONAS)[number]['id']>('persona-a');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const info = useQuery({
    queryKey: ['mock-session', session],
    queryFn: () => api.get<{ completed: boolean }>(`/verification/mock/${session}`),
    enabled: Boolean(session),
    retry: false,
  });

  const complete = async (outcome: 'approve' | 'reject' | 'cancel') => {
    setBusy(outcome);
    setError(null);
    try {
      const { returnUrl } = await api.post<{ returnUrl: string }>(`/verification/mock/${session}/complete`, { outcome, persona });
      // Only ever follow a return URL on this same site.
      const target = new URL(returnUrl, window.location.origin);
      if (target.origin !== window.location.origin) throw new Error('Unexpected return address.');
      window.location.assign(target.pathname + target.search);
    } catch (err) {
      setError(err instanceof Error && !('status' in err) ? err.message : errorMessage(err));
      setBusy(null);
    }
  };

  return (
    <div className="flex min-h-dvh items-center justify-center bg-[#fff8e1] p-4 text-[#1b1a17]">
      <main id="main" className="w-full max-w-lg overflow-hidden rounded-3xl border-2 border-dashed border-[#b26a00] bg-white shadow-pop">
        <div className="flex items-center gap-3 bg-[#b26a00] px-6 py-4 text-white">
          <FlaskConical className="size-6 shrink-0" aria-hidden />
          <div>
            <p className="text-xs font-bold uppercase tracking-widest">Development only</p>
            <h1 className="text-lg font-semibold">Mock verification provider</h1>
          </div>
        </div>
        <div className="space-y-5 p-6">
          <p className="text-sm leading-relaxed text-[#6b665d]">
            This page simulates a verification partner. It performs <strong className="text-[#1b1a17]">no real identity check</strong> and is not connected to UIDAI, Aadhaar or any
            KYC service. Do not enter real personal information anywhere on it.
          </p>

          {!session ? (
            <p role="alert" className="rounded-xl bg-[#fdecea] p-4 text-sm text-[#c62828]">
              No verification session was supplied.
            </p>
          ) : info.isLoading ? (
            <Spinner className="w-full py-6" />
          ) : info.isError ? (
            <p role="alert" className="rounded-xl bg-[#fdecea] p-4 text-sm text-[#c62828]">
              {errorMessage(info.error)}
            </p>
          ) : (
            <>
              <fieldset>
                <legend className="text-sm font-semibold">Which fictional person is verifying?</legend>
                <p className="mt-0.5 text-xs text-[#6b665d]">Approving the same persona from two accounts demonstrates the one-person-one-account rule.</p>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  {PERSONAS.map((p) => (
                    <label
                      key={p.id}
                      className={cn(
                        'cursor-pointer rounded-xl border-2 px-2 py-2.5 text-center text-sm font-medium transition-colors',
                        persona === p.id ? 'border-[#b26a00] bg-[#fff3d6]' : 'border-[#e7e3dc] hover:bg-[#f4f2ee]',
                      )}
                    >
                      <input type="radio" name="persona" value={p.id} checked={persona === p.id} onChange={() => setPersona(p.id)} className="sr-only" />
                      {p.label}
                    </label>
                  ))}
                </div>
              </fieldset>

              {error && (
                <p role="alert" className="rounded-xl bg-[#fdecea] p-3 text-sm text-[#c62828]">
                  {error}
                </p>
              )}

              <div className="grid gap-2">
                <Button onClick={() => void complete('approve')} loading={busy === 'approve'} disabled={busy !== null} style={{ backgroundColor: '#2e7d32' }}>
                  Simulate: verification approved
                </Button>
                <Button variant="danger" onClick={() => void complete('reject')} loading={busy === 'reject'} disabled={busy !== null}>
                  Simulate: verification rejected
                </Button>
                <Button variant="outline" onClick={() => void complete('cancel')} loading={busy === 'cancel'} disabled={busy !== null} className="border-[#e7e3dc] bg-white text-[#1b1a17]">
                  Simulate: user cancelled
                </Button>
              </div>
            </>
          )}
          <p className="text-center text-xs text-[#6b665d]">
            <Link href="/settings/verification" className="underline">
              Back to settings
            </Link>
          </p>
        </div>
      </main>
    </div>
  );
}

export default function MockVerificationPage() {
  return (
    <Suspense>
      <MockFlow />
    </Suspense>
  );
}
