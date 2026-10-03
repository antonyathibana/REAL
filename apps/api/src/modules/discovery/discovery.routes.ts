import { z } from 'zod';
import { MAX_SEARCH_OFFSET, type SearchHit } from '@app/search';
import {
  cursorQuery,
  hashtagPostsQuery,
  searchQuery,
  type CommentView,
  type ExploreView,
  type Page,
  type SearchResults,
  type UserSummary,
} from '@app/types';
import { deps } from '../../core/deps';
import { createModuleRouter } from '../../core/http';
import { decodeOffset, encodeCursor } from '../../core/pagination';
import { getConfig } from '../../core/runtime-config';
import { toUserListItems, toUserSummary, userListSelect, userSummarySelect } from '../../core/users';
import { commentSelect, toCommentViews } from '../comments/comments.service';
import { getFollowingFeed, getForYouFeed, getGlobalFeed, getHomeFeed, getRecommendedFeed } from '../feed/feed.service';
import { suggestUsers } from '../graph/graph.service';
import { hydrateOrdered } from '../posts/post.view';
import {
  followHashtag,
  getHashtag,
  getHashtagViews,
  getTrendingHashtags,
  listHashtagPosts,
  parseTag,
  popularTopics,
  unfollowHashtag,
} from './hashtags.service';

// -------------------------------------------------------------------- feed --

const feed = createModuleRouter('feed', '/feed');

feed.route({
  method: 'get',
  path: '/following',
  summary: 'Following feed: posts and reposts from accounts you follow, newest first',
  query: cursorQuery,
  handler: ({ userId, query }) => getFollowingFeed(userId, query),
});

feed.route({
  method: 'get',
  path: '/for-you',
  summary: 'For You feed: ranked by recency, relationship, engagement, quality, interests and feedback',
  description: 'Paginated over a ranked snapshot. Omit `cursor` to refresh and get a new ranking.',
  query: cursorQuery,
  handler: async ({ userId, query }) =>
    // Operational kill-switch: with ranking off, For You degrades to Following.
    (await getConfig('feed.forYou.enabled')) ? getForYouFeed(userId, query) : getFollowingFeed(userId, query),
});

feed.route({
  method: 'get',
  path: '/home',
  summary: 'Home feed: photos and videos from people you follow, your campus and your communities',
  description:
    'Ranked like For You, restricted to photo and video posts, with your college and the communities you joined as ' +
    'extra sources (in that order after the people you follow). Text discussions belong in communities. ' +
    'Omit `cursor` to refresh and get a new ranking.',
  query: cursorQuery,
  handler: async ({ userId, query }) =>
    // Same kill-switch as For You: with ranking off, Home degrades to Following's photos and videos.
    (await getConfig('feed.forYou.enabled')) ? getHomeFeed(userId, query) : getFollowingFeed(userId, query, { visualOnly: true }),
});

feed.route({
  method: 'get',
  path: '/trending',
  summary: 'Trending feed: public posts ranked by engagement velocity',
  query: cursorQuery,
  handler: ({ viewerId, query }) => getGlobalFeed('trending', viewerId, query),
});

// ------------------------------------------------------------------- reels --

const reels = createModuleRouter('reels', '/reels');

reels.route({
  method: 'get',
  path: '/feed',
  summary: 'Vertical short-video feed',
  query: cursorQuery,
  handler: ({ viewerId, query }) => getGlobalFeed('reels', viewerId, query),
});

// ---------------------------------------------------------------- hashtags --

const hashtags = createModuleRouter('hashtags', '/hashtags');
const tagParams = z.object({ tag: z.string().min(1).max(200) });

hashtags.route({
  method: 'get',
  path: '/trending',
  summary: 'Trending hashtags (last 24 hours, ranked by distinct accounts)',
  query: z.object({ limit: z.coerce.number().int().min(1).max(30).default(10) }),
  handler: ({ viewerId, query }) => getTrendingHashtags(viewerId, query.limit),
});

hashtags.route({
  method: 'get',
  path: '/:tag',
  summary: 'A hashtag and whether you follow it',
  params: tagParams,
  handler: ({ params, viewerId }) => getHashtag(parseTag(params.tag), viewerId),
});

hashtags.route({
  method: 'get',
  path: '/:tag/posts',
  summary: 'Posts using a hashtag (top or recent)',
  params: tagParams,
  query: hashtagPostsQuery,
  handler: ({ params, query, viewerId }) => listHashtagPosts(parseTag(params.tag), viewerId, query),
});

hashtags.route({
  method: 'post',
  path: '/:tag/follow',
  summary: 'Follow a hashtag',
  params: tagParams,
  handler: ({ params, userId }) => followHashtag(userId, parseTag(params.tag)),
});

hashtags.route({
  method: 'delete',
  path: '/:tag/follow',
  summary: 'Unfollow a hashtag',
  params: tagParams,
  handler: ({ params, userId }) => unfollowHashtag(userId, parseTag(params.tag)),
});

// ----------------------------------------------------------------- explore --

const explore = createModuleRouter('explore', '/explore');

explore.route({
  method: 'get',
  path: '',
  summary: 'Explore: trending posts and hashtags, suggested accounts, popular videos, topics',
  handler: async ({ viewerId }): Promise<ExploreView> => {
    const [trendingPosts, trendingHashtags, suggestedCreators, suggestedUsers, popularVideos, topics] = await Promise.all([
      getGlobalFeed('trending', viewerId, { limit: 10 }),
      getTrendingHashtags(viewerId, 10),
      suggestUsers(viewerId, 8, 'creators'),
      suggestUsers(viewerId, 8),
      getGlobalFeed('videos', viewerId, { limit: 8 }),
      popularTopics(12),
    ]);
    return {
      trendingPosts: trendingPosts.items,
      trendingHashtags,
      suggestedCreators,
      suggestedUsers,
      popularVideos: popularVideos.items,
      topics,
    };
  },
});

explore.route({
  method: 'get',
  path: '/recommended',
  summary: 'Recommended posts from outside your network (ranked)',
  query: cursorQuery,
  handler: ({ userId, query }) => getRecommendedFeed(userId, query),
});

// ------------------------------------------------------------------ search --

const search = createModuleRouter('search', '/search');

function pageFromHits<T>(items: T[], hits: SearchHit[], offset: number, limit: number): Page<T> {
  const hasMore = hits.length > limit && offset + limit < MAX_SEARCH_OFFSET;
  return { items, nextCursor: hasMore ? encodeCursor({ o: offset + limit }) : null };
}

const emptyPage = <T>(): Page<T> => ({ items: [], nextCursor: null });

async function searchUsers(q: string, viewerId: string | null, limit: number, offset: number) {
  const hits = await deps.search.searchUsers({ q, viewerId, limit: limit + 1, offset });
  const ids = hits.slice(0, limit).map((h) => h.id);
  const rows = ids.length ? await deps.prisma.user.findMany({ where: { id: { in: ids }, status: 'ACTIVE' }, select: userListSelect }) : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ordered = ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  return pageFromHits(await toUserListItems(ordered, viewerId), hits, offset, limit);
}

async function searchPosts(q: string, viewerId: string | null, limit: number, offset: number) {
  const hits = await deps.search.searchPosts({ q, viewerId, limit: limit + 1, offset });
  const ids = hits.slice(0, limit).map((h) => h.id);
  // Hydration re-checks visibility, so a stale or external index cannot leak a post.
  return pageFromHits(await hydrateOrdered(ids, viewerId), hits, offset, limit);
}

async function searchHashtags(q: string, viewerId: string | null, limit: number, offset: number) {
  const hits = await deps.search.searchHashtags({ q, viewerId, limit: limit + 1, offset });
  const ids = hits.slice(0, limit).map((h) => h.id);
  return pageFromHits(await getHashtagViews(ids, viewerId), hits, offset, limit);
}

async function searchComments(q: string, viewerId: string | null, limit: number, offset: number) {
  const hits = await deps.search.searchComments({ q, viewerId, limit: limit + 1, offset });
  const ids = hits.slice(0, limit).map((h) => h.id);
  const rows = ids.length
    ? await deps.prisma.comment.findMany({
        where: { id: { in: ids }, deletedAt: null, status: 'ACTIVE' },
        select: { ...commentSelect, post: { select: { author: { select: userSummarySelect } } } },
      })
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ordered = ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  const views = await toCommentViews(ordered, viewerId);
  const items: (CommentView & { postAuthor: UserSummary })[] = views.map((view, index) => ({
    ...view,
    postAuthor: toUserSummary(ordered[index]!.post.author),
  }));
  return pageFromHits(items, hits, offset, limit);
}

search.route({
  method: 'get',
  path: '',
  summary: 'Search users, posts, hashtags and comments',
  description: '`type=all` returns a short preview of each kind; a specific type returns a paginated list.',
  rateLimit: 'search',
  query: searchQuery,
  handler: async ({ query, viewerId }): Promise<SearchResults> => {
    const { q, type, limit } = query;
    if (type === 'all') {
      const [users, posts, hashtags, comments] = await Promise.all([
        searchUsers(q, viewerId, 5, 0),
        searchPosts(q, viewerId, Math.min(limit, 10), 0),
        searchHashtags(q, viewerId, 5, 0),
        searchComments(q, viewerId, 5, 0),
      ]);
      return { users, posts, hashtags, comments };
    }
    const offset = decodeOffset(query.cursor, MAX_SEARCH_OFFSET);
    return {
      users: type === 'users' ? await searchUsers(q, viewerId, limit, offset) : emptyPage(),
      posts: type === 'posts' ? await searchPosts(q, viewerId, limit, offset) : emptyPage(),
      hashtags: type === 'hashtags' ? await searchHashtags(q, viewerId, limit, offset) : emptyPage(),
      comments: type === 'comments' ? await searchComments(q, viewerId, limit, offset) : emptyPage(),
    };
  },
});

export const feedRouter = feed.router;
export const reelsRouter = reels.router;
export const hashtagsRouter = hashtags.router;
export const exploreRouter = explore.router;
export const searchRouter = search.router;
