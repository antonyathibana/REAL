'use client';

import { useQuery } from '@tanstack/react-query';
import { BadgeCheck, BarChart3, Eye, Heart, MessageCircle, Repeat2, Users, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { brand } from '@app/config/brand';
import type { BillingStatusView, InsightsView, VerificationOverview } from '@app/types';
import { PostCard } from '@/components/post/post-card';
import { PageHeader } from '@/components/shell';
import { Card, EmptyState, ErrorState, Pill, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useRequireAuth } from '@/lib/auth';
import { formatCount, percent } from '@/lib/format';
import { qk } from '@/lib/queries';

function Stat({ icon: Icon, label, value, hint }: { icon: LucideIcon; label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-2xl border border-border bg-surface p-4">
      <p className="flex items-center gap-1.5 text-sm text-fg-muted">
        <Icon className="size-4" aria-hidden /> {label}
      </p>
      <p className="mt-1 text-2xl font-semibold">{value}</p>
      {hint && <p className="text-xs text-fg-muted">{hint}</p>}
    </div>
  );
}

const PRODUCT_LABEL: Record<string, string> = {
  CREATOR_SUBSCRIPTION: 'Creator subscriptions',
  BUSINESS_PLAN: 'Business plans',
  PROMOTED_POST: 'Promoted posts',
  ADVERTISING: 'Advertising',
  PREMIUM_PROFILE: 'Premium profile features',
  MARKETPLACE: 'Marketplace',
  PAID_CONTENT: 'Paid content',
};

/**
 * Shared hub for creator and business accounts: verification status, real
 * 28-day insights, and an honest statement of what monetisation exists (none
 * yet) rather than placeholder purchase buttons.
 */
export function AccountHub({ kind, children }: { kind: 'creator' | 'business'; children?: ReactNode }) {
  const me = useRequireAuth();
  const eligible = kind === 'creator' ? me?.accountType === 'CREATOR' : me?.accountType === 'BUSINESS' || me?.accountType === 'ORGANIZATION';
  const insights = useQuery({ queryKey: ['insights'], queryFn: () => api.get<InsightsView>('/users/me/insights'), enabled: Boolean(me && eligible) });
  const verification = useQuery({ queryKey: qk.verification, queryFn: () => api.get<VerificationOverview>('/verification'), enabled: Boolean(me && eligible) });
  const billing = useQuery({ queryKey: ['billing-status'], queryFn: () => api.get<BillingStatusView>('/billing/status'), enabled: Boolean(me) });
  if (!me) return null;

  const title = kind === 'creator' ? 'Creator hub' : 'Business hub';
  const track = kind === 'creator' ? verification.data?.creator : verification.data?.business;
  const relevantProducts = (billing.data?.plannedProducts ?? []).filter((p) =>
    kind === 'creator' ? ['CREATOR_SUBSCRIPTION', 'PAID_CONTENT', 'PREMIUM_PROFILE'].includes(p) : ['BUSINESS_PLAN', 'PROMOTED_POST', 'ADVERTISING', 'MARKETPLACE'].includes(p),
  );

  if (!eligible) {
    return (
      <>
        <PageHeader title={title} />
        <EmptyState
          icon={kind === 'creator' ? BadgeCheck : BarChart3}
          title={kind === 'creator' ? 'Switch to a creator account' : 'Switch to a business account'}
          description={
            kind === 'creator'
              ? 'Creator accounts get audience insights and can apply for creator verification.'
              : 'Business and organisation accounts get audience insights, a public contact email and official verification.'
          }
          action={
            <Link href="/settings" className="inline-flex h-10 items-center rounded-full bg-primary px-5 text-sm font-semibold text-white hover:bg-primary-hover">
              Change account type
            </Link>
          }
        />
      </>
    );
  }

  const data = insights.data;

  return (
    <>
      <PageHeader title={title} subtitle={`Last ${data?.windowDays ?? 28} days`} />
      <div className="space-y-4 p-4">
        <Card className="flex items-center justify-between gap-4 p-5">
          <div>
            <h2 className="font-display text-lg font-semibold">{kind === 'creator' ? 'Creator verification' : 'Official verification'}</h2>
            <p className="mt-0.5 text-sm text-fg-muted">{track?.message ?? 'Loading…'}</p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-2">
            {track && <Pill tone={track.status === 'VERIFIED' ? 'accent' : track.status === 'PENDING' ? 'primary' : 'neutral'}>{track.status.replace('_', ' ').toLowerCase()}</Pill>}
            <Link href="/settings/verification" className="text-sm font-semibold text-primary hover:underline">
              Manage
            </Link>
          </div>
        </Card>

        {children}

        <section aria-label="Insights">
          <h2 className="mb-2 font-display text-lg font-semibold">Insights</h2>
          {insights.isLoading ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <Skeleton key={i} className="h-24 rounded-2xl" />
              ))}
            </div>
          ) : insights.isError || !data ? (
            <ErrorState message={errorMessage(insights.error)} onRetry={() => void insights.refetch()} />
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <Stat icon={Users} label="Followers" value={formatCount(data.followers)} hint={`+${formatCount(data.newFollowers)} new`} />
              <Stat icon={Eye} label="Views" value={formatCount(data.views)} hint={`${data.posts} posts`} />
              <Stat icon={BarChart3} label="Engagement rate" value={percent(data.engagementRate, 1)} hint="Interactions per view" />
              <Stat icon={Heart} label="Likes" value={formatCount(data.likes)} />
              <Stat icon={MessageCircle} label="Comments" value={formatCount(data.comments)} />
              <Stat icon={Repeat2} label="Reposts and quotes" value={formatCount(data.reposts)} />
            </div>
          )}
        </section>

        <Card className="p-5">
          <h2 className="font-display text-lg font-semibold">Monetisation</h2>
          <p className="mt-1 text-sm text-fg-muted">
            {billing.data?.enabled
              ? 'Billing is enabled on this server.'
              : `Coming soon. Nothing can be bought or sold on ${brand.name} yet, and no payment is taken anywhere. These are planned and will appear here when they launch:`}
          </p>
          <ul className="mt-3 flex flex-wrap gap-2">
            {relevantProducts.map((product) => (
              <li key={product}>
                <Pill>{PRODUCT_LABEL[product] ?? product} · Coming soon</Pill>
              </li>
            ))}
          </ul>
        </Card>

        <section aria-label="Top posts">
          <h2 className="mb-2 font-display text-lg font-semibold">Top posts</h2>
          <Card className="overflow-hidden">
            {insights.isLoading ? (
              <Skeleton className="m-4 h-24" />
            ) : (data?.topPosts ?? []).length === 0 ? (
              <p className="p-5 text-sm text-fg-muted">Post something in the next few days and your best-performing posts will be listed here.</p>
            ) : (
              data!.topPosts.map((post) => <PostCard key={post.id} post={post} />)
            )}
          </Card>
        </section>
      </div>
    </>
  );
}
