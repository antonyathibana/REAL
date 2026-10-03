'use client';

import {
  useInfiniteQuery,
  useQuery,
  type InfiniteData,
  type QueryClient,
  type QueryKey,
} from '@tanstack/react-query';
import type { MeView, Page, PostView, PublicConfig } from '@app/types';
import { AUTH_MARKER_COOKIE, ApiError, api, readCookie } from './api';

/** Query keys, in one place so invalidation can never mistype one. */
export const qk = {
  me: ['me'] as const,
  publicConfig: ['public-config'] as const,
  feed: (mode: string) => ['feed', mode] as const,
  post: (id: string) => ['post', id] as const,
  comments: (postId: string) => ['comments', postId] as const,
  replies: (commentId: string) => ['replies', commentId] as const,
  profile: (username: string) => ['profile', username] as const,
  profilePosts: (username: string, tab: string) => ['profile-posts', username, tab] as const,
  connections: (username: string, kind: string) => ['connections', username, kind] as const,
  explore: ['explore'] as const,
  trendingTags: ['trending-tags'] as const,
  suggestions: ['suggestions'] as const,
  hashtag: (tag: string) => ['hashtag', tag] as const,
  hashtagPosts: (tag: string, sort: string) => ['hashtag-posts', tag, sort] as const,
  search: (q: string, type: string) => ['search', q, type] as const,
  notifications: (filter: string) => ['notifications', filter] as const,
  notificationCount: ['notification-count'] as const,
  conversations: (filter: string) => ['conversations', filter] as const,
  conversation: (id: string) => ['conversation', id] as const,
  messages: (conversationId: string) => ['messages', conversationId] as const,
  messageCounts: ['message-counts'] as const,
  bookmarks: (collectionId: string | null) => ['bookmarks', collectionId ?? 'all'] as const,
  collections: ['collections'] as const,
  stories: ['stories'] as const,
  followRequests: ['follow-requests'] as const,
  settings: ['settings'] as const,
  privacy: ['privacy'] as const,
  sessions: ['sessions'] as const,
  loginActivity: ['login-activity'] as const,
  verification: ['verification'] as const,
  admin: (...parts: (string | number | undefined)[]) => ['admin', ...parts] as const,
};

/**
 * The signed-in account, or null for a visitor. The request is skipped
 * entirely when the session marker cookie is absent.
 */
export function useMe() {
  return useQuery({
    queryKey: qk.me,
    queryFn: async (): Promise<MeView | null> => {
      if (readCookie(AUTH_MARKER_COOKIE) === null) return null;
      try {
        return await api.get<MeView>('/auth/me');
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null;
        throw err;
      }
    },
    staleTime: 60_000,
    retry: false,
  });
}

export function usePublicConfig() {
  return useQuery({
    queryKey: qk.publicConfig,
    queryFn: () => api.get<PublicConfig>('/config/public'),
    staleTime: 5 * 60_000,
  });
}

type Params = Record<string, string | number | boolean | null | undefined>;

/** Cursor-paginated list backed by an endpoint returning `Page<T>`. */
export function useInfiniteList<T>(key: QueryKey, path: string, params: Params = {}, options: { enabled?: boolean; staleTime?: number } = {}) {
  return useInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam, signal }) => api.get<Page<T>>(path, { ...params, cursor: pageParam }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: options.enabled,
    staleTime: options.staleTime ?? 30_000,
  });
}

export function flatten<T>(data: InfiniteData<Page<T>> | undefined): T[] {
  return data ? data.pages.flatMap((p) => p.items) : [];
}

// ------------------------------------------------- optimistic post updates --

function isPost(value: unknown): value is PostView {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    'counts' in value &&
    'viewer' in value &&
    'author' in value
  );
}

/**
 * Apply `fn` to every copy of a post, wherever it sits inside a cached value
 * (feeds, search results, explore, profile tabs, the post page, quotes).
 * Returns the same reference when nothing changed, so React Query skips the
 * re-render.
 */
function mapPosts<T>(value: T, postId: string, fn: (post: PostView) => PostView | null, depth = 0): T {
  if (depth > 7 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    let changed = false;
    const next: unknown[] = [];
    for (const item of value) {
      if (isPost(item) && item.id === postId) {
        const updated = fn(item);
        changed = true;
        if (updated) next.push(updated);
        continue;
      }
      const mapped = mapPosts(item, postId, fn, depth + 1);
      if (mapped !== item) changed = true;
      next.push(mapped);
    }
    return (changed ? next : value) as T;
  }
  if (isPost(value) && value.id === postId) return (fn(value) ?? value) as T;
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const mapped = mapPosts(child, postId, fn, depth + 1);
    if (mapped !== child) changed = true;
    out[key] = mapped;
  }
  return (changed ? out : value) as T;
}

const POST_BEARING = new Set([
  'feed', 'post', 'profile-posts', 'explore', 'hashtag-posts', 'search', 'bookmarks', 'reels',
]);

type Snapshot = [QueryKey, unknown][];

/** Update a post everywhere in the cache. Returns a snapshot for rollback. */
export function updatePostEverywhere(qc: QueryClient, postId: string, fn: (post: PostView) => PostView | null): Snapshot {
  const snapshot: Snapshot = [];
  for (const [key, data] of qc.getQueriesData({ predicate: (q) => POST_BEARING.has(String(q.queryKey[0])) })) {
    const next = mapPosts(data, postId, fn);
    if (next !== data) {
      snapshot.push([key, data]);
      qc.setQueryData(key, next);
    }
  }
  return snapshot;
}

export function restoreSnapshot(qc: QueryClient, snapshot: Snapshot): void {
  for (const [key, data] of snapshot) qc.setQueryData(key, data);
}

/** Put a new item at the top of an infinite list, if that list is cached. */
export function prependToList<T>(qc: QueryClient, key: QueryKey, item: T): void {
  qc.setQueryData<InfiniteData<Page<T>>>(key, (data) => {
    if (!data || data.pages.length === 0) return data;
    const [first, ...rest] = data.pages;
    return { ...data, pages: [{ ...first!, items: [item, ...first!.items] }, ...rest] };
  });
}
