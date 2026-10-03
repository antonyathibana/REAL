'use client';

import type { QueryKey } from '@tanstack/react-query';
import { Inbox, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { PostView } from '@app/types';
import { api, errorMessage } from '@/lib/api';
import { flatten, useInfiniteList, useMe } from '@/lib/queries';
import { Composer } from './post/composer';
import { PostCard, PostSkeleton } from './post/post-card';
import { Button, Dialog, EmptyState, ErrorState, Spinner } from './ui';

/**
 * Calls `onVisible` when the sentinel scrolls into view. Loading the next
 * page a screen early keeps scrolling continuous.
 */
export function LoadMore({ onVisible, loading, hasMore }: { onVisible: () => void; loading: boolean; hasMore: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const callback = useRef(onVisible);
  callback.current = onVisible;

  useEffect(() => {
    const el = ref.current;
    if (!el || !hasMore) return;
    const observer = new IntersectionObserver((entries) => entries[0]?.isIntersecting && callback.current(), { rootMargin: '600px 0px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore]);

  if (!hasMore) return null;
  return (
    <div ref={ref} className="flex justify-center py-6">
      {loading ? <Spinner label="Loading more" /> : <Button variant="ghost" onClick={onVisible}>Load more</Button>}
    </div>
  );
}

/** Report impressions in small batches as posts scroll into view. */
function useViewTracking(enabled: boolean) {
  const queue = useRef(new Set<string>());
  const sent = useRef(new Set<string>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const observer = useRef<IntersectionObserver | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const flush = () => {
      timer.current = null;
      const postIds = [...queue.current].slice(0, 50);
      queue.current.clear();
      if (postIds.length) api.post('/posts/views', { postIds }).catch(() => undefined);
    };
    observer.current = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.postId;
          if (!entry.isIntersecting || !id || sent.current.has(id)) continue;
          sent.current.add(id);
          queue.current.add(id);
          timer.current ??= setTimeout(flush, 2500);
        }
      },
      { threshold: 0.5 },
    );
    return () => {
      observer.current?.disconnect();
      if (timer.current) clearTimeout(timer.current);
      flush();
    };
  }, [enabled]);

  return (root: HTMLElement | null) => {
    if (!root || !observer.current) return;
    root.querySelectorAll<HTMLElement>('[data-post-id]').forEach((el) => observer.current?.observe(el));
  };
}

export interface PostFeedProps {
  queryKey: QueryKey;
  path: string;
  params?: Record<string, string | number | boolean | undefined>;
  emptyIcon?: LucideIcon;
  emptyTitle: string;
  emptyDescription?: string;
  emptyAction?: ReactNode;
  autoPlay?: boolean;
  enabled?: boolean;
}

/** Infinite, cursor-paginated list of posts with skeleton, empty and error states. */
export function PostFeed({ queryKey, path, params, emptyIcon = Inbox, emptyTitle, emptyDescription, emptyAction, autoPlay, enabled }: PostFeedProps) {
  const me = useMe().data;
  const query = useInfiniteList<PostView>(queryKey, path, params, { enabled });
  const posts = flatten(query.data);
  const observe = useViewTracking(Boolean(me));
  const listRef = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<PostView | null>(null);

  useEffect(() => {
    observe(listRef.current);
  });

  if (query.isLoading) {
    return (
      <div aria-busy="true" aria-label="Loading posts">
        {Array.from({ length: 4 }, (_, i) => (
          <PostSkeleton key={i} />
        ))}
      </div>
    );
  }
  if (query.isError && posts.length === 0) return <ErrorState message={errorMessage(query.error)} onRetry={() => void query.refetch()} />;
  if (posts.length === 0) return <EmptyState icon={emptyIcon} title={emptyTitle} description={emptyDescription} action={emptyAction} />;

  // The same post can legitimately appear twice across snapshots; show it once.
  const seen = new Set<string>();
  const unique = posts.filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)));

  return (
    <>
      <div ref={listRef} role="feed" aria-busy={query.isFetchingNextPage}>
        {unique.map((post) => (
          <PostCard key={post.id} post={post} autoPlay={autoPlay} onEdit={setEditing} />
        ))}
      </div>
      <LoadMore onVisible={() => void query.fetchNextPage()} loading={query.isFetchingNextPage} hasMore={Boolean(query.hasNextPage)} />
      {!query.hasNextPage && unique.length > 5 && <p className="py-8 text-center text-sm text-fg-muted">You’re all caught up.</p>}
      <Dialog open={editing !== null} onClose={() => setEditing(null)} title="Edit post" size="lg">
        {editing && <Composer key={editing.id} editing={editing} compact autoFocus onDone={() => setEditing(null)} />}
      </Dialog>
    </>
  );
}
