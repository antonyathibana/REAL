'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AtSign, BadgeCheck, Bell, CheckCheck, Heart, Info, Mail, MessageCircle, Quote, Repeat2, ShieldAlert, SmilePlus, UserCheck, UserPlus, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import type { FollowRequestView, NotificationType, NotificationView, Page } from '@app/types';
import { LoadMore } from '@/components/feed';
import { PageHeader } from '@/components/shell';
import { Avatar, Button, EmptyState, ErrorState, Skeleton, Tabs, cn } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useRequireAuth } from '@/lib/auth';
import { timeAgo } from '@/lib/format';
import { flatten, qk, useInfiniteList } from '@/lib/queries';
import { toast } from '@/stores/ui';

type Filter = 'all' | 'mentions' | 'unread';

const META: Record<NotificationType, { icon: LucideIcon; tone: string; text: (data: Record<string, unknown>) => string }> = {
  LIKE: { icon: Heart, tone: 'bg-[#E0245E]', text: () => 'liked your post' },
  REACTION: { icon: SmilePlus, tone: 'bg-warning', text: () => 'reacted to your post' },
  COMMENT: { icon: MessageCircle, tone: 'bg-accent', text: () => 'commented on your post' },
  REPLY: { icon: MessageCircle, tone: 'bg-accent', text: () => 'replied to your comment' },
  COMMENT_LIKE: { icon: Heart, tone: 'bg-[#E0245E]', text: () => 'liked your comment' },
  FOLLOW: { icon: UserPlus, tone: 'bg-primary', text: () => 'started following you' },
  FOLLOW_REQUEST: { icon: UserPlus, tone: 'bg-primary', text: () => 'asked to follow you' },
  FOLLOW_ACCEPTED: { icon: UserCheck, tone: 'bg-success', text: () => 'accepted your follow request' },
  MENTION: { icon: AtSign, tone: 'bg-primary', text: () => 'mentioned you' },
  REPOST: { icon: Repeat2, tone: 'bg-success', text: () => 'reposted your post' },
  QUOTE: { icon: Quote, tone: 'bg-success', text: () => 'quoted your post' },
  MESSAGE: { icon: Mail, tone: 'bg-accent', text: () => 'sent you a message' },
  STORY_REACTION: { icon: SmilePlus, tone: 'bg-warning', text: (d) => `reacted ${typeof d.emoji === 'string' ? d.emoji : ''} to your story` },
  VERIFICATION: {
    icon: BadgeCheck,
    tone: 'bg-accent',
    text: (d) => (d.status === 'VERIFIED' ? 'Your verification was approved.' : d.status === 'EXPIRED' ? 'Your verification has expired.' : 'There is an update on your verification.'),
  },
  MODERATION: { icon: ShieldAlert, tone: 'bg-danger', text: (d) => (typeof d.message === 'string' ? d.message : 'There is a notice about your account.') },
  SYSTEM: { icon: Info, tone: 'bg-fg-muted', text: (d) => (typeof d.message === 'string' ? d.message : 'You have a new notification.') },
};

function hrefFor(n: NotificationView): string {
  const data = n.data as { postId?: string };
  if (n.entityType === 'POST' && n.entityId) return `/post/${n.entityId}`;
  if (n.entityType === 'COMMENT' && data.postId) return `/post/${data.postId}#comments`;
  if (n.entityType === 'CONVERSATION' && n.entityId) return `/messages/${n.entityId}`;
  if (n.entityType === 'VERIFICATION') return '/settings/verification';
  if (n.entityType === 'USER' && n.actor) return `/profile/${n.actor.username}`;
  if (n.entityType === 'STORY') return '/home';
  return n.actor ? `/profile/${n.actor.username}` : '/notifications';
}

function FollowRequests() {
  const qc = useQueryClient();
  const requests = useQuery({ queryKey: qk.followRequests, queryFn: () => api.get<Page<FollowRequestView>>('/follow-requests', { limit: 20 }) });
  const items = requests.data?.items ?? [];
  if (items.length === 0) return null;

  const respond = async (id: string, accept: boolean) => {
    try {
      await api.post(`/follow-requests/${id}/${accept ? 'accept' : 'reject'}`);
      await qc.invalidateQueries({ queryKey: qk.followRequests });
      toast.success(accept ? 'Request approved.' : 'Request declined.');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return (
    <section aria-label="Follow requests" className="border-b border-border bg-primary-soft/40">
      <h2 className="px-4 pt-3 text-sm font-semibold text-fg-muted">Follow requests</h2>
      <ul>
        {items.map((request) => (
          <li key={request.id} className="flex items-center gap-3 px-4 py-2.5">
            <Link href={`/profile/${request.requester.username}`} className="rounded-full" aria-label={`${request.requester.displayName}’s profile`}>
              <Avatar user={request.requester} size={40} />
            </Link>
            <p className="min-w-0 flex-1 truncate text-sm">
              <span className="font-semibold">{request.requester.displayName}</span> <span className="text-fg-muted">@{request.requester.username}</span>
            </p>
            <Button size="sm" onClick={() => void respond(request.id, true)}>
              Approve
            </Button>
            <Button size="sm" variant="outline" onClick={() => void respond(request.id, false)}>
              Decline
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function NotificationsPage() {
  const me = useRequireAuth();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<Filter>('all');
  const query = useInfiniteList<NotificationView>(qk.notifications(filter), '/notifications', { filter }, { enabled: Boolean(me), staleTime: 0 });
  const items = flatten(query.data);

  const markAll = async () => {
    try {
      await api.post('/notifications/read-all');
      qc.setQueryData(qk.notificationCount, { unreadCount: 0 });
      await qc.invalidateQueries({ queryKey: ['notifications'] });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const markRead = (n: NotificationView) => {
    if (n.read) return;
    api
      .post<{ unreadCount: number }>(`/notifications/${n.id}/read`)
      .then(({ unreadCount }) => {
        qc.setQueryData(qk.notificationCount, { unreadCount });
        void qc.invalidateQueries({ queryKey: ['notifications'] });
      })
      .catch(() => undefined);
  };

  if (!me) return null;

  return (
    <>
      <PageHeader
        title="Notifications"
        action={
          <Button variant="ghost" size="sm" icon={CheckCheck} onClick={() => void markAll()}>
            Mark all as read
          </Button>
        }
      >
        <Tabs
          label="Filter notifications"
          value={filter}
          onChange={setFilter}
          className="border-b-0"
          tabs={[
            { value: 'all', label: 'All' },
            { value: 'mentions', label: 'Mentions' },
            { value: 'unread', label: 'Unread' },
          ]}
        />
      </PageHeader>

      {filter === 'all' && <FollowRequests />}

      {query.isLoading ? (
        <div aria-busy="true">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="flex gap-3 border-b border-border px-4 py-3.5">
              <Skeleton className="size-10 rounded-full" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-3.5 w-2/3" />
                <Skeleton className="h-3 w-1/3" />
              </div>
            </div>
          ))}
        </div>
      ) : query.isError ? (
        <ErrorState message={errorMessage(query.error)} onRetry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={Bell}
          title={filter === 'unread' ? 'You’re all caught up' : filter === 'mentions' ? 'No mentions yet' : 'No notifications yet'}
          description={filter === 'all' ? 'Likes, comments, follows and mentions will show up here.' : undefined}
        />
      ) : (
        <>
          <ul>
            {items.map((n) => {
              const meta = META[n.type];
              const excerpt = typeof (n.data as { excerpt?: unknown }).excerpt === 'string' ? ((n.data as { excerpt: string }).excerpt) : null;
              return (
                <li key={n.id}>
                  <Link
                    href={hrefFor(n)}
                    onClick={() => markRead(n)}
                    className={cn('flex gap-3 border-b border-border px-4 py-3.5 transition-colors hover:bg-muted', !n.read && 'bg-primary-soft/50')}
                  >
                    <span className="relative shrink-0">
                      {n.actor ? <Avatar user={n.actor} size={40} /> : <span className="inline-flex size-10 items-center justify-center rounded-full bg-muted"><meta.icon className="size-5 text-fg-muted" aria-hidden /></span>}
                      {n.actor && (
                        <span className={cn('absolute -bottom-1 -right-1 inline-flex size-5 items-center justify-center rounded-full text-white ring-2 ring-bg', meta.tone)}>
                          <meta.icon className="size-3" aria-hidden />
                        </span>
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[15px]">
                        {n.actor && <span className="font-semibold">{n.actor.displayName} </span>}
                        {meta.text(n.data)}
                        <span className="text-fg-muted"> · {timeAgo(n.createdAt)}</span>
                      </span>
                      {excerpt && <span className="mt-0.5 block truncate text-sm text-fg-muted">{excerpt}</span>}
                    </span>
                    {!n.read && <span className="mt-2 size-2 shrink-0 rounded-full bg-primary" aria-label="Unread" />}
                  </Link>
                </li>
              );
            })}
          </ul>
          <LoadMore onVisible={() => void query.fetchNextPage()} loading={query.isFetchingNextPage} hasMore={Boolean(query.hasNextPage)} />
        </>
      )}
    </>
  );
}
