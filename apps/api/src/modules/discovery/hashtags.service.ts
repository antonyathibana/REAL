import { Prisma, utcNow, visiblePostSql, visiblePostWhere } from '@app/database';
import { normalizeHashtag, type HashtagView, type Page, type PostView } from '@app/types';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';
import { decodeKeyset, decodeOffset, encodeCursor, encodeKeyset, keysetOrder, keysetWhere, toPage } from '../../core/pagination';
import { hydrateOrdered } from '../posts/post.view';

const TAG_PATTERN = /^[\p{L}\p{M}\p{N}_]{1,50}$/u;

/** Normalise a tag taken from a URL, rejecting anything that is not a tag. */
export function parseTag(raw: string): string {
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // keep the raw value; the pattern check below will reject it
  }
  const tag = normalizeHashtag(decoded.trim());
  if (!TAG_PATTERN.test(tag)) throw Errors.badRequest('Invalid hashtag.');
  return tag;
}

interface TrendingRow {
  id: string;
  tag: string;
  post_count: number;
  recent: number;
  authors: number;
}

const TRENDING_KEY = 'hashtags:trending';

/**
 * Trending hashtags: tags used most in the last 24 hours, ranked by the
 * number of *distinct accounts* using them (so one account spamming a tag
 * cannot make it trend), with total volume as the tie-breaker. When the
 * platform is quiet it falls back to the all-time most used tags.
 */
async function trendingRows(): Promise<TrendingRow[]> {
  const cached = await deps.redis.get(TRENDING_KEY);
  if (cached) return JSON.parse(cached) as TrendingRow[];

  let rows = await deps.prisma.$queryRaw<TrendingRow[]>(Prisma.sql`
    SELECT h.id, h.tag, h.post_count, count(*)::int AS recent, count(DISTINCT p.author_id)::int AS authors
    FROM post_hashtags ph
    JOIN hashtags h ON h.id = ph.hashtag_id
    JOIN posts p ON p.id = ph.post_id
    JOIN users au ON au.id = p.author_id
    JOIN user_privacy apv ON apv.user_id = p.author_id
    WHERE ph.created_at > ${utcNow} - interval '24 hours'
      AND NOT h.is_blocked
      AND ${visiblePostSql(null)}
    GROUP BY h.id
    ORDER BY authors DESC, recent DESC, h.post_count DESC
    LIMIT 30
  `);
  if (rows.length < 10) {
    const have = new Set(rows.map((r) => r.id));
    const evergreen = await deps.prisma.hashtag.findMany({
      where: { isBlocked: false, postCount: { gt: 0 }, id: { notIn: [...have] } },
      orderBy: { postCount: 'desc' },
      take: 30 - rows.length,
      select: { id: true, tag: true, postCount: true },
    });
    rows = [...rows, ...evergreen.map((h) => ({ id: h.id, tag: h.tag, post_count: h.postCount, recent: 0, authors: 0 }))];
  }
  await deps.redis.set(TRENDING_KEY, JSON.stringify(rows), 'EX', 300);
  return rows;
}

async function followedTagIds(viewerId: string | null, ids: string[]): Promise<Set<string>> {
  if (!viewerId || ids.length === 0) return new Set();
  const rows = await deps.prisma.hashtagFollow.findMany({
    where: { userId: viewerId, hashtagId: { in: ids } },
    select: { hashtagId: true },
  });
  return new Set(rows.map((r) => r.hashtagId));
}

export async function getTrendingHashtags(viewerId: string | null, limit: number): Promise<HashtagView[]> {
  const rows = (await trendingRows()).slice(0, limit);
  const followed = await followedTagIds(
    viewerId,
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({ tag: r.tag, postCount: r.post_count, recentCount: r.recent, following: followed.has(r.id) }));
}

export async function invalidateTrendingHashtags(): Promise<void> {
  await deps.redis.del(TRENDING_KEY);
}

async function requireHashtag(tag: string) {
  const hashtag = await deps.prisma.hashtag.findUnique({
    where: { tag },
    select: { id: true, tag: true, postCount: true, isBlocked: true },
  });
  if (!hashtag || hashtag.isBlocked) throw Errors.notFound('Hashtag');
  return hashtag;
}

export async function getHashtag(tag: string, viewerId: string | null): Promise<HashtagView> {
  const hashtag = await requireHashtag(tag);
  const followed = await followedTagIds(viewerId, [hashtag.id]);
  return { tag: hashtag.tag, postCount: hashtag.postCount, following: followed.has(hashtag.id) };
}

export async function getHashtagViews(ids: string[], viewerId: string | null): Promise<HashtagView[]> {
  if (ids.length === 0) return [];
  const [rows, followed] = await Promise.all([
    deps.prisma.hashtag.findMany({ where: { id: { in: ids }, isBlocked: false }, select: { id: true, tag: true, postCount: true } }),
    followedTagIds(viewerId, ids),
  ]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => {
    const h = byId.get(id);
    return h ? [{ tag: h.tag, postCount: h.postCount, following: followed.has(id) }] : [];
  });
}

export async function listHashtagPosts(
  tag: string,
  viewerId: string | null,
  query: { cursor?: string; limit: number; sort: 'top' | 'recent' },
): Promise<Page<PostView>> {
  const hashtag = await requireHashtag(tag);

  if (query.sort === 'recent') {
    const rows = await deps.prisma.post.findMany({
      where: { AND: [{ hashtags: { some: { hashtagId: hashtag.id } } }, visiblePostWhere(viewerId), keysetWhere(decodeKeyset(query.cursor))] },
      orderBy: keysetOrder,
      take: query.limit + 1,
      select: { id: true, createdAt: true },
    });
    const page = toPage(rows, query.limit, encodeKeyset, (r) => r.id);
    return { items: await hydrateOrdered(page.items, viewerId), nextCursor: page.nextCursor };
  }

  // "Top": engagement with a gentle recency decay, so the page is not frozen
  // on one old viral post.
  const offset = decodeOffset(query.cursor, 500);
  const rows = await deps.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT p.id
    FROM post_hashtags ph
    JOIN posts p ON p.id = ph.post_id
    JOIN users au ON au.id = p.author_id
    JOIN user_privacy apv ON apv.user_id = p.author_id
    WHERE ph.hashtag_id = ${hashtag.id}::uuid AND ${visiblePostSql(viewerId)}
    ORDER BY (p.like_count + p.reaction_count + 2 * p.comment_count + 3 * p.repost_count + 3 * p.quote_count + 1)
             / power(extract(epoch FROM (${utcNow} - p.created_at)) / 86400.0 + 2, 0.8) DESC,
             p.created_at DESC, p.id DESC
    LIMIT ${query.limit + 1} OFFSET ${offset}
  `);
  const ids = rows.slice(0, query.limit).map((r) => r.id);
  return {
    items: await hydrateOrdered(ids, viewerId),
    nextCursor: rows.length > query.limit ? encodeCursor({ o: offset + query.limit }) : null,
  };
}

export async function followHashtag(userId: string, tag: string): Promise<HashtagView> {
  const hashtag = await requireHashtag(tag);
  await deps.prisma.hashtagFollow.createMany({ data: [{ userId, hashtagId: hashtag.id }], skipDuplicates: true });
  return { tag: hashtag.tag, postCount: hashtag.postCount, following: true };
}

export async function unfollowHashtag(userId: string, tag: string): Promise<HashtagView> {
  const hashtag = await requireHashtag(tag);
  await deps.prisma.hashtagFollow.deleteMany({ where: { userId, hashtagId: hashtag.id } });
  return { tag: hashtag.tag, postCount: hashtag.postCount, following: false };
}

/** Evergreen topics for Explore: the most used tags overall. */
export async function popularTopics(limit: number): Promise<{ tag: string; postCount: number }[]> {
  const key = `hashtags:topics:${limit}`;
  const cached = await deps.redis.get(key);
  if (cached) return JSON.parse(cached) as { tag: string; postCount: number }[];
  const rows = await deps.prisma.hashtag.findMany({
    where: { isBlocked: false, postCount: { gt: 0 } },
    orderBy: { postCount: 'desc' },
    take: limit,
    select: { tag: true, postCount: true },
  });
  await deps.redis.set(key, JSON.stringify(rows), 'EX', 600);
  return rows;
}
