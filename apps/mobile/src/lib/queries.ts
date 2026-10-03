import {
  QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import type { MeView, Page, PostView } from '@app/types';
import { ApiError, api } from './api';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
    },
  },
});

export const qk = {
  me: ['me'] as const,
  config: ['config'] as const,
  feed: (mode: string) => ['feed', mode] as const,
  post: (id: string) => ['post', id] as const,
  comments: (postId: string) => ['comments', postId] as const,
  profile: (username: string) => ['profile', username] as const,
  profilePosts: (username: string) => ['profilePosts', username] as const,
  hashtag: (tag: string) => ['hashtag', tag] as const,
  search: (q: string) => ['search', q] as const,
  suggestions: ['suggestions'] as const,
  trendingTags: ['trendingTags'] as const,
  explore: ['explore'] as const,
  conversations: (filter: string) => ['conversations', filter] as const,
  conversation: (id: string) => ['conversation', id] as const,
  messages: (id: string) => ['messages', id] as const,
  unreadMessages: ['unreadMessages'] as const,
  notifications: ['notifications'] as const,
  unreadNotifications: ['unreadNotifications'] as const,
  onboarding: ['onboarding'] as const,
  privacy: ['privacy'] as const,
};

/** The signed-in account, or null when signed out. */
export function useMe() {
  return useQuery({
    queryKey: qk.me,
    queryFn: async () => {
      try {
        return await api.get<MeView>('/auth/me');
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null;
        throw err;
      }
    },
    staleTime: 60_000,
  });
}

/** A cursor-paginated list endpoint as an infinite query. */
export function usePaged<T>(key: readonly unknown[], path: string, query: Record<string, string | number> = {}, enabled = true) {
  return useInfiniteQuery({
    queryKey: key,
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => api.get<Page<T>>(path, { ...query, limit: 20, cursor: pageParam }, signal),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

export function flatten<T>(data: InfiniteData<Page<T>> | undefined): T[] {
  return data ? data.pages.flatMap((page) => page.items) : [];
}

// ------------------------------------------------------------ post caches --

type PostUpdater = (post: PostView) => PostView | null;

function patchPost(post: PostView, id: string, update: PostUpdater): PostView | null {
  if (post.id === id) return update(post);
  if (post.quoted && !post.quoted.unavailable && post.quoted.post.id === id) {
    const inner = update(post.quoted.post);
    return { ...post, quoted: inner ? { unavailable: false, post: inner } : { unavailable: true } };
  }
  return post;
}

function isPost(value: unknown): value is PostView {
  return !!value && typeof value === 'object' && 'author' in value && 'counts' in value && 'viewer' in value;
}

/**
 * Apply a change to one post wherever it is cached: feeds, profiles, hashtags,
 * search results and the post's own screen. Returning null removes it.
 */
export function updatePostEverywhere(client: QueryClient, id: string, update: PostUpdater) {
  for (const query of client.getQueryCache().getAll()) {
    const data = query.state.data as unknown;
    if (!data || typeof data !== 'object') continue;
    if (isPost(data)) {
      const next = patchPost(data, id, update);
      if (next !== data && next) client.setQueryData(query.queryKey, next);
      continue;
    }
    const pages = (data as InfiniteData<Page<unknown>>).pages;
    if (!Array.isArray(pages)) continue;
    let changed = false;
    const nextPages = pages.map((page) => {
      if (!page || !Array.isArray(page.items)) return page;
      const items: unknown[] = [];
      for (const item of page.items) {
        if (!isPost(item)) {
          items.push(item);
          continue;
        }
        const next = patchPost(item, id, update);
        if (next !== item) changed = true;
        if (next) items.push(next);
      }
      return { ...page, items };
    });
    if (changed) client.setQueryData(query.queryKey, { ...(data as object), pages: nextPages });
  }
}

/** Like, unlike, bookmark and vote, applied optimistically and rolled back on failure. */
export function usePostActions() {
  const client = useQueryClient();

  const toggleLike = useMutation({
    mutationFn: (post: PostView) =>
      post.viewer.liked ? api.delete(`/posts/${post.id}/like`) : api.post(`/posts/${post.id}/like`),
    onMutate: (post) => {
      const liked = !post.viewer.liked;
      updatePostEverywhere(client, post.id, (p) => ({
        ...p,
        viewer: { ...p.viewer, liked },
        counts: { ...p.counts, likes: p.counts.likes === null ? null : Math.max(0, p.counts.likes + (liked ? 1 : -1)) },
      }));
      return post;
    },
    onError: (_err, post) => updatePostEverywhere(client, post.id, (p) => ({ ...p, viewer: post.viewer, counts: post.counts })),
  });

  const toggleBookmark = useMutation({
    mutationFn: (post: PostView) =>
      post.viewer.bookmarked ? api.delete(`/posts/${post.id}/bookmark`) : api.post(`/posts/${post.id}/bookmark`, {}),
    onMutate: (post) => {
      updatePostEverywhere(client, post.id, (p) => ({ ...p, viewer: { ...p.viewer, bookmarked: !post.viewer.bookmarked } }));
      return post;
    },
    onError: (_err, post) => updatePostEverywhere(client, post.id, (p) => ({ ...p, viewer: post.viewer })),
  });

  const vote = useMutation({
    mutationFn: ({ post, optionId }: { post: PostView; optionId: string }) =>
      api.post<PostView>(`/posts/${post.id}/poll/vote`, { optionId }),
    onSuccess: (updated, { post }) => {
      if (updated && isPost(updated)) updatePostEverywhere(client, post.id, () => updated);
      else void client.invalidateQueries({ queryKey: qk.post(post.id) });
    },
  });

  const remove = useMutation({
    mutationFn: (post: PostView) => api.delete(`/posts/${post.id}`),
    onSuccess: (_data, post) => updatePostEverywhere(client, post.id, () => null),
  });

  return { toggleLike, toggleBookmark, vote, remove };
}
