'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertOctagon, Bot, Flag } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import {
  ENFORCEMENT_ACTIONS,
  REPORT_REASON_LABELS,
  RULE_ACTIONS,
  RULE_TARGETS,
  RULE_TYPES,
  type EnforcementAction,
  type ModerationActionView,
  type ModerationCaseView,
  type ModerationRuleView,
  type RuleAction,
  type RuleType,
} from '@app/types';
import { Button, Card, Dialog, ErrorState, Field, Input, Pill, Select, Skeleton, Spinner, Switch, Tabs, Textarea, cn } from '@/components/ui';
import { ApiError, api, errorMessage } from '@/lib/api';
import { formatDateTime, timeAgo } from '@/lib/format';
import { qk, useInfiniteList } from '@/lib/queries';
import { confirmDialog, toast } from '@/stores/ui';
import { StatusPill } from './manage';
import { DataTable, FilterRow, FilterSelect, SectionHeader, UserCell, useCan } from './shared';

const ACTION_LABEL: Record<EnforcementAction, { label: string; needsDuration?: boolean; needsContent?: boolean; hint: string }> = {
  WARNING: { label: 'Warning', hint: 'Notify the account that it broke the rules.' },
  CONTENT_REMOVAL: { label: 'Remove content', needsContent: true, hint: 'Take the reported content down.' },
  COMMENT_RESTRICTION: { label: 'Restrict commenting', needsDuration: true, hint: 'Block commenting for a period.' },
  ACCOUNT_RESTRICTION: { label: 'Restrict account', needsDuration: true, hint: 'Block posting, commenting and messaging for a period.' },
  TEMPORARY_SUSPENSION: { label: 'Temporary suspension', needsDuration: true, hint: 'Sign the account out and lock it for a period.' },
  PERMANENT_SUSPENSION: { label: 'Permanent suspension', hint: 'Lock the account indefinitely.' },
  USER_BAN: { label: 'Ban', hint: 'Permanently ban the account.' },
};

// ------------------------------------------------------------ case review --

function CaseDialog({ caseId, onClose }: { caseId: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: qk.admin('case', caseId ?? ''), queryFn: () => api.get<ModerationCaseView>(`/moderation/cases/${caseId}`), enabled: caseId !== null });
  const [decision, setDecision] = useState<'VIOLATION' | 'NO_VIOLATION'>('VIOLATION');
  const [selected, setSelected] = useState<Partial<Record<EnforcementAction, number | true>>>({});
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const c = detail.data;
  const open = c ? c.status === 'QUEUED' || c.status === 'IN_REVIEW' : false;

  const refreshLists = () => Promise.all([qc.invalidateQueries({ queryKey: qk.admin('cases') }), qc.invalidateQueries({ queryKey: qk.admin('actions') })]);

  const assign = async () => {
    try {
      qc.setQueryData(qk.admin('case', caseId ?? ''), await api.post<ModerationCaseView>(`/moderation/cases/${caseId}/assign`));
      await refreshLists();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const decide = async () => {
    setError(null);
    setBusy(true);
    try {
      const actions =
        decision === 'VIOLATION'
          ? (Object.entries(selected) as [EnforcementAction, number | true][]).map(([type, value]) => ({ type, ...(typeof value === 'number' ? { durationDays: value } : {}) }))
          : [];
      qc.setQueryData(qk.admin('case', caseId ?? ''), await api.post<ModerationCaseView>(`/moderation/cases/${caseId}/decide`, { decision, reason, actions }));
      await refreshLists();
      toast.success('Decision recorded.');
      setSelected({});
      setReason('');
    } catch (err) {
      setError(err instanceof ApiError ? (err.field('actions') ?? err.field('reason') ?? err.message) : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (type: EnforcementAction) =>
    setSelected((current) => {
      const next = { ...current };
      if (next[type] !== undefined) delete next[type];
      else next[type] = ACTION_LABEL[type].needsDuration ? 7 : true;
      return next;
    });

  const snapshot = (c?.snapshot ?? {}) as Record<string, unknown>;
  const snapshotText = [snapshot.content, snapshot.bio, snapshot.displayName].filter((v): v is string => typeof v === 'string' && v.length > 0).join('\n');

  return (
    <Dialog open={caseId !== null} onClose={onClose} title="Moderation case" size="lg">
      {detail.isLoading || !c ? (
        detail.isError ? <ErrorState message={errorMessage(detail.error)} onRetry={() => void detail.refetch()} /> : <Spinner className="w-full py-12" />
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill status={c.status} />
            <Pill>{c.targetType.toLowerCase()}</Pill>
            <Pill tone={c.priority >= 60 ? 'danger' : c.priority >= 35 ? 'warning' : 'neutral'}>priority {c.priority}</Pill>
            <Pill>{c.source === 'AUTOMATED' ? 'opened by automated checks' : 'opened by a user report'}</Pill>
            <span className="text-sm text-fg-muted">{formatDateTime(c.createdAt)}</span>
          </div>

          <section aria-label="Reported account" className="flex items-center justify-between gap-3">
            <UserCell user={c.targetUser} />
            <span className="text-sm text-fg-muted">
              {c.priorStrikes ?? 0} strike{c.priorStrikes === 1 ? '' : 's'} in 90 days
            </span>
          </section>

          <section aria-label="Content at the time it was reported">
            <h3 className="text-sm font-semibold">What was reported</h3>
            <blockquote className="mt-1.5 max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-border bg-muted p-3 text-[15px]">
              {snapshotText || <em className="text-fg-muted">No text content.</em>}
            </blockquote>
          </section>

          <section aria-label="Automated checks">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold">
              <Bot className="size-4" aria-hidden /> Automated checks
              <span className="font-normal text-fg-muted">· score {(c.autoScore * 100).toFixed(0)}%</span>
            </h3>
            {c.autoFlags.length === 0 ? (
              <p className="mt-1 text-sm text-fg-muted">No rule matched this content.</p>
            ) : (
              <ul className="mt-1.5 space-y-1.5">
                {c.autoFlags.map((flag) => (
                  <li key={flag.ruleId} className="flex items-start gap-2 rounded-xl border border-border px-3 py-2 text-sm">
                    <AlertOctagon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                    <span>
                      <strong>{flag.name}</strong> — {flag.detail}{' '}
                      <span className="text-fg-muted">
                        ({flag.action.toLowerCase()}, severity {flag.severity})
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-label="Reports">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold">
              <Flag className="size-4" aria-hidden /> {c.reportCount} report{c.reportCount === 1 ? '' : 's'}
            </h3>
            <ul className="mt-1.5 divide-y divide-border rounded-xl border border-border">
              {(c.reports ?? []).map((report) => (
                <li key={report.id} className="px-3 py-2 text-sm">
                  <p>
                    <strong>{REPORT_REASON_LABELS[report.reason]}</strong>
                    <span className="text-fg-muted">
                      {' '}
                      · by @{report.reporter?.username ?? 'deleted account'} · {timeAgo(report.createdAt)}
                    </span>
                  </p>
                  {report.details && <p className="mt-0.5 text-fg-muted">{report.details}</p>}
                </li>
              ))}
              {(c.reports ?? []).length === 0 && <li className="px-3 py-2 text-sm text-fg-muted">No user reports; opened by automated checks.</li>}
            </ul>
          </section>

          {(c.actions ?? []).length > 0 && (
            <section aria-label="Actions taken">
              <h3 className="text-sm font-semibold">Actions taken</h3>
              <ul className="mt-1.5 space-y-1 text-sm">
                {c.actions!.map((a) => (
                  <li key={a.id}>
                    <Pill tone="primary">{a.type.replace(/_/g, ' ').toLowerCase()}</Pill> <span className="text-fg-muted">by @{a.performedBy?.username ?? 'system'} · {a.reason}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {open ? (
            <section aria-label="Decision" className="space-y-3 rounded-2xl border border-border p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-display text-lg font-semibold">Your decision</h3>
                {c.status === 'QUEUED' && (
                  <Button size="sm" variant="outline" onClick={() => void assign()}>
                    Take this case
                  </Button>
                )}
                {c.assignedTo && <span className="text-sm text-fg-muted">Assigned to @{c.assignedTo.username}</span>}
              </div>
              <div role="radiogroup" aria-label="Decision" className="grid grid-cols-2 gap-2">
                {(
                  [
                    { value: 'VIOLATION', label: 'Breaks the rules' },
                    { value: 'NO_VIOLATION', label: 'No violation' },
                  ] as const
                ).map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={decision === option.value}
                    onClick={() => setDecision(option.value)}
                    className={cn('rounded-xl border px-3 py-2.5 text-sm font-semibold transition-colors', decision === option.value ? 'border-primary bg-primary-soft text-primary' : 'border-border hover:bg-muted')}
                  >
                    {option.label}
                  </button>
                ))}
              </div>

              {decision === 'VIOLATION' ? (
                <fieldset>
                  <legend className="text-sm font-medium">Actions</legend>
                  <div className="mt-1.5 space-y-1.5">
                    {ENFORCEMENT_ACTIONS.filter((type) => !(ACTION_LABEL[type].needsContent && c.targetType === 'ACCOUNT')).map((type) => {
                      const meta = ACTION_LABEL[type];
                      const value = selected[type];
                      return (
                        <div key={type} className={cn('flex items-center gap-3 rounded-xl border px-3 py-2', value !== undefined ? 'border-primary bg-primary-soft/50' : 'border-border')}>
                          <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
                            <input type="checkbox" checked={value !== undefined} onChange={() => toggle(type)} className="mt-1 size-4 accent-(--primary)" />
                            <span>
                              <span className="block text-sm font-semibold">{meta.label}</span>
                              <span className="text-xs text-fg-muted">{meta.hint}</span>
                            </span>
                          </label>
                          {meta.needsDuration && typeof value === 'number' && (
                            <label className="flex shrink-0 items-center gap-1.5 text-sm">
                              <input
                                type="number"
                                min={1}
                                max={365}
                                value={value}
                                onChange={(e) => setSelected((s) => ({ ...s, [type]: Math.max(1, Math.min(365, Number(e.target.value) || 1)) }))}
                                className="h-8 w-16 rounded-lg border border-border bg-surface px-2 text-right"
                                aria-label={`${meta.label} duration in days`}
                              />
                              days
                            </label>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </fieldset>
              ) : (
                <p className="text-sm text-fg-muted">The reports are dismissed. If this content was hidden automatically, it is restored.</p>
              )}

              <Field label="Reason" error={error ?? undefined} hint="Recorded in the audit log and shown to other reviewers.">
                {(p) => <Textarea {...p} value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={1000} />}
              </Field>
              <div className="flex justify-end">
                <Button onClick={() => void decide()} loading={busy} disabled={reason.trim().length < 3 || (decision === 'VIOLATION' && Object.keys(selected).length === 0)}>
                  Record decision
                </Button>
              </div>
            </section>
          ) : (
            <section aria-label="Outcome" className="rounded-2xl bg-muted p-4 text-sm">
              <p className="font-semibold">{c.decision === 'VIOLATION' ? 'Decided: breaks the rules' : 'Decided: no violation'}</p>
              <p className="mt-1 text-fg-muted">{c.decisionReason}</p>
              {c.decidedAt && <p className="mt-1 text-xs text-fg-muted">{formatDateTime(c.decidedAt)}</p>}
            </section>
          )}
        </div>
      )}
    </Dialog>
  );
}

function Queue() {
  const router = useRouter();
  const params = useSearchParams();
  const openCase = params.get('case');
  const [status, setStatus] = useState('OPEN');
  const [mine, setMine] = useState(false);
  const cases = useInfiniteList<ModerationCaseView>(qk.admin('cases', status, String(mine)), '/moderation/cases', { status, mine: mine || undefined });
  const setCase = (id: string | null) => router.replace(id ? `/admin/moderation?case=${id}` : '/admin/moderation');

  return (
    <>
      <FilterRow>
        <FilterSelect
          label="Show"
          value={status}
          onChange={setStatus}
          options={[
            { value: 'OPEN', label: 'Open (queue)' },
            { value: 'RESOLVED', label: 'Resolved' },
            { value: 'DISMISSED', label: 'Dismissed' },
          ]}
        />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} className="size-4 accent-(--primary)" /> Assigned to me
        </label>
      </FilterRow>
      <DataTable
        query={cases}
        rowKey={(c) => c.id}
        empty={status === 'OPEN' ? 'The queue is clear.' : 'No cases.'}
        columns={[
          {
            header: 'Priority',
            cell: (c) => <Pill tone={c.priority >= 60 ? 'danger' : c.priority >= 35 ? 'warning' : 'neutral'}>{c.priority}</Pill>,
          },
          { header: 'Account', cell: (c) => <UserCell user={c.targetUser} /> },
          {
            header: 'Reported',
            cell: (c) => {
              const snap = c.snapshot as { content?: string; bio?: string };
              return (
                <span className="block max-w-sm">
                  <Pill className="mb-1">{c.targetType.toLowerCase()}</Pill>
                  <span className="line-clamp-2 break-words text-fg-muted">{snap.content ?? snap.bio ?? '—'}</span>
                </span>
              );
            },
          },
          {
            header: 'Signals',
            cell: (c) => (
              <span className="flex flex-col items-start gap-1 text-xs">
                <span>
                  {c.reportCount} report{c.reportCount === 1 ? '' : 's'}
                </span>
                {c.autoFlags.length > 0 && <Pill tone="warning">{c.autoFlags.length} rule hit(s)</Pill>}
              </span>
            ),
          },
          { header: 'Status', cell: (c) => <StatusPill status={c.status} /> },
          { header: 'Opened', cell: (c) => <span className="whitespace-nowrap text-fg-muted">{timeAgo(c.createdAt)}</span> },
          {
            header: '',
            className: 'text-right',
            cell: (c) => (
              <Button size="sm" variant={c.status === 'QUEUED' || c.status === 'IN_REVIEW' ? 'primary' : 'outline'} onClick={() => setCase(c.id)}>
                {c.status === 'QUEUED' || c.status === 'IN_REVIEW' ? 'Review' : 'View'}
              </Button>
            ),
          },
        ]}
      />
      <CaseDialog key={openCase ?? 'none'} caseId={openCase} onClose={() => setCase(null)} />
    </>
  );
}

// ------------------------------------------------------------------- rules --

const RULE_TYPE_HELP: Record<RuleType, { label: string; field: 'terms' | 'pattern' | 'max' | 'maxAccountAgeDays'; fieldLabel: string; hint: string }> = {
  KEYWORD: { label: 'Keyword list', field: 'terms', fieldLabel: 'Terms (one per line)', hint: 'Matches any of these words or phrases, ignoring case, accents and simple character swaps.' },
  REGEX: { label: 'Pattern (regular expression)', field: 'pattern', fieldLabel: 'Pattern', hint: 'Case-insensitive. Nested quantifiers such as (a+)+ are rejected.' },
  LINK_LIMIT: { label: 'Too many links', field: 'max', fieldLabel: 'Maximum links allowed', hint: 'Fires when content has more links than this.' },
  MENTION_LIMIT: { label: 'Too many mentions', field: 'max', fieldLabel: 'Maximum mentions allowed', hint: 'Fires when content mentions more accounts than this.' },
  HASHTAG_LIMIT: { label: 'Too many hashtags', field: 'max', fieldLabel: 'Maximum hashtags allowed', hint: 'Fires when content has more hashtags than this.' },
  DUPLICATE_CONTENT: { label: 'Repeated identical content', field: 'max', fieldLabel: 'Repeats allowed within an hour', hint: 'Fires when the same text is posted again this many times.' },
  NEW_ACCOUNT_LINK: { label: 'Links from new accounts', field: 'maxAccountAgeDays', fieldLabel: 'Account age threshold (days)', hint: 'Fires when an unverified account younger than this posts a link.' },
};

const RULE_ACTION_HELP: Record<RuleAction, string> = {
  FLAG: 'Flag — content stays up and a case is opened for review',
  HOLD: 'Hold — content is hidden until a moderator reviews it',
  REJECT: 'Reject — content is refused and never published',
};

interface RuleDraft {
  id: string | null;
  name: string;
  description: string;
  type: RuleType;
  value: string;
  wholeWord: boolean;
  action: RuleAction;
  severity: number;
  appliesTo: string[];
  enabled: boolean;
}

function toDraft(rule?: ModerationRuleView): RuleDraft {
  if (!rule) return { id: null, name: '', description: '', type: 'KEYWORD', value: '', wholeWord: true, action: 'FLAG', severity: 2, appliesTo: ['POST', 'COMMENT'], enabled: true };
  const field = RULE_TYPE_HELP[rule.type].field;
  const raw = rule.config[field];
  return {
    id: rule.id,
    name: rule.name,
    description: rule.description,
    type: rule.type,
    value: Array.isArray(raw) ? raw.join('\n') : String(raw ?? ''),
    wholeWord: rule.config.wholeWord !== false,
    action: rule.action,
    severity: rule.severity,
    appliesTo: rule.appliesTo,
    enabled: rule.enabled,
  };
}

function configOf(draft: RuleDraft): Record<string, unknown> {
  const field = RULE_TYPE_HELP[draft.type].field;
  if (field === 'terms') return { terms: draft.value.split('\n').map((t) => t.trim()).filter(Boolean), wholeWord: draft.wholeWord };
  if (field === 'pattern') return { pattern: draft.value.trim() };
  return { [field]: Number(draft.value) };
}

function Rules() {
  const can = useCan();
  const editable = can('moderation.rules');
  const qc = useQueryClient();
  const rules = useQuery({ queryKey: qk.admin('rules'), queryFn: () => api.get<ModerationRuleView[]>('/moderation/rules') });
  const [draft, setDraft] = useState<RuleDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: qk.admin('rules') });

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    setError(null);
    const body = { name: draft.name, description: draft.description, type: draft.type, config: configOf(draft), action: draft.action, severity: draft.severity, appliesTo: draft.appliesTo, enabled: draft.enabled };
    try {
      await (draft.id ? api.patch(`/moderation/rules/${draft.id}`, body) : api.post('/moderation/rules', body));
      await refresh();
      setDraft(null);
      toast.success('Rule saved. It applies to new content within seconds.');
    } catch (err) {
      setError(err instanceof ApiError ? (err.field('config') ?? err.field('name') ?? err.message) : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (rule: ModerationRuleView) => {
    try {
      await api.patch(`/moderation/rules/${rule.id}`, { enabled: !rule.enabled });
      await refresh();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const remove = async (rule: ModerationRuleView) => {
    if (!(await confirmDialog({ title: `Delete “${rule.name}”?`, confirmLabel: 'Delete', destructive: true }))) return;
    try {
      await api.delete(`/moderation/rules/${rule.id}`);
      await refresh();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  if (rules.isLoading) return <Skeleton className="h-64 w-full rounded-2xl" />;
  if (rules.isError) return <ErrorState message={errorMessage(rules.error)} onRetry={() => void rules.refetch()} />;
  const help = draft ? RULE_TYPE_HELP[draft.type] : null;

  return (
    <>
      <div className="mb-3 flex items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-fg-muted">
          Rules run on every new post, comment, message and profile edit. They can flag, hold or reject content; anything that affects an account is always decided by a person.
        </p>
        {editable && <Button onClick={() => setDraft(toDraft())}>New rule</Button>}
      </div>
      <Card className="divide-y divide-border">
        {rules.data!.length === 0 && <p className="p-6 text-center text-fg-muted">No rules yet.</p>}
        {rules.data!.map((rule) => (
          <div key={rule.id} className={cn('flex flex-wrap items-center gap-3 px-4 py-3', !rule.enabled && 'opacity-60')}>
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{rule.name}</p>
              <p className="text-sm text-fg-muted">
                {RULE_TYPE_HELP[rule.type].label} · applies to {rule.appliesTo.join(', ').toLowerCase()} · severity {rule.severity}
              </p>
            </div>
            <Pill tone={rule.action === 'REJECT' ? 'danger' : rule.action === 'HOLD' ? 'warning' : 'neutral'}>{rule.action.toLowerCase()}</Pill>
            {editable ? (
              <>
                <Button size="sm" variant="outline" onClick={() => void toggle(rule)}>
                  {rule.enabled ? 'Disable' : 'Enable'}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setDraft(toDraft(rule))}>
                  Edit
                </Button>
                <Button size="sm" variant="ghost" className="text-danger" onClick={() => void remove(rule)}>
                  Delete
                </Button>
              </>
            ) : (
              <Pill tone={rule.enabled ? 'accent' : 'neutral'}>{rule.enabled ? 'enabled' : 'disabled'}</Pill>
            )}
          </div>
        ))}
      </Card>

      <Dialog
        open={draft !== null}
        onClose={() => setDraft(null)}
        title={draft?.id ? 'Edit rule' : 'New rule'}
        size="lg"
        footer={
          <Button onClick={() => void save()} loading={busy} disabled={!draft || draft.name.trim().length < 3 || draft.appliesTo.length === 0}>
            Save rule
          </Button>
        }
      >
        {draft && help && (
          <div className="space-y-4">
            <Field label="Name">{(p) => <Input {...p} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={80} />}</Field>
            <Field label="Type" hint={help.hint}>
              {(p) => (
                <Select {...p} value={draft.type} onChange={(e) => setDraft({ ...draft, type: e.target.value as RuleType, value: '' })}>
                  {RULE_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {RULE_TYPE_HELP[t].label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={help.fieldLabel} error={error ?? undefined}>
              {(p) =>
                help.field === 'terms' ? (
                  <Textarea {...p} value={draft.value} onChange={(e) => setDraft({ ...draft, value: e.target.value })} rows={5} />
                ) : help.field === 'pattern' ? (
                  <Input {...p} value={draft.value} onChange={(e) => setDraft({ ...draft, value: e.target.value })} className="font-mono" maxLength={300} />
                ) : (
                  <Input {...p} type="number" min={0} value={draft.value} onChange={(e) => setDraft({ ...draft, value: e.target.value })} />
                )
              }
            </Field>
            {help.field === 'terms' && <Switch label="Match whole words only" checked={draft.wholeWord} onChange={(v) => setDraft({ ...draft, wholeWord: v })} />}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="When it matches">
                {(p) => (
                  <Select {...p} value={draft.action} onChange={(e) => setDraft({ ...draft, action: e.target.value as RuleAction })}>
                    {RULE_ACTIONS.map((a) => (
                      <option key={a} value={a}>
                        {RULE_ACTION_HELP[a]}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Severity (1 low – 5 critical)">
                {(p) => <Input {...p} type="number" min={1} max={5} value={draft.severity} onChange={(e) => setDraft({ ...draft, severity: Math.max(1, Math.min(5, Number(e.target.value) || 1)) })} />}
              </Field>
            </div>
            <fieldset>
              <legend className="text-sm font-medium">Applies to</legend>
              <div className="mt-1.5 flex flex-wrap gap-2">
                {RULE_TARGETS.map((target) => {
                  const checked = draft.appliesTo.includes(target);
                  return (
                    <label key={target} className={cn('flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-sm font-medium', checked ? 'border-primary bg-primary-soft text-primary' : 'border-border')}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => setDraft({ ...draft, appliesTo: checked ? draft.appliesTo.filter((t) => t !== target) : [...draft.appliesTo, target] })}
                        className="size-3.5 accent-(--primary)"
                      />
                      {target.toLowerCase()}s
                    </label>
                  );
                })}
              </div>
            </fieldset>
          </div>
        )}
      </Dialog>
    </>
  );
}

function Actions() {
  const actions = useInfiniteList<ModerationActionView>(qk.admin('actions'), '/moderation/actions');
  return (
    <DataTable
      query={actions}
      rowKey={(a) => a.id}
      empty="No enforcement actions yet."
      columns={[
        { header: 'When', cell: (a) => <span className="whitespace-nowrap text-fg-muted">{formatDateTime(a.createdAt)}</span> },
        { header: 'Action', cell: (a) => <Pill tone="primary">{a.type.replace(/_/g, ' ').toLowerCase()}</Pill> },
        { header: 'Account', cell: (a) => <UserCell user={a.targetUser} /> },
        { header: 'By', cell: (a) => (a.performedBy ? <span>@{a.performedBy.username}</span> : <Pill>system</Pill>) },
        { header: 'Reason', cell: (a) => <span className="line-clamp-2 max-w-sm text-fg-muted">{a.reason}</span> },
        { header: 'Until', cell: (a) => <span className="whitespace-nowrap text-fg-muted">{a.expiresAt ? formatDateTime(a.expiresAt) : '—'}</span> },
      ]}
    />
  );
}

export function ModerationSection() {
  const [tab, setTab] = useState<'queue' | 'rules' | 'actions'>('queue');
  return (
    <>
      <SectionHeader title="Moderation" description="User report → queue → automated checks → human review → decision → action → audit log." />
      <Tabs
        label="Moderation views"
        value={tab}
        onChange={setTab}
        className="mb-4"
        tabs={[
          { value: 'queue', label: 'Review queue' },
          { value: 'rules', label: 'Automated rules' },
          { value: 'actions', label: 'Action history' },
        ]}
      />
      {tab === 'queue' && <Queue />}
      {tab === 'rules' && <Rules />}
      {tab === 'actions' && <Actions />}
    </>
  );
}
