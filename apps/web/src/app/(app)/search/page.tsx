'use client';

import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Hash, History, Search as SearchIcon, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { brand } from '@app/config/brand';
import type { SearchResults } from '@app/types';
import { LoadMore } from '@/components/feed';
import { PostCard, PostSkeleton } from '@/components/post/post-card';
import { RichText } from '@/components/rich-text';
import { PageHeader } from '@/components/shell';
import { Avatar, EmptyState, ErrorState, Tabs, UserName } from '@/components/ui';
import { UserRow } from '@/components/user';
import { api, errorMessage } from '@/lib/api';
import { formatCount, timeAgo } from '@/lib/format';
import { qk } from '@/lib/queries';

type Kind = 'all' | 'users' | 'posts' | 'hashtags' | 'comments';
const KINDS: { value: Kind; label: string }[] = [
  { value: 'all', label: 'Top' },
  { value: 'users', label: 'People' },
  { value: 'posts', label: 'Posts' },
  { value: 'hashtags', label: 'Hashtags' },
  { value: 'comments', label: 'Comments' },
];

function HashtagRow({ tag, postCount }: { tag: string; postCount: number }) {
  return (
    <Link href={`/hashtag/${encodeURIComponent(tag)}`} className="flex items-center gap-3 border-b border-border px-4 py-3 hover:bg-muted">
      <span className="inline-flex size-11 items-center justify-center rounded-full bg-primary-soft text-primary">
        <Hash className="size-5" aria-hidden />
      </span>
      <span>
        <span className="block font-semibold">#{tag}</span>
        <span className="text-sm text-fg-muted">{formatCount(postCount)} posts</span>
      </span>
    </Link>
  );
}

function CommentRow({ comment }: { comment: SearchResults['comments']['items'][number] }) {
  return (
    <Link href={`/post/${comment.postId}#comments`} className="flex gap-3 border-b border-border px-4 py-3 hover:bg-muted">
      <Avatar user={comment.author} size={36} />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-1.5 text-sm">
          <UserName user={comment.author} />
          <span className="text-fg-muted">
            replying to @{comment.postAuthor.username} · {timeAgo(comment.createdAt)}
          </span>
        </span>
        <RichText text={comment.content} className="mt-0.5 line-clamp-3 text-[15px]" />
      </span>
    </Link>
  );
}

function Results({ q, kind, onKind }: { q: string; kind: Kind; onKind: (k: Kind) => void }) {
  const overview = useQuery({
    queryKey: qk.search(q, 'all'),
    queryFn: () => api.get<SearchResults>('/search', { q, type: 'all' }),
    enabled: kind === 'all',
  });
  const list = useInfiniteQuery({
    // A different key from the overview query above: the two cache different shapes.
    queryKey: [...qk.search(q, kind), 'list'],
    queryFn: ({ pageParam }) => api.get<SearchResults>('/search', { q, type: kind, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (kind === 'all' ? undefined : (last[kind].nextCursor ?? undefined)),
    enabled: kind !== 'all',
  });

  const active = kind === 'all' ? overview : list;
  if (active.isLoading) return <div aria-busy="true">{[0, 1, 2].map((i) => <PostSkeleton key={i} />)}</div>;
  if (active.isError) return <ErrorState message={errorMessage(active.error)} onRetry={() => void active.refetch()} />;

  if (kind === 'all') {
    const data = overview.data!;
    const empty = data.users.items.length + data.posts.items.length + data.hashtags.items.length + data.comments.items.length === 0;
    if (empty) return <EmptyState icon={SearchIcon} title={`No results for “${q}”`} description="Check the spelling, or try a different word." />;
    const more = (target: Kind, label: string) => (
      <button type="button" onClick={() => onKind(target)} className="w-full border-b border-border px-4 py-3 text-left text-sm font-semibold text-primary hover:bg-muted">
        {label}
      </button>
    );
    return (
      <>
        {data.users.items.length > 0 && (
          <section aria-label="People">
            <h2 className="px-4 pb-1 pt-4 font-display text-lg font-semibold">People</h2>
            {data.users.items.map((user) => (
              <UserRow key={user.id} user={user} />
            ))}
            {data.users.nextCursor && more('users', 'See all people')}
          </section>
        )}
        {data.hashtags.items.length > 0 && (
          <section aria-label="Hashtags">
            <h2 className="px-4 pb-1 pt-4 font-display text-lg font-semibold">Hashtags</h2>
            {data.hashtags.items.map((tag) => (
              <HashtagRow key={tag.tag} tag={tag.tag} postCount={tag.postCount} />
            ))}
          </section>
        )}
        {data.posts.items.length > 0 && (
          <section aria-label="Posts">
            <h2 className="px-4 pb-1 pt-4 font-display text-lg font-semibold">Posts</h2>
            {data.posts.items.map((post) => (
              <PostCard key={post.id} post={post} />
            ))}
            {data.posts.nextCursor && more('posts', 'See all posts')}
          </section>
        )}
        {data.comments.items.length > 0 && (
          <section aria-label="Comments">
            <h2 className="px-4 pb-1 pt-4 font-display text-lg font-semibold">Comments</h2>
            {data.comments.items.map((comment) => (
              <CommentRow key={comment.id} comment={comment} />
            ))}
          </section>
        )}
      </>
    );
  }

  const pages = list.data?.pages ?? [];
  const count = pages.reduce((n, p) => n + p[kind].items.length, 0);
  if (count === 0) return <EmptyState icon={SearchIcon} title={`No ${KINDS.find((k) => k.value === kind)!.label.toLowerCase()} for “${q}”`} />;
  return (
    <>
      {kind === 'users' && pages.flatMap((p) => p.users.items).map((user) => <UserRow key={user.id} user={user} />)}
      {kind === 'posts' && pages.flatMap((p) => p.posts.items).map((post) => <PostCard key={post.id} post={post} />)}
      {kind === 'hashtags' && pages.flatMap((p) => p.hashtags.items).map((tag) => <HashtagRow key={tag.tag} tag={tag.tag} postCount={tag.postCount} />)}
      {kind === 'comments' && pages.flatMap((p) => p.comments.items).map((comment) => <CommentRow key={comment.id} comment={comment} />)}
      <LoadMore onVisible={() => void list.fetchNextPage()} loading={list.isFetchingNextPage} hasMore={Boolean(list.hasNextPage)} />
    </>
  );
}

/**
 * Recent searches are kept on this device only (localStorage). They are never
 * sent to the server, so there is no search history to leak or to subpoena,
 * and clearing them here really does clear them.
 */
const RECENT_KEY = `${brand.slug}:recent-searches`;
const RECENT_MAX = 8;

function readRecent(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string').slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

function writeRecent(list: string[]): void {
  try {
    if (list.length) localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX)));
    else localStorage.removeItem(RECENT_KEY);
  } catch {
    // Storage can be unavailable (private mode); recent searches are optional.
  }
}

function RecentSearches({ items, onPick, onRemove, onClear }: { items: string[]; onPick: (q: string) => void; onRemove: (q: string) => void; onClear: () => void }) {
  return (
    <section aria-label="Recent searches" className="px-4 py-3">
      <div className="flex items-center justify-between">
        <h2 className="font-display text-lg font-semibold">Recent</h2>
        <button type="button" onClick={onClear} className="rounded-full px-3 py-1.5 text-sm font-semibold text-primary hover:bg-primary-soft">
          Clear all
        </button>
      </div>
      <ul className="mt-1">
        {items.map((item) => (
          <li key={item} className="flex items-center gap-1">
            <button type="button" onClick={() => onPick(item)} className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-2.5 text-left hover:bg-muted">
              <History className="size-4 shrink-0 text-fg-muted" aria-hidden />
              <span className="truncate" dir="auto">
                {item}
              </span>
            </button>
            <button type="button" onClick={() => onRemove(item)} aria-label={`Remove “${item}” from recent searches`} className="inline-flex size-9 shrink-0 items-center justify-center rounded-full text-fg-muted hover:bg-muted hover:text-fg">
              <X className="size-4" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function SearchContent() {
  const params = useSearchParams();
  const router = useRouter();
  const q = (params.get('q') ?? '').trim();
  const kind = (KINDS.some((k) => k.value === params.get('type')) ? params.get('type') : 'all') as Kind;
  const [input, setInput] = useState(q);
  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => setInput(q), [q]);
  useEffect(() => setRecent(readRecent()), []);

  const updateRecent = (next: string[]) => {
    setRecent(next);
    writeRecent(next);
  };

  const navigate = (nextQ: string, nextKind: Kind) => {
    const search = new URLSearchParams();
    if (nextQ) {
      search.set('q', nextQ);
      updateRecent([nextQ, ...recent.filter((r) => r.toLowerCase() !== nextQ.toLowerCase())].slice(0, RECENT_MAX));
    }
    if (nextKind !== 'all') search.set('type', nextKind);
    router.replace(`/search?${search.toString()}`);
  };

  return (
    <>
      <PageHeader title="Search">
        <form
          role="search"
          className="px-4 pb-2"
          onSubmit={(e) => {
            e.preventDefault();
            navigate(input.trim(), kind);
          }}
        >
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-fg-muted" aria-hidden />
            <input
              type="search"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Search people, posts, hashtags and comments"
              aria-label="Search"
              // eslint-disable-next-line jsx-a11y/no-autofocus
              autoFocus={!q}
              maxLength={100}
              className="h-11 w-full rounded-full bg-muted pl-11 pr-4 text-[15px] focus:bg-surface focus:outline-2 focus:outline-primary"
            />
          </div>
        </form>
        {q && <Tabs label="Result type" tabs={KINDS} value={kind} onChange={(k) => navigate(q, k)} className="border-b-0" />}
      </PageHeader>
      {q ? (
        <Results key={`${q}:${kind}`} q={q} kind={kind} onKind={(k) => navigate(q, k)} />
      ) : recent.length > 0 ? (
        <RecentSearches items={recent} onPick={(item) => navigate(item, 'all')} onRemove={(item) => updateRecent(recent.filter((r) => r !== item))} onClear={() => updateRecent([])} />
      ) : (
        <EmptyState icon={SearchIcon} title={`Search ${brand.name}`} description="Find people, posts, hashtags and conversations in any language." />
      )}
    </>
  );
}

export default function SearchPage() {
  return (
    <Suspense>
      <SearchContent />
    </Suspense>
  );
}
