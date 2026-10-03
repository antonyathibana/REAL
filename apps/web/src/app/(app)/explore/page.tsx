'use client';

import { useQuery } from '@tanstack/react-query';
import { Compass, Hash, Users } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { ExploreView } from '@app/types';
import { PostFeed } from '@/components/feed';
import { PostCard, PostSkeleton } from '@/components/post/post-card';
import { PageHeader } from '@/components/shell';
import { EmptyState, ErrorState, Skeleton, Tabs } from '@/components/ui';
import { UserRow, UserRowSkeleton } from '@/components/user';
import { api, errorMessage } from '@/lib/api';
import { useRequireAuth } from '@/lib/auth';
import { useCampus } from '@/lib/campus';
import { formatCount } from '@/lib/format';
import { qk } from '@/lib/queries';

type Tab = 'people' | 'trending' | 'recommended';

function SectionTitle({ children }: { children: string }) {
  return <h2 className="px-4 pb-1 pt-5 font-display text-xl font-semibold">{children}</h2>;
}

/**
 * Discover: the people at your college first, then what the campus is
 * talking about. Every suggestion carries the real reason it was made
 * (same batch, same department, followed by people you follow).
 */
export default function DiscoverPage() {
  const me = useRequireAuth();
  const router = useRouter();
  const campus = useCampus().data;
  const [tab, setTab] = useState<Tab>('people');
  const [q, setQ] = useState('');
  const explore = useQuery({ queryKey: qk.explore, queryFn: () => api.get<ExploreView>('/explore'), staleTime: 60_000, enabled: Boolean(me) });
  const data = explore.data;

  if (!me) return null;

  return (
    <>
      <PageHeader title="Discover" subtitle={campus?.college.name}>
        <form
          role="search"
          className="px-4 pb-2 lg:hidden"
          onSubmit={(e) => {
            e.preventDefault();
            if (q.trim()) router.push(`/search?q=${encodeURIComponent(q.trim())}`);
          }}
        >
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search people, posts and hashtags"
            aria-label="Search"
            className="h-10 w-full rounded-full bg-muted px-4 text-[15px] focus:bg-surface focus:outline-2 focus:outline-primary"
          />
        </form>
        <Tabs
          label="Discover sections"
          value={tab}
          onChange={setTab}
          className="border-b-0"
          tabs={[
            { value: 'people', label: 'People' },
            { value: 'trending', label: 'Trending' },
            { value: 'recommended', label: 'For you' },
          ]}
        />
      </PageHeader>

      {explore.isError && tab !== 'recommended' && <ErrorState message={errorMessage(explore.error)} onRetry={() => void explore.refetch()} />}

      {tab === 'people' && !explore.isError && (
        <>
          <SectionTitle>People you may know</SectionTitle>
          {explore.isLoading ? (
            [0, 1, 2, 3].map((i) => <UserRowSkeleton key={i} />)
          ) : (data?.suggestedUsers ?? []).length === 0 ? (
            <EmptyState
              icon={Users}
              title="No one to suggest yet"
              description="As more students from your college join, the ones in your batch and department appear here first."
            />
          ) : (
            data!.suggestedUsers.map((user) => <UserRow key={user.id} user={user} />)
          )}
        </>
      )}

      {tab === 'trending' && !explore.isError && (
        <>
          <SectionTitle>Trending hashtags</SectionTitle>
          {explore.isLoading ? (
            <div className="grid gap-2 px-4 py-2 sm:grid-cols-2">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-14" />
              ))}
            </div>
          ) : (data?.trendingHashtags ?? []).length === 0 ? (
            <p className="px-4 py-3 text-fg-muted">No hashtags are trending yet.</p>
          ) : (
            <ul className="grid gap-2 px-4 py-2 sm:grid-cols-2">
              {data!.trendingHashtags.map((tag, index) => (
                <li key={tag.tag}>
                  <Link href={`/hashtag/${encodeURIComponent(tag.tag)}`} className="flex items-center gap-3 rounded-2xl border border-border px-3.5 py-2.5 transition-colors hover:bg-muted">
                    <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary-soft font-display font-semibold text-primary">{index + 1}</span>
                    <span className="min-w-0">
                      <span className="block truncate font-semibold">#{tag.tag}</span>
                      <span className="text-xs text-fg-muted">
                        {formatCount(tag.postCount)} {tag.postCount === 1 ? 'post' : 'posts'}
                        {tag.recentCount ? ` · ${formatCount(tag.recentCount)} today` : ''}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}

          {(data?.topics ?? []).length > 0 && (
            <>
              <SectionTitle>Topics</SectionTitle>
              <ul className="flex flex-wrap gap-2 px-4 py-2">
                {data!.topics.map((topic) => (
                  <li key={topic.tag}>
                    <Link href={`/hashtag/${encodeURIComponent(topic.tag)}`} className="inline-flex items-center gap-1 rounded-full bg-muted px-3.5 py-1.5 text-sm font-medium hover:bg-primary-soft hover:text-primary">
                      <Hash className="size-3.5" aria-hidden />
                      {topic.tag}
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}

          <SectionTitle>Trending posts</SectionTitle>
          <div className="border-t border-border">
            {explore.isLoading ? (
              [0, 1, 2].map((i) => <PostSkeleton key={i} />)
            ) : (data?.trendingPosts ?? []).length === 0 ? (
              <EmptyState icon={Compass} title="Nothing is trending yet" description="When students start posting, the posts your campus engages with most show up here." />
            ) : (
              data!.trendingPosts.map((post) => <PostCard key={post.id} post={post} />)
            )}
          </div>
        </>
      )}

      {tab === 'recommended' && (
        <PostFeed
          queryKey={['feed', 'recommended', me.id]}
          path="/explore/recommended"
          emptyIcon={Compass}
          emptyTitle="No recommendations yet"
          emptyDescription="Follow a few hashtags and classmates and posts you might like will appear here."
        />
      )}
    </>
  );
}
