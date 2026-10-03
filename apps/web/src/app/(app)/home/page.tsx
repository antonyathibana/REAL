'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Flame, Sparkles, Users } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { PostFeed } from '@/components/feed';
import { Composer } from '@/components/post/composer';
import { PageHeader } from '@/components/shell';
import { StoryTray } from '@/components/stories';
import { useCampus } from '@/lib/campus';
import { features } from '@/lib/features';
import { Tabs } from '@/components/ui';
import { useRequireAuth } from '@/lib/auth';
import { qk } from '@/lib/queries';

type Mode = 'campus' | 'following' | 'trending';

const TABS: { value: Mode; label: string }[] = [
  { value: 'campus', label: 'Campus' },
  { value: 'following', label: 'Following' },
  { value: 'trending', label: 'Trending' },
];

const exploreLink = (
  <Link href="/explore" className="inline-flex h-10 items-center rounded-full bg-primary px-5 text-sm font-semibold text-white hover:bg-primary-hover">
    Find your classmates
  </Link>
);

export default function HomePage() {
  const me = useRequireAuth();
  const qc = useQueryClient();
  const [mode, setMode] = useState<Mode>('campus');
  const campus = useCampus().data;

  const changeMode = (next: Mode) => {
    // Re-selecting the current tab refreshes it: ranked feeds re-rank.
    if (next === mode) {
      void qc.resetQueries({ queryKey: qk.feed(mode) });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    setMode(next);
  };

  if (!me) return null;

  return (
    <>
      {/* The college name comes from the student's own membership; nothing here names a college. */}
      <PageHeader title="Your campus" subtitle={campus?.college.name}>
        <Tabs tabs={TABS} value={mode} onChange={changeMode} label="Feed" className="border-b-0" />
      </PageHeader>
      {features.stories && <StoryTray />}
      {me.contactVerified && <Composer />}

      <div role="tabpanel" aria-label={TABS.find((t) => t.value === mode)!.label}>
        {mode === 'campus' && (
          <PostFeed
            key="campus"
            queryKey={qk.feed('for-you')}
            path="/feed/for-you"
            autoPlay
            emptyIcon={Sparkles}
            emptyTitle="Your campus feed is warming up"
            emptyDescription="Posts from students at your college appear here. Follow a few classmates, or write the first post."
            emptyAction={exploreLink}
          />
        )}
        {mode === 'following' && (
          <PostFeed
            key="following"
            queryKey={qk.feed('following')}
            path="/feed/following"
            autoPlay
            emptyIcon={Users}
            emptyTitle="Nothing here yet"
            emptyDescription="Posts from the people you follow appear here, newest first."
            emptyAction={exploreLink}
          />
        )}
        {mode === 'trending' && (
          <PostFeed
            key="trending"
            queryKey={qk.feed('trending')}
            path="/feed/trending"
            autoPlay
            emptyIcon={Flame}
            emptyTitle="Nothing is trending yet"
            emptyDescription="The posts your campus is talking about most appear here."
          />
        )}
      </div>
    </>
  );
}
