'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Hash } from 'lucide-react';
import { use, useState } from 'react';
import type { HashtagView } from '@app/types';
import { PostFeed } from '@/components/feed';
import { PageHeader } from '@/components/shell';
import { Button, ErrorState, Tabs } from '@/components/ui';
import { ApiError, api, errorMessage } from '@/lib/api';
import { formatCount } from '@/lib/format';
import { qk, useMe } from '@/lib/queries';
import { toast } from '@/stores/ui';

export default function HashtagPage({ params }: { params: Promise<{ tag: string }> }) {
  const { tag: raw } = use(params);
  const tag = decodeURIComponent(raw).replace(/^#/, '').toLowerCase();
  const me = useMe().data;
  const qc = useQueryClient();
  const [sort, setSort] = useState<'top' | 'recent'>('top');
  const [busy, setBusy] = useState(false);
  const path = `/hashtags/${encodeURIComponent(tag)}`;
  const hashtag = useQuery({ queryKey: qk.hashtag(tag), queryFn: () => api.get<HashtagView>(path), retry: false });

  const toggleFollow = async () => {
    if (!hashtag.data) return;
    setBusy(true);
    try {
      const next = hashtag.data.following ? await api.delete<HashtagView>(`${path}/follow`) : await api.post<HashtagView>(`${path}/follow`);
      qc.setQueryData(qk.hashtag(tag), next);
      toast.success(next.following ? `Following #${tag}` : `Unfollowed #${tag}`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const notFound = hashtag.error instanceof ApiError && hashtag.error.status === 404;

  return (
    <>
      <PageHeader
        back
        title={`#${tag}`}
        subtitle={hashtag.data ? `${formatCount(hashtag.data.postCount)} ${hashtag.data.postCount === 1 ? 'post' : 'posts'}` : undefined}
        action={
          me && hashtag.data ? (
            <Button size="sm" variant={hashtag.data.following ? 'outline' : 'secondary'} loading={busy} onClick={() => void toggleFollow()}>
              {hashtag.data.following ? 'Following' : 'Follow'}
            </Button>
          ) : undefined
        }
      >
        <Tabs
          label="Sort posts"
          value={sort}
          onChange={setSort}
          className="border-b-0"
          tabs={[
            { value: 'top', label: 'Top' },
            { value: 'recent', label: 'Latest' },
          ]}
        />
      </PageHeader>
      {hashtag.isError && !notFound ? (
        <ErrorState message={errorMessage(hashtag.error)} onRetry={() => void hashtag.refetch()} />
      ) : (
        <PostFeed
          key={sort}
          queryKey={qk.hashtagPosts(tag, sort)}
          path={`${path}/posts`}
          params={{ sort }}
          enabled={!notFound}
          emptyIcon={Hash}
          emptyTitle={`No posts for #${tag} yet`}
          emptyDescription="Be the first to post with this hashtag."
        />
      )}
    </>
  );
}
