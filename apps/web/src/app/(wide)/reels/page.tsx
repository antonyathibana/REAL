'use client';

import { useQuery } from '@tanstack/react-query';
import { Bookmark, Clapperboard, Heart, MessageCircle, Music2, Repeat2, Share2, Volume2, VolumeX } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import type { PostView } from '@app/types';
import { LoadMore } from '@/components/feed';
import { CommentSection } from '@/components/post/comments';
import { RichText } from '@/components/rich-text';
import { Avatar, Dialog, EmptyState, ErrorState, Spinner, UserName, cn } from '@/components/ui';
import { FollowButton } from '@/components/user';
import { api, errorMessage } from '@/lib/api';
import { useRequireAuth } from '@/lib/auth';
import { formatCount } from '@/lib/format';
import { usePostActions } from '@/lib/post-actions';
import { flatten, qk, useInfiniteList } from '@/lib/queries';

function Action({ icon: Icon, label, count, active, activeClass, onClick }: { icon: typeof Heart; label: string; count?: number | null; active?: boolean; activeClass?: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} aria-pressed={active} onClick={onClick} className="flex flex-col items-center gap-1 text-white drop-shadow">
      <span className={cn('inline-flex size-11 items-center justify-center rounded-full bg-black/35 backdrop-blur transition-transform active:scale-90', active && activeClass)}>
        <Icon className={cn('size-6', active && 'fill-current')} aria-hidden />
      </span>
      {count !== undefined && count !== null && <span className="text-xs font-semibold tabular-nums">{formatCount(count)}</span>}
    </button>
  );
}

function Reel({ post, muted, onToggleMute, myId }: { post: PostView; muted: boolean; onToggleMute: () => void; myId: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const actions = usePostActions();
  const [active, setActive] = useState(false);
  const [paused, setPaused] = useState(false);
  const [commenting, setCommenting] = useState(false);
  const media = post.media[0];

  // Only the reel that fills the screen plays; the rest stay unloaded.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => setActive(Boolean(entry && entry.intersectionRatio >= 0.7)), { threshold: [0, 0.7, 1] });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (active && !paused && !commenting) {
      void video.play().catch(() => undefined);
    } else {
      video.pause();
    }
    if (!active) video.currentTime = 0;
  }, [active, paused, commenting]);

  useEffect(() => {
    if (active) api.post('/posts/views', { postIds: [post.id] }).catch(() => undefined);
  }, [active, post.id]);

  return (
    <div ref={ref} className="relative flex h-full w-full snap-start snap-always items-center justify-center bg-black">
      {media?.url ? (
        // eslint-disable-next-line jsx-a11y/media-has-caption
        <video
          ref={videoRef}
          src={active ? media.url : undefined}
          poster={media.posterUrl ?? undefined}
          preload="none"
          loop
          playsInline
          muted={muted}
          onClick={() => setPaused((p) => !p)}
          aria-label={media.altText ?? `Reel by ${post.author.displayName}`}
          className="size-full cursor-pointer object-contain"
        />
      ) : (
        <Spinner className="text-white" label="Processing video" />
      )}

      <button type="button" onClick={onToggleMute} aria-label={muted ? 'Unmute' : 'Mute'} className="absolute right-3 top-3 inline-flex size-10 items-center justify-center rounded-full bg-black/40 text-white backdrop-blur">
        {muted ? <VolumeX className="size-5" aria-hidden /> : <Volume2 className="size-5" aria-hidden />}
      </button>

      <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent px-4 pb-5 pt-24 text-white">
        <div className="pointer-events-auto mr-16">
          <div className="flex items-center gap-2.5">
            <Link href={`/profile/${post.author.username}`} className="rounded-full" aria-label={`${post.author.displayName}’s profile`}>
              <Avatar user={post.author} size={38} />
            </Link>
            <Link href={`/profile/${post.author.username}`} className="min-w-0 hover:underline">
              <UserName user={post.author} />
            </Link>
            {post.author.id !== myId && <FollowButton user={post.author} relationship={null} />}
          </div>
          {post.content && <RichText text={post.content} clamp className="mt-2 text-[15px] [&_a]:text-white [&_a]:underline" />}
          {post.audioTitle && (
            <p className="mt-2 flex items-center gap-1.5 text-sm opacity-90">
              <Music2 className="size-3.5" aria-hidden />
              <span className="truncate">
                {post.audioTitle} · {post.author.displayName}
              </span>
            </p>
          )}
        </div>
      </div>

      <div className="absolute bottom-6 right-3 flex flex-col items-center gap-4">
        <Action icon={Heart} label={post.viewer.liked ? 'Unlike' : 'Like'} count={post.counts.likes} active={post.viewer.liked} activeClass="text-[#ff4d7d]" onClick={() => void actions.toggleLike(post)} />
        <Action icon={MessageCircle} label="Comments" count={post.counts.comments} onClick={() => setCommenting(true)} />
        <Action icon={Repeat2} label={post.viewer.reposted ? 'Undo repost' : 'Repost'} count={post.counts.reposts} active={post.viewer.reposted} activeClass="text-[#7fd6a0]" onClick={() => void actions.toggleRepost(post)} />
        <Action icon={Bookmark} label={post.viewer.bookmarked ? 'Remove from saved' : 'Save'} active={post.viewer.bookmarked} activeClass="text-[#ffb54d]" onClick={() => void actions.toggleBookmark(post)} />
        <Action icon={Share2} label="Share" onClick={() => void actions.share(post)} />
      </div>

      <Dialog open={commenting} onClose={() => setCommenting(false)} title="Comments" size="lg">
        <div className="-mx-5 -my-4">{commenting && <CommentSection post={post} />}</div>
      </Dialog>
    </div>
  );
}

function ReelsContent() {
  const me = useRequireAuth();
  const start = useSearchParams().get('start');
  const [muted, setMuted] = useState(true);
  const feed = useInfiniteList<PostView>(['reels', 'feed'], '/reels/feed', { limit: 8 }, { enabled: Boolean(me) });
  // Opening a specific reel (from Explore) puts it first.
  const first = useQuery({ queryKey: ['reels', 'start', start], queryFn: () => api.get<PostView>(`/posts/${start}`), enabled: Boolean(me && start), retry: false });
  if (!me) return null;

  const feedItems = flatten(feed.data);
  const reels = first.data ? [first.data, ...feedItems.filter((p) => p.id !== first.data!.id)] : feedItems;

  if (feed.isLoading) return <div className="flex h-dvh items-center justify-center bg-black"><Spinner className="text-white" /></div>;
  if (feed.isError) return <ErrorState message={errorMessage(feed.error)} onRetry={() => void feed.refetch()} />;
  if (reels.length === 0) {
    return (
      <div className="flex h-[80dvh] items-center justify-center">
        <EmptyState icon={Clapperboard} title="No reels yet" description="Post a short vertical video and choose “Post as a reel” to start things off." />
      </div>
    );
  }

  return (
    <div
      className="mx-auto h-[calc(100dvh-3.5rem-env(safe-area-inset-bottom,0px))] w-full max-w-[480px] snap-y snap-mandatory overflow-y-auto overscroll-contain bg-black scrollbar-none md:h-dvh"
      aria-label="Reels"
      role="feed"
    >
      <h1 className="sr-only">Reels</h1>
      {reels.map((post) => (
        <div key={post.id} role="article" aria-label={`Reel by ${post.author.displayName}`} className="h-full snap-start">
          <Reel post={post} muted={muted} onToggleMute={() => setMuted((m) => !m)} myId={me.id} />
        </div>
      ))}
      <div className="snap-start bg-black">
        <LoadMore onVisible={() => void feed.fetchNextPage()} loading={feed.isFetchingNextPage} hasMore={Boolean(feed.hasNextPage)} />
      </div>
    </div>
  );
}

export default function ReelsPage() {
  return (
    <Suspense>
      <ReelsContent />
    </Suspense>
  );
}
