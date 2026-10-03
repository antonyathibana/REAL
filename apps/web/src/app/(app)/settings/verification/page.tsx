'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, BadgeCheck, Building2, CheckCircle2, CircleSlash, Clock, FlaskConical, Mail, RefreshCw, ShieldCheck, Smartphone, Sparkles, XCircle, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { brand } from '@app/config/brand';
import type { VerificationOverview, VerificationStartResult, VerificationStatus, VerificationTrackView } from '@app/types';
import { Button, Card, Dialog, ErrorState, Pill, Skeleton, Textarea } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { qk, usePublicConfig } from '@/lib/queries';
import { toast } from '@/stores/ui';

const STATUS: Record<VerificationStatus, { label: string; tone: 'neutral' | 'primary' | 'accent' | 'danger' | 'warning'; icon: LucideIcon }> = {
  NOT_STARTED: { label: 'Not started', tone: 'neutral', icon: ShieldCheck },
  PENDING: { label: 'In progress', tone: 'primary', icon: Clock },
  VERIFIED: { label: 'Verified', tone: 'accent', icon: CheckCircle2 },
  FAILED: { label: 'Not verified', tone: 'danger', icon: XCircle },
  EXPIRED: { label: 'Expired', tone: 'warning', icon: AlertTriangle },
  RETRY_REQUIRED: { label: 'Try again', tone: 'warning', icon: RefreshCw },
};

function StatusPill({ status }: { status: VerificationStatus }) {
  const { label, tone, icon: Icon } = STATUS[status];
  return (
    <Pill tone={tone}>
      <Icon className="size-3.5" aria-hidden /> {label}
    </Pill>
  );
}

function ContactRow({ icon: Icon, label, value, verified }: { icon: LucideIcon; label: string; value: string | null; verified: boolean }) {
  return (
    <li className="flex items-center gap-3 py-2.5">
      <Icon className="size-5 shrink-0 text-fg-muted" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-sm text-fg-muted">{label}</p>
        <p className="truncate font-medium">{value ?? 'Not added'}</p>
      </div>
      {value ? (
        verified ? (
          <Pill tone="accent">Confirmed</Pill>
        ) : (
          <Link href="/verify" className="text-sm font-semibold text-primary hover:underline">
            Confirm
          </Link>
        )
      ) : null}
    </li>
  );
}

/** Consent screen: explicit and informed, before anything goes to the provider. */
function ConsentDialog({ open, onClose, overview }: { open: boolean; onClose: () => void; overview: VerificationOverview }) {
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);

  const start = async () => {
    setBusy(true);
    try {
      const result = await api.post<VerificationStartResult>('/verification/identity/start', { consent: true, consentVersion: overview.consentVersion });
      // Hand over to the provider's own flow.
      window.location.assign(result.redirectUrl);
    } catch (err) {
      toast.error(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Before you verify"
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Not now
          </Button>
          <Button onClick={() => void start()} disabled={!agreed} loading={busy}>
            Continue to verification
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-[15px] leading-relaxed">
        <p>
          You are about to verify your identity with our verification partner. You will complete the check on <strong>their</strong> secure page, not on {brand.name}.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-border p-3.5">
            <h3 className="font-semibold text-success">What {brand.name} keeps</h3>
            <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm text-fg-muted">
              <li>Whether verification succeeded, and when</li>
              <li>The partner’s reference for the check</li>
              <li>An anonymous fingerprint, so one person cannot verify several personal accounts</li>
            </ul>
          </div>
          <div className="rounded-xl border border-border p-3.5">
            <h3 className="font-semibold text-danger">What {brand.name} never receives or stores</h3>
            <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm text-fg-muted">
              <li>Your Aadhaar number or any ID number</li>
              <li>One-time passwords</li>
              <li>ID documents, photos or biometrics</li>
            </ul>
          </div>
        </div>
        <p className="text-sm text-fg-muted">
          Other people only ever see a “Verified Identity” badge. Verification is optional; you can keep using {brand.name} without it, and you can withdraw by deleting your
          account. See our <Link href="/privacy" target="_blank" className="font-semibold text-primary hover:underline">Privacy Policy</Link>.
        </p>
        <label className="flex items-start gap-3 rounded-xl bg-muted p-3.5">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5 size-4 accent-(--primary)" />
          <span className="text-sm">I consent to verifying my identity through the verification partner for the purpose of showing a Verified Identity badge on my profile.</span>
        </label>
      </div>
    </Dialog>
  );
}

function ApplicationCard({
  track,
  icon: Icon,
  title,
  description,
  endpoint,
}: {
  track: VerificationTrackView;
  icon: LucideIcon;
  title: string;
  description: string;
  endpoint: string;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const apply = async () => {
    setBusy(true);
    try {
      qc.setQueryData(qk.verification, await api.post<VerificationOverview>(endpoint, { note: note.trim() || undefined }));
      setOpen(false);
      toast.success('Application submitted. Our team will review it.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary-soft text-primary">
            <Icon className="size-5" aria-hidden />
          </span>
          <div>
            <h2 className="font-display text-lg font-semibold">{title}</h2>
            <p className="text-sm text-fg-muted">{description}</p>
          </div>
        </div>
        <StatusPill status={track.status} />
      </div>
      <p className="mt-3 text-sm">{track.message}</p>
      {track.canStart && (
        <Button variant="outline" className="mt-3" onClick={() => setOpen(true)}>
          {track.status === 'NOT_STARTED' ? 'Apply' : 'Apply again'}
        </Button>
      )}
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={`Apply for ${title.toLowerCase()}`}
        footer={
          <Button onClick={() => void apply()} loading={busy}>
            Submit application
          </Button>
        }
      >
        <p className="text-sm text-fg-muted">Tell the review team anything that helps confirm who you are, such as your official website or where your work is published. Do not include ID numbers or documents here.</p>
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={4} className="mt-3" aria-label="Note for the review team" />
      </Dialog>
    </Card>
  );
}

export default function VerificationSettingsPage() {
  const config = usePublicConfig();
  const overview = useQuery({ queryKey: qk.verification, queryFn: () => api.get<VerificationOverview>('/verification') });
  const [consenting, setConsenting] = useState(false);

  if (overview.isLoading) {
    return (
      <>
        <Skeleton className="h-40 w-full rounded-2xl" />
        <Skeleton className="h-48 w-full rounded-2xl" />
      </>
    );
  }
  if (overview.isError || !overview.data) return <ErrorState message={errorMessage(overview.error)} onRetry={() => void overview.refetch()} />;

  const data = overview.data;
  const identity = data.identity;
  const phoneAvailable = config.data?.features.phone !== false;

  return (
    <>
      {data.provider.developmentOnly && (
        <div role="note" className="flex items-start gap-3 rounded-2xl border border-warning/50 bg-primary-soft p-4 text-sm">
          <FlaskConical className="mt-0.5 size-5 shrink-0 text-warning" aria-hidden />
          <p>
            <strong>DEVELOPMENT ONLY.</strong> This server uses a mock verification provider. It performs no real identity check and must never be used in production.
          </p>
        </div>
      )}

      <Card className="p-5">
        <h2 className="font-display text-lg font-semibold">Contact details</h2>
        <p className="mt-1 text-sm text-fg-muted">Confirming your email or mobile number unlocks posting and messaging. It is not the same as verifying your identity.</p>
        <ul className="mt-2 divide-y divide-border">
          <ContactRow icon={Mail} label="Email address" value={data.contact.email} verified={data.contact.emailVerified} />
          {(phoneAvailable || data.contact.phone) && (
            <ContactRow icon={Smartphone} label="Mobile number" value={data.contact.phone} verified={data.contact.phoneVerified} />
          )}
        </ul>
      </Card>

      <Card className="overflow-hidden">
        <div className="bg-accent-soft p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <span className="inline-flex size-12 shrink-0 items-center justify-center rounded-2xl bg-accent text-white">
                <BadgeCheck className="size-7" aria-hidden />
              </span>
              <div>
                <h2 className="font-display text-xl font-semibold">Identity verification</h2>
                <p className="text-sm text-fg-muted">Show people you are real with the Verified Identity badge.</p>
              </div>
            </div>
            <StatusPill status={identity.status} />
          </div>
        </div>
        {!data.provider.available && identity.status !== 'VERIFIED' ? (
          <div className="p-5">
            <p className="flex items-center gap-2 font-medium">
              <CircleSlash className="size-4.5 shrink-0 text-fg-muted" aria-hidden />
              Identity verification is not available yet
            </p>
            <p className="mt-1 text-sm text-fg-muted">
              {brand.name} has not connected an identity verification partner on this site, so the Verified Identity badge cannot be issued here at the moment. Nothing is
              required from you, and your account works normally without it.
            </p>
          </div>
        ) : (
        <div className="p-5" aria-live="polite">
          <p className="font-medium">{identity.message}</p>
          {identity.status === 'VERIFIED' && (
            <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
              {identity.verifiedAt && (
                <div>
                  <dt className="text-fg-muted">Verified on</dt>
                  <dd className="font-medium">{formatDate(identity.verifiedAt)}</dd>
                </div>
              )}
              {identity.expiresAt && (
                <div>
                  <dt className="text-fg-muted">Valid until</dt>
                  <dd className="font-medium">{formatDate(identity.expiresAt)}</dd>
                </div>
              )}
            </dl>
          )}
          {identity.status === 'PENDING' && (
            <Button variant="outline" className="mt-3" icon={RefreshCw} onClick={() => void overview.refetch()} loading={overview.isRefetching}>
              Check status
            </Button>
          )}
          {identity.canStart && (
            <Button className="mt-4" onClick={() => setConsenting(true)}>
              {identity.status === 'NOT_STARTED' ? 'Start verification' : 'Try again'}
            </Button>
          )}
          {!identity.canStart && identity.status === 'NOT_STARTED' && data.provider.available && (
            <Link href="/verify" className="mt-3 inline-block text-sm font-semibold text-primary hover:underline">
              Confirm your contact details first →
            </Link>
          )}
          <ol className="mt-5 grid gap-3 border-t border-border pt-4 text-sm text-fg-muted sm:grid-cols-3">
            <li>
              <strong className="block text-fg">1. Consent</strong>You review and agree to what is shared.
            </li>
            <li>
              <strong className="block text-fg">2. Verify with our partner</strong>On their secure page — your ID details never reach us.
            </li>
            <li>
              <strong className="block text-fg">3. Get your badge</strong>We store only the result.
            </li>
          </ol>
        </div>
        )}
      </Card>

      <ApplicationCard
        track={data.business}
        icon={Building2}
        title="Official / business verification"
        description="For businesses and organisations. Reviewed by our team."
        endpoint="/verification/business/apply"
      />
      <ApplicationCard
        track={data.creator}
        icon={Sparkles}
        title="Creator verification"
        description="For established creators. Reviewed by our team."
        endpoint="/verification/creator/apply"
      />

      <ConsentDialog open={consenting} onClose={() => setConsenting(false)} overview={data} />
    </>
  );
}
