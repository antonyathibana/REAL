'use client';

import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, XCircle } from 'lucide-react';
import { useState } from 'react';
import type { AdminAnalytics, AdminMessageMetadata, AdminOverview, SystemHealthView } from '@app/types';
import { BarList, ColumnChart, StatTile } from '@/components/charts';
import { Card, ErrorState, Pill, Skeleton, cn } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { formatBytes, formatCount, formatNumber, percent } from '@/lib/format';
import { qk } from '@/lib/queries';
import { FilterRow, SectionHeader } from './shared';

const shortDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });

function TileGrid({ children }: { children: React.ReactNode }) {
  return <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{children}</div>;
}

function LoadingTiles({ count = 8 }: { count?: number }) {
  return (
    <TileGrid>
      {Array.from({ length: count }, (_, i) => (
        <Skeleton key={i} className="h-24 rounded-2xl" />
      ))}
    </TileGrid>
  );
}

// ---------------------------------------------------------------- overview --

export function OverviewSection() {
  const overview = useQuery({ queryKey: qk.admin('overview'), queryFn: () => api.get<AdminOverview>('/admin/overview'), refetchInterval: 60_000 });
  const d = overview.data;
  return (
    <>
      <SectionHeader title="Overview" description="Platform health at a glance. Day boundaries are UTC." />
      {overview.isLoading ? (
        <LoadingTiles />
      ) : overview.isError || !d ? (
        <ErrorState message={errorMessage(overview.error)} onRetry={() => void overview.refetch()} />
      ) : (
        <div className="space-y-6">
          <section aria-label="Totals">
            <TileGrid>
              <StatTile label="Total users" value={formatCount(d.totals.users)} hint={`+${formatNumber(d.today.newUsers)} today`} />
              <StatTile label="Daily active users" value={formatCount(d.activity.dau)} hint={`${formatCount(d.activity.wau)} weekly · ${formatCount(d.activity.mau)} monthly`} />
              <StatTile label="Posts" value={formatCount(d.totals.posts)} hint={`+${formatNumber(d.today.posts)} today`} />
              <StatTile label="Comments" value={formatCount(d.totals.comments)} hint={`+${formatNumber(d.today.comments)} today`} />
              <StatTile label="Open reports" value={formatNumber(d.totals.openReports)} hint={`${formatNumber(d.totals.openCases)} cases in the queue`} />
              <StatTile label="Active suspensions" value={formatNumber(d.totals.activeSuspensions)} />
              <StatTile label="Verified identities" value={formatCount(d.totals.verifiedIdentities)} hint={`${percent(d.verification.completionRate)} completion (30 days)`} />
              <StatTile label="Media storage" value={formatBytes(d.totals.storageBytes)} hint={`${formatNumber(d.today.videoUploads)} video uploads today`} />
            </TileGrid>
          </section>

          <section aria-label="Health of the community">
            <h2 className="mb-2 font-display text-lg font-semibold">Engagement and retention</h2>
            <TileGrid>
              <StatTile label="7-day retention" value={percent(d.retention.d7)} hint={`of ${formatNumber(d.retention.cohortSize)} people who joined 7–14 days ago`} />
              <StatTile label="Interactions per weekly user" value={d.engagement.perActiveUser === null ? '—' : d.engagement.perActiveUser.toFixed(1)} hint="Likes, comments and reposts, last 7 days" />
              <StatTile label="Likes (7 days)" value={formatCount(d.engagement.likes)} />
              <StatTile label="Verification started (30 days)" value={formatNumber(d.verification.started)} hint={`${formatNumber(d.verification.completed)} completed`} />
            </TileGrid>
          </section>

          {/* One measure per chart: these have different scales, so they are
              small multiples rather than series sharing an axis. */}
          <section aria-label="Last 14 days">
            <h2 className="mb-2 font-display text-lg font-semibold">Last 14 days</h2>
            <div className="grid gap-3 md:grid-cols-2">
              <ColumnChart title="New users" data={d.series.map((s) => ({ label: shortDate(s.date), value: s.newUsers }))} />
              <ColumnChart title="Daily active users" summary="average" data={d.series.map((s) => ({ label: shortDate(s.date), value: s.dau }))} />
              <ColumnChart title="Posts" data={d.series.map((s) => ({ label: shortDate(s.date), value: s.posts }))} />
              <ColumnChart title="Comments" data={d.series.map((s) => ({ label: shortDate(s.date), value: s.comments }))} />
            </div>
          </section>
        </div>
      )}
    </>
  );
}

// --------------------------------------------------------------- analytics --

const RANGES = [
  { days: 7, label: 'Last 7 days' },
  { days: 30, label: 'Last 30 days' },
  { days: 90, label: 'Last 90 days' },
];

export function AnalyticsSection() {
  const [days, setDays] = useState(30);
  const analytics = useQuery({
    queryKey: qk.admin('analytics', days),
    queryFn: () => api.get<AdminAnalytics>('/admin/analytics', { days }),
    // Keep the previous render while a new range loads: no layout jump.
    placeholderData: (previous) => previous,
  });
  const d = analytics.data;
  const series = (pick: (row: AdminAnalytics['series'][number]) => number) => (d?.series ?? []).map((row) => ({ label: shortDate(row.date), value: pick(row) }));

  return (
    <>
      <SectionHeader
        title="Analytics"
        description="Privacy-conscious product metrics: counts of events and content only. No IP addresses, message content or contact details are recorded."
      />
      <FilterRow>
        <div role="radiogroup" aria-label="Date range" className="flex gap-1 rounded-full bg-muted p-1">
          {RANGES.map((range) => (
            <button
              key={range.days}
              type="button"
              role="radio"
              aria-checked={days === range.days}
              onClick={() => setDays(range.days)}
              className={cn('rounded-full px-3.5 py-1.5 text-sm font-semibold transition-colors', days === range.days ? 'bg-surface shadow-sm' : 'text-fg-muted')}
            >
              {range.label}
            </button>
          ))}
        </div>
      </FilterRow>

      {analytics.isLoading ? (
        <LoadingTiles count={6} />
      ) : analytics.isError || !d ? (
        <ErrorState message={errorMessage(analytics.error)} onRetry={() => void analytics.refetch()} />
      ) : (
        <div className={cn('space-y-3 transition-opacity', analytics.isPlaceholderData && 'opacity-60')}>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            <ColumnChart title="New users" data={series((r) => r.newUsers)} />
            <ColumnChart title="Daily active users" summary="average" data={series((r) => r.dau)} />
            <ColumnChart title="Posts" data={series((r) => r.posts)} />
            <ColumnChart title="Comments" data={series((r) => r.comments)} />
            <ColumnChart title="Likes" data={series((r) => r.likes)} />
            <ColumnChart title="Messages sent" data={series((r) => r.messages)} />
            <ColumnChart title="Reports filed" data={series((r) => r.reports)} />
            <ColumnChart title="Video uploads" data={series((r) => r.videoUploads)} />
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            <BarList title="Tracked events" items={d.events.map((e) => ({ label: e.name.replace(/_/g, ' '), value: e.count }))} empty="No events recorded in this period." />
            <BarList
              title={`Storage by media type · ${formatBytes(d.storage.totalBytes)} total`}
              items={d.storage.byKind.map((k) => ({ label: `${k.kind.toLowerCase()} (${formatNumber(k.files)} files)`, value: k.bytes }))}
              format={formatBytes}
              empty="No processed media yet."
            />
          </div>
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------- messages --

export function MessagesSection() {
  const meta = useQuery({ queryKey: qk.admin('messages'), queryFn: () => api.get<AdminMessageMetadata>('/admin/messages/metadata') });
  const d = meta.data;
  return (
    <>
      <SectionHeader title="Messages" description="Aggregate volumes only. Staff cannot read conversations: there is no admin endpoint that returns message content or who is talking to whom." />
      {meta.isLoading ? (
        <LoadingTiles />
      ) : meta.isError || !d ? (
        <ErrorState message={errorMessage(meta.error)} onRetry={() => void meta.refetch()} />
      ) : (
        <>
          <TileGrid>
            <StatTile label="Conversations" value={formatCount(d.conversations.total)} hint={`${formatCount(d.conversations.direct)} direct · ${formatCount(d.conversations.group)} group`} />
            <StatTile label="Active in the last 7 days" value={formatCount(d.conversations.activeLast7Days)} />
            <StatTile label="Messages (24 hours)" value={formatCount(d.messages.last24Hours)} />
            <StatTile label="Messages (7 days)" value={formatCount(d.messages.last7Days)} hint={`${formatCount(d.messages.withMedia7Days)} with attachments`} />
            <StatTile label="Pending message requests" value={formatNumber(d.requests.pending)} />
            <StatTile label="Average group size" value={d.averageGroupSize === null ? '—' : d.averageGroupSize.toFixed(1)} />
            <StatTile label="Open message reports" value={formatNumber(d.reports.openMessageReports)} hint="Reviewed in Moderation" />
          </TileGrid>
          <Card className="mt-4 p-4 text-sm text-fg-muted">
            A message only reaches moderators when one of its participants reports it. The reported message (and only that message) is then attached to a moderation case.
          </Card>
        </>
      )}
    </>
  );
}

// ------------------------------------------------------------------ system --

export function SystemSection() {
  const health = useQuery({ queryKey: qk.admin('health'), queryFn: () => api.get<SystemHealthView>('/admin/system/health'), refetchInterval: 15_000 });
  const d = health.data;
  const uptime = (sec: number) => (sec < 3600 ? `${Math.floor(sec / 60)} min` : sec < 86_400 ? `${(sec / 3600).toFixed(1)} h` : `${(sec / 86_400).toFixed(1)} days`);
  return (
    <>
      <SectionHeader title="System health" description="Live dependency checks and background queue depths. Refreshes every 15 seconds." />
      {health.isLoading ? (
        <LoadingTiles count={4} />
      ) : health.isError || !d ? (
        <ErrorState message={errorMessage(health.error)} onRetry={() => void health.refetch()} />
      ) : (
        <div className="space-y-4">
          <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="flex items-center gap-3">
              {/* Status is never colour alone: icon + word. */}
              {d.status === 'ok' ? <CheckCircle2 className="size-6 text-success" aria-hidden /> : <XCircle className="size-6 text-danger" aria-hidden />}
              <div>
                <p className="font-semibold">{d.status === 'ok' ? 'All systems operational' : d.status === 'degraded' ? 'Degraded' : 'Down'}</p>
                <p className="text-sm text-fg-muted">
                  API version {d.version} · up {uptime(d.uptimeSec)}
                </p>
              </div>
            </div>
          </Card>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {Object.entries(d.checks).map(([name, check]) => (
              <Card key={name} className="p-4">
                <div className="flex items-center justify-between">
                  <p className="font-medium capitalize">{name}</p>
                  <Pill tone={check.ok ? 'accent' : 'danger'}>
                    {check.ok ? <CheckCircle2 className="size-3.5" aria-hidden /> : <XCircle className="size-3.5" aria-hidden />}
                    {check.ok ? 'Healthy' : 'Failing'}
                  </Pill>
                </div>
                <p className="mt-1 text-sm text-fg-muted">{check.ok ? `${check.latencyMs} ms` : (check.detail ?? 'unreachable')}</p>
              </Card>
            ))}
          </div>

          <Card className="overflow-hidden">
            <h2 className="px-4 pt-4 font-display text-lg font-semibold">Background queues</h2>
            <div className="overflow-x-auto">
              <table className="mt-2 w-full text-left text-sm">
                <thead className="border-y border-border bg-muted/60 text-xs uppercase tracking-wide text-fg-muted">
                  <tr>
                    {['Queue', 'Waiting', 'Active', 'Delayed', 'Failed'].map((h) => (
                      <th key={h} scope="col" className={cn('px-4 py-2 font-semibold', h !== 'Queue' && 'text-right')}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {d.queues.map((q) => (
                    <tr key={q.name}>
                      <td className="px-4 py-2 font-medium">{q.name}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{formatNumber(q.waiting)}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{formatNumber(q.active)}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{formatNumber(q.delayed)}</td>
                      <td className={cn('px-4 py-2 text-right tabular-nums', q.failed > 0 && 'font-semibold text-danger')}>
                        {formatNumber(q.failed)}
                        {q.failed > 0 && <span className="sr-only"> failed jobs</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}
    </>
  );
}
