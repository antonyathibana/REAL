'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { limits } from '@app/config/limits';
import { REPORT_REASONS, REPORT_REASON_LABELS, type ReportReason } from '@app/types';
import { ApiError, api, errorMessage } from '@/lib/api';
import { toast, useUi } from '@/stores/ui';
import { Composer } from './post/composer';
import { Button, Dialog, Textarea, cn } from './ui';

/** The "new post" modal, opened from the navigation or a quote action. */
export function ComposerModal() {
  const { open, quote } = useUi((s) => s.composer);
  const close = useUi((s) => s.closeComposer);
  const router = useRouter();
  return (
    <Dialog open={open} onClose={close} title={quote ? 'Quote post' : 'New post'} size="lg">
      {open && (
        <Composer
          key={quote?.id ?? 'new'}
          quote={quote}
          compact
          autoFocus
          onDone={(post) => {
            close();
            if (post.status !== 'ACTIVE') router.push(`/post/${post.id}`);
          }}
        />
      )}
    </Dialog>
  );
}

/** Report flow: pick a reason, optionally add detail, submit to moderation. */
export function ReportDialog() {
  const target = useUi((s) => s.reportTarget);
  const close = useUi((s) => s.closeReport);
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setReason(null);
    setDetails('');
    setError(null);
    close();
  };

  const submit = async () => {
    if (!target || !reason) return;
    setBusy(true);
    setError(null);
    try {
      await api.post('/reports', { targetType: target.targetType, targetId: target.targetId, reason, details: details.trim() || undefined });
      toast.success('Thanks. Our moderators will review this.');
      reset();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        toast.info('You have already reported this.');
        reset();
      } else {
        setError(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={target !== null}
      onClose={reset}
      title={`Report ${target?.label ?? ''}`}
      footer={
        <>
          <Button variant="ghost" onClick={reset}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={!reason} loading={busy}>
            Submit report
          </Button>
        </>
      }
    >
      <fieldset>
        <legend className="mb-3 text-sm text-fg-muted">What is wrong? Your report is confidential — the person will not know who reported them.</legend>
        <div className="grid gap-1.5 sm:grid-cols-2">
          {REPORT_REASONS.map((value) => (
            <label
              key={value}
              className={cn(
                'flex cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2.5 text-sm font-medium transition-colors',
                reason === value ? 'border-primary bg-primary-soft text-primary' : 'border-border hover:bg-muted',
              )}
            >
              <input type="radio" name="report-reason" value={value} checked={reason === value} onChange={() => setReason(value)} className="size-4 accent-(--primary)" />
              {REPORT_REASON_LABELS[value]}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="mt-4 block text-sm font-medium" htmlFor="report-details">
        Anything else we should know? <span className="font-normal text-fg-muted">(optional)</span>
      </label>
      <Textarea id="report-details" value={details} onChange={(e) => setDetails(e.target.value)} maxLength={limits.report.detailsMax} className="mt-1.5" rows={3} />
      {error && (
        <p role="alert" className="mt-3 text-sm text-danger">
          {error}
        </p>
      )}
    </Dialog>
  );
}
