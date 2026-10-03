import { randomUUID } from 'node:crypto';
import { feedConfig } from '@app/config';
import { Prisma, notMutedSql, sqlTimestamp, utcNow, visiblePostSql } from '@app/database';
import {
  diversify,
  runFeedPipeline,
  type CandidateSource,
  type FeedCandidate,
  type RankReason,
  type ScoredCandidate,
  type ViewerContext,
} from '@app/feed';
import type { Page, PostView } from '@app/types';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';
import { feedGenerations } from '../../core/metrics';
import { decodeCursor, decodeKeyset, encodeCursor, encodeKeyset } from '../../core/pagination';
import { loadUserSummaries } from '../../core/users';
import { hydratePosts, withFeedContext } from '../posts/post.view';

/**
 * FeedService — four feed modes, none of them random:
 *
 *   Following  strictly chronological posts and reposts from followed accounts.
 *   For You    ranked: candidate generation -> filtering -> ranking ->
 *              diversity -> safety -> final feed (see packages/feed).
 *   Home       the mobile Home tab: the For You pipeline restricted to photos
 *              and videos, with two extra sources — the viewer's campus and
 *              the communities they joined — ranked in that order after the
 *              people they follow.
 *   Trending   global engagement velocity with time decay.
 *
 * Ranked feeds are paginated over a cached snapshot, so scrolling never
 * reshuffles or repeats posts, and a refresh produces a fresh ranking.
 */

interface PageQuery {
  cursor?: string;
  limit: number;
}

type RankedMode = 'for-you' | 'recommended' | 'home';

/** Home shows photos and videos only; discussions live in communities. */
const visualOnlySql = Prisma.sql`AND p.type IN ('IMAGE', 'VIDEO', 'REEL')`;


// ================================================================ Following ==

interface TimelineRow {
  post_id: string;
  sort_at: Date;
  reposter_id: string | null;
}

export async function getFollowingFeed(viewerId: string, query: PageQuery, options: { visualOnly?: boolean } = {}): Promise<Page<PostView>> {
  const cursor = decodeKeyset(query.cursor);
  const visual = options.visualOnly ? visualOnlySql : Prisma.empty;
  const take = query.limit + 1;
  const notHidden = Prisma.sql`NOT EXISTS (SELECT 1 FROM post_hides ph WHERE ph.post_id = p.id AND ph.user_id = ${viewerId}::uuid)`;
  const following = Prisma.sql`EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ${viewerId}::uuid AND f.following_id = p.author_id)`;

  const [originals, reposts] = await Promise.all([
    deps.prisma.$queryRaw<TimelineRow[]>(Prisma.sql`
      SELECT p.id AS post_id, p.created_at AS sort_at, NULL::uuid AS reposter_id
      FROM posts p
      JOIN users au ON au.id = p.author_id
      JOIN user_privacy apv ON apv.user_id = p.author_id
      WHERE (p.author_id = ${viewerId}::uuid OR ${following})
        AND ${visiblePostSql(viewerId)}
        AND ${notMutedSql(viewerId, Prisma.sql`p.author_id`)}
        AND ${notHidden}
        ${visual}
        ${cursor ? Prisma.sql`AND (p.created_at, p.id) < (${sqlTimestamp(cursor.createdAt)}, ${cursor.id}::uuid)` : Prisma.empty}
      ORDER BY p.created_at DESC, p.id DESC
      LIMIT ${take}
    `),
    // A repost surfaces a post from outside the viewer's network, once, at the
    // time of the most recent repost by someone they follow.
    deps.prisma.$queryRaw<TimelineRow[]>(Prisma.sql`
      SELECT r.post_id, r.created_at AS sort_at, r.user_id AS reposter_id
      FROM reposts r
      JOIN follows rf ON rf.following_id = r.user_id AND rf.follower_id = ${viewerId}::uuid
      JOIN posts p ON p.id = r.post_id
      JOIN users au ON au.id = p.author_id
      JOIN user_privacy apv ON apv.user_id = p.author_id
      WHERE p.author_id <> ${viewerId}::uuid
        AND NOT ${following}
        AND NOT EXISTS (
          SELECT 1 FROM reposts r2
          JOIN follows f2 ON f2.following_id = r2.user_id AND f2.follower_id = ${viewerId}::uuid
          WHERE r2.post_id = r.post_id AND (r2.created_at, r2.id) > (r.created_at, r.id)
        )
        AND ${visiblePostSql(viewerId)}
        AND ${notMutedSql(viewerId, Prisma.sql`p.author_id`)}
        AND ${notMutedSql(viewerId, Prisma.sql`r.user_id`)}
        AND ${notHidden}
        ${visual}
        ${cursor ? Prisma.sql`AND (r.created_at, r.post_id) < (${sqlTimestamp(cursor.createdAt)}, ${cursor.id}::uuid)` : Prisma.empty}
      ORDER BY r.created_at DESC, r.post_id DESC
      LIMIT ${take}
    `),
  ]);

  const merged = [...originals, ...reposts].sort(
    (a, b) => b.sort_at.getTime() - a.sort_at.getTime() || (a.post_id < b.post_id ? 1 : a.post_id > b.post_id ? -1 : 0),
  );
  const pageRows = merged.slice(0, query.limit);
  const hasMore = merged.length > query.limit;

  const [posts, reposters] = await Promise.all([
    hydratePosts(
      pageRows.map((r) => r.post_id),
      viewerId,
    ),
    loadUserSummaries(pageRows.flatMap((r) => (r.reposter_id ? [r.reposter_id] : []))),
  ]);
  const items: PostView[] = [];
  for (const row of pageRows) {
    const post = posts.get(row.post_id);
    if (post) items.push(withFeedContext(post, { repostedBy: row.reposter_id ? (reposters.get(row.reposter_id) ?? null) : null }));
  }
  const last = pageRows[pageRows.length - 1];
  return { items, nextCursor: hasMore && last ? encodeKeyset({ createdAt: last.sort_at, id: last.post_id }) : null };
}

// ================================================================== For You ==

interface CandidateRow {
  id: string;
  source: CandidateSource;
  proof: number;
  reposter_id: string | null;
  author_id: string;
  created_at: Date;
  type: string;
  content_length: number;
  has_link: boolean;
  is_sensitive: boolean;
  like_count: number;
  reaction_count: number;
  comment_count: number;
  repost_count: number;
  quote_count: number;
  bookmark_count: number;
  view_count: number;
  hide_count: number;
  has_media: boolean;
  hashtag_ids: string[] | null;
  author_verified: boolean;
  author_age_days: number;
  author_strikes: number;
  under_review: boolean;
}

/** Stage 1 — Candidate generation: several independent sources, each bounded. */
async function generateCandidates(viewerId: string, mode: RankedMode): Promise<FeedCandidate[]> {
  const outOfNetworkOnly = mode === 'recommended';
  const home = mode === 'home';
  // Applied inside each source as well as at the end, so a burst of text posts
  // cannot use up a source's quota before any photo is reached.
  const visual = home ? visualOnlySql : Prisma.empty;
  const inWindow = Prisma.sql`${utcNow} - make_interval(hours => ${feedConfig.inNetworkWindowHours}::int)`;
  const outWindow = Prisma.sql`${utcNow} - make_interval(hours => ${feedConfig.outOfNetworkWindowHours}::int)`;
  const trendWindow = Prisma.sql`${utcNow} - make_interval(hours => ${feedConfig.trendingWindowHours}::int)`;
  const campusWindow = Prisma.sql`${utcNow} - make_interval(hours => ${feedConfig.campusWindowHours}::int)`;
  const per = Math.floor(feedConfig.candidateLimit / 4);

  // Home only: verified students of the viewer's own college, and the
  // communities the viewer joined. Visibility is re-checked below for both.
  // Home is "what people from my campus are posting": apart from the people
  // the viewer chose to follow, every post must come from their own college.
  const sameCampusOrFollowed = Prisma.sql`AND (
    c.source = 'in_network'
    OR EXISTS (
      SELECT 1 FROM college_memberships am
      WHERE am.user_id = p.author_id
        AND am.college_id = (SELECT college_id FROM college_memberships WHERE user_id = ${viewerId}::uuid)
    )
  )`;

  const campusSources = home
    ? Prisma.sql`
      (SELECT p.id, 'campus'::text, 0, NULL::uuid
         FROM posts p
         JOIN college_memberships cm ON cm.user_id = p.author_id
        WHERE cm.college_id = (SELECT college_id FROM college_memberships WHERE user_id = ${viewerId}::uuid)
          AND p.created_at > ${campusWindow} AND p.status = 'ACTIVE' AND p.deleted_at IS NULL ${visual}
        ORDER BY p.created_at DESC LIMIT ${per})
      UNION ALL
      (SELECT p.id, 'community'::text, 0, NULL::uuid
         FROM posts p
        WHERE p.community_id IN (SELECT community_id FROM community_members WHERE user_id = ${viewerId}::uuid)
          AND p.created_at > ${campusWindow} AND p.status = 'ACTIVE' AND p.deleted_at IS NULL ${visual}
        ORDER BY p.created_at DESC LIMIT ${per})
      UNION ALL`
    : Prisma.empty;

  const inNetwork = outOfNetworkOnly
    ? Prisma.empty
    : Prisma.sql`
      (SELECT p.id, 'in_network'::text AS source, 0 AS proof, NULL::uuid AS reposter_id
         FROM posts p
        WHERE p.author_id IN (SELECT id FROM following) AND p.created_at > ${inWindow} AND p.deleted_at IS NULL ${visual}
        ORDER BY p.created_at DESC LIMIT ${per * 2})
      UNION ALL
      (SELECT r.post_id, 'in_network'::text, 0, r.user_id
         FROM reposts r
        WHERE r.user_id IN (SELECT id FROM following) AND r.created_at > ${inWindow}
        ORDER BY r.created_at DESC LIMIT ${Math.floor(per / 2)})
      UNION ALL`;

  const rows = await deps.prisma.$queryRaw<CandidateRow[]>(Prisma.sql`
    WITH following AS (
      SELECT following_id AS id FROM follows WHERE follower_id = ${viewerId}::uuid
    ),
    topics AS (
      SELECT hashtag_id FROM hashtag_follows WHERE user_id = ${viewerId}::uuid
      UNION
      (SELECT hashtag_id FROM user_interests WHERE user_id = ${viewerId}::uuid ORDER BY score DESC LIMIT 25)
    ),
    engagement AS (
      SELECT post_id, user_id FROM post_likes WHERE user_id IN (SELECT id FROM following) AND created_at > ${outWindow}
      UNION ALL
      SELECT post_id, user_id FROM reposts WHERE user_id IN (SELECT id FROM following) AND created_at > ${outWindow}
      UNION ALL
      SELECT post_id, author_id FROM comments WHERE author_id IN (SELECT id FROM following) AND created_at > ${outWindow} AND deleted_at IS NULL
    ),
    -- Column names are declared here, not inferred from the first UNION
    -- branch: that branch differs between the For You and Recommended modes.
    candidates (id, source, proof, reposter_id) AS (
      ${inNetwork}
      ${campusSources}
      (SELECT e.post_id, 'social_proof'::text, count(DISTINCT e.user_id)::int, NULL::uuid
         FROM engagement e GROUP BY e.post_id ORDER BY count(DISTINCT e.user_id) DESC LIMIT ${per})
      UNION ALL
      (SELECT ph.post_id, 'interest'::text, 0, NULL::uuid
         FROM post_hashtags ph
        WHERE ph.hashtag_id IN (SELECT hashtag_id FROM topics) AND ph.created_at > ${outWindow}
        ORDER BY ph.created_at DESC LIMIT ${per})
      UNION ALL
      (SELECT p.id, 'trending'::text, 0, NULL::uuid
         FROM posts p
        WHERE p.created_at > ${trendWindow} AND p.visibility = 'PUBLIC' AND p.status = 'ACTIVE' AND p.deleted_at IS NULL ${visual}
        ORDER BY p.trending_score DESC, p.created_at DESC LIMIT ${per})
    )
    SELECT c.id, c.source, c.proof, c.reposter_id,
           p.author_id, p.created_at, p.type::text AS type,
           char_length(p.content) AS content_length,
           (p.link_url IS NOT NULL) AS has_link,
           p.is_sensitive,
           p.like_count, p.reaction_count, p.comment_count, p.repost_count, p.quote_count,
           p.bookmark_count, p.view_count, p.hide_count,
           EXISTS (SELECT 1 FROM post_media pm WHERE pm.post_id = p.id) AS has_media,
           ARRAY(SELECT pt.hashtag_id::text FROM post_hashtags pt WHERE pt.post_id = p.id) AS hashtag_ids,
           (aup.is_identity_verified OR aup.is_official) AS author_verified,
           (extract(epoch FROM (${utcNow} - au.created_at)) / 86400.0)::float8 AS author_age_days,
           (SELECT count(*)::int FROM moderation_actions ma
             WHERE ma.target_user_id = p.author_id
               AND ma.type IN ('WARNING', 'CONTENT_REMOVAL', 'COMMENT_RESTRICTION', 'ACCOUNT_RESTRICTION', 'TEMPORARY_SUSPENSION')
               AND ma.created_at > ${utcNow} - interval '90 days') AS author_strikes,
           EXISTS (SELECT 1 FROM moderation_cases mc WHERE mc.open_key = 'POST:' || p.id::text) AS under_review
    FROM candidates c
    JOIN posts p ON p.id = c.id
    JOIN users au ON au.id = p.author_id
    JOIN user_privacy apv ON apv.user_id = p.author_id
    JOIN user_profiles aup ON aup.user_id = p.author_id
    WHERE ${visiblePostSql(viewerId)}
      ${visual}
      ${home ? sameCampusOrFollowed : Prisma.empty}
      ${outOfNetworkOnly ? Prisma.sql`AND p.author_id NOT IN (SELECT id FROM following) AND p.author_id <> ${viewerId}::uuid` : Prisma.empty}
  `);

  return rows.map((r) => ({
    postId: r.id,
    authorId: r.author_id,
    createdAt: r.created_at,
    source: r.source,
    postType: r.type,
    hasMedia: r.has_media,
    contentLength: r.content_length,
    linkCount: r.has_link ? 1 : 0,
    hashtagIds: r.hashtag_ids ?? [],
    isSensitive: r.is_sensitive,
    underReview: r.under_review,
    likeCount: r.like_count,
    reactionCount: r.reaction_count,
    commentCount: r.comment_count,
    repostCount: r.repost_count,
    quoteCount: r.quote_count,
    bookmarkCount: r.bookmark_count,
    viewCount: r.view_count,
    hideCount: r.hide_count,
    authorVerified: r.author_verified,
    authorAccountAgeDays: Number(r.author_age_days),
    authorStrikes: r.author_strikes,
    socialProofCount: r.proof,
    repostedById: r.reposter_id,
  }));
}

/** Everything the ranker needs to know about the viewer. */
async function loadViewerContext(viewerId: string, seenPostIds: Set<string>): Promise<ViewerContext> {
  const { prisma } = deps;
  const monthAgo = new Date(Date.now() - 30 * 86_400_000);
  const [following, followers, affinity, interests, followedTags, hides, blocks, mutes, settings] = await Promise.all([
    prisma.follow.findMany({ where: { followerId: viewerId }, select: { followingId: true }, take: 5000 }),
    prisma.follow.findMany({ where: { followingId: viewerId }, select: { followerId: true }, take: 5000 }),
    prisma.userAffinity.findMany({ where: { viewerId }, orderBy: { score: 'desc' }, take: 500, select: { authorId: true, score: true } }),
    prisma.userInterest.findMany({ where: { userId: viewerId }, orderBy: { score: 'desc' }, take: 100, select: { hashtagId: true, score: true } }),
    prisma.hashtagFollow.findMany({ where: { userId: viewerId }, select: { hashtagId: true } }),
    prisma.postHide.findMany({
      where: { userId: viewerId, createdAt: { gte: monthAgo } },
      orderBy: { createdAt: 'desc' },
      take: 500,
      select: { postId: true, reason: true, post: { select: { authorId: true, hashtags: { select: { hashtagId: true } } } } },
    }),
    prisma.block.findMany({
      where: { OR: [{ blockerId: viewerId }, { blockedId: viewerId }] },
      select: { blockerId: true, blockedId: true },
    }),
    prisma.mute.findMany({ where: { muterId: viewerId }, select: { mutedId: true } }),
    prisma.userSetting.findUnique({ where: { userId: viewerId }, select: { showSensitiveContent: true } }),
  ]);

  const followingIds = new Set(following.map((f) => f.followingId));
  const mutualIds = new Set(followers.map((f) => f.followerId).filter((id) => followingIds.has(id)));
  const negativeAuthors = new Map<string, number>();
  const negativeHashtags = new Map<string, number>();
  for (const hide of hides) {
    negativeAuthors.set(hide.post.authorId, (negativeAuthors.get(hide.post.authorId) ?? 0) + 1);
    // "Not interested" is about the topic; a plain hide is about that post.
    if (hide.reason === 'NOT_INTERESTED') {
      for (const tag of hide.post.hashtags) negativeHashtags.set(tag.hashtagId, (negativeHashtags.get(tag.hashtagId) ?? 0) + 1);
    }
  }
  const blockedOrMutedIds = new Set<string>(mutes.map((m) => m.mutedId));
  for (const b of blocks) blockedOrMutedIds.add(b.blockerId === viewerId ? b.blockedId : b.blockerId);

  return {
    viewerId,
    now: new Date(),
    followingIds,
    mutualIds,
    affinity: new Map(affinity.map((a) => [a.authorId, a.score])),
    interests: new Map(interests.map((i) => [i.hashtagId, i.score])),
    followedHashtagIds: new Set(followedTags.map((t) => t.hashtagId)),
    negativeAuthors,
    negativeHashtags,
    hiddenPostIds: new Set(hides.map((h) => h.postId)),
    seenPostIds,
    blockedOrMutedIds,
    showSensitive: settings?.showSensitiveContent ?? false,
  };
}

interface SnapshotItem {
  id: string;
  reason: RankReason;
  repostedBy: string | null;
}

const REASON_TEXT: Record<RankReason, string | null> = {
  FOLLOWING: null,
  CLOSE_CONNECTION: null,
  CAMPUS: 'From your campus',
  COMMUNITY: 'From your communities',
  POPULAR_WITH_FOLLOWING: 'Popular with people you follow',
  TOPIC: 'Based on topics you follow',
  TRENDING: 'Trending',
};

// The mode is part of the key, so a For You cursor can never page through Home (or the reverse).
const snapshotKey = (viewerId: string, mode: RankedMode, snapshotId: string) => `feed:snap:${viewerId}:${mode}:${snapshotId}`;
const seenKey = (viewerId: string, sessionId: string) => `feed:seen:${viewerId}:${sessionId}`;
const SEEN_TTL_SEC = 3 * 3600;

async function buildSnapshot(viewerId: string, sessionId: string, mode: RankedMode): Promise<{ snapshotId: string; items: SnapshotItem[] }> {
  const stop = feedGenerations.startTimer({ feed: mode });
  const seen = new Set(await deps.redis.smembers(seenKey(viewerId, sessionId)));
  const [candidates, context] = await Promise.all([
    generateCandidates(viewerId, mode),
    loadViewerContext(viewerId, seen),
  ]);
  const result = await runFeedPipeline(candidates, context, { limit: 300 });
  const items: SnapshotItem[] = result.items.map((s) => ({
    id: s.candidate.postId,
    reason: s.reason,
    repostedBy: s.candidate.repostedById ?? null,
  }));
  const snapshotId = randomUUID();
  if (items.length > 0) {
    await deps.redis.set(snapshotKey(viewerId, mode, snapshotId), JSON.stringify(items), 'EX', feedConfig.snapshotTtlSec);
  }
  stop();
  deps.logger.debug({ viewerId, mode, ...result.stats }, 'feed snapshot built');
  return { snapshotId, items };
}

interface RankedCursor extends Record<string, unknown> {
  /** snapshot id */
  s: string;
  /** offset into the snapshot */
  o: number;
  /** scroll session id: scopes the "already served" set */
  ss: string;
}

async function rankedFeed(viewerId: string, query: PageQuery, mode: RankedMode): Promise<Page<PostView>> {
  const cursor = decodeCursor<Partial<RankedCursor>>(query.cursor);
  let sessionId: string;
  let snapshotId: string | null = null;
  let offset = 0;
  let items: SnapshotItem[] | null = null;

  if (cursor) {
    if (typeof cursor.ss !== 'string' || typeof cursor.s !== 'string' || typeof cursor.o !== 'number' || cursor.o < 0) {
      throw Errors.badRequest('Invalid pagination cursor.');
    }
    sessionId = cursor.ss;
    const raw = await deps.redis.get(snapshotKey(viewerId, mode, cursor.s));
    if (raw) {
      const parsed = JSON.parse(raw) as SnapshotItem[];
      if (cursor.o < parsed.length) {
        items = parsed;
        snapshotId = cursor.s;
        offset = cursor.o;
      }
    }
  } else {
    // No cursor = a refresh: start a new scroll session with a fresh ranking.
    sessionId = randomUUID();
  }

  if (!items) {
    // First page, expired snapshot, or the end of one: rank again, excluding
    // what this scroll session has already been served.
    const built = await buildSnapshot(viewerId, sessionId, mode);
    items = built.items;
    snapshotId = built.snapshotId;
    offset = 0;
  }

  const slice = items.slice(offset, offset + query.limit);
  if (slice.length === 0) return { items: [], nextCursor: null };

  const [posts, reposters] = await Promise.all([
    hydratePosts(
      slice.map((s) => s.id),
      viewerId,
    ),
    loadUserSummaries(slice.flatMap((s) => (s.repostedBy ? [s.repostedBy] : []))),
  ]);
  const views: PostView[] = [];
  for (const item of slice) {
    const post = posts.get(item.id);
    if (!post) continue; // deleted or no longer visible since the snapshot was built
    views.push(
      withFeedContext(post, {
        repostedBy: item.repostedBy ? (reposters.get(item.repostedBy) ?? null) : null,
        reason: REASON_TEXT[item.reason],
      }),
    );
  }

  await deps.redis
    .multi()
    .sadd(seenKey(viewerId, sessionId), ...slice.map((s) => s.id))
    .expire(seenKey(viewerId, sessionId), SEEN_TTL_SEC)
    .exec();

  // Always offer another page: when this snapshot runs out the next request
  // re-ranks whatever the session has not seen, and ends when that is empty.
  return { items: views, nextCursor: encodeCursor({ s: snapshotId!, o: offset + query.limit, ss: sessionId }) };
}

export function getForYouFeed(viewerId: string, query: PageQuery): Promise<Page<PostView>> {
  return rankedFeed(viewerId, query, 'for-you');
}

/** Home: photos and videos only — people you follow, your campus, your communities, then the rest. */
export function getHomeFeed(viewerId: string, query: PageQuery): Promise<Page<PostView>> {
  return rankedFeed(viewerId, query, 'home');
}

/** Explore's "recommended": the same pipeline, restricted to out-of-network posts. */
export function getRecommendedFeed(viewerId: string, query: PageQuery): Promise<Page<PostView>> {
  return rankedFeed(viewerId, query, 'recommended');
}

// ================================================================= Trending ==

interface GlobalRow {
  id: string;
  author_id: string;
  score: number;
  is_sensitive: boolean;
}

export type GlobalFeedKind = 'trending' | 'reels' | 'videos';

const GLOBAL_TYPES: Record<GlobalFeedKind, Prisma.Sql> = {
  trending: Prisma.empty,
  reels: Prisma.sql`AND p.type = 'REEL'`,
  videos: Prisma.sql`AND p.type IN ('VIDEO', 'REEL')`,
};

/** How far back each global surface looks. Video is scarcer, so it looks further. */
const GLOBAL_WINDOW_HOURS: Record<GlobalFeedKind, number> = {
  trending: feedConfig.trendingWindowHours,
  reels: 24 * 30,
  videos: 24 * 14,
};

/**
 * Viewer-independent ranking of public posts by engagement velocity (the same
 * formula as packages/feed `trendingScore`, computed in SQL so it is always
 * current). Cached for a minute and shared by every viewer; per-viewer rules
 * (blocks, mutes, sensitive content) are applied when the page is served.
 */
async function globalSnapshot(kind: GlobalFeedKind): Promise<GlobalRow[]> {
  const key = `feed:global:${kind}`;
  const cached = await deps.redis.get(key);
  if (cached) return JSON.parse(cached) as GlobalRow[];

  const rows = await deps.prisma.$queryRaw<GlobalRow[]>(Prisma.sql`
    SELECT p.id, p.author_id, p.is_sensitive,
           (
             (p.like_count + p.reaction_count + 2 * p.comment_count + 3 * p.repost_count + 3 * p.quote_count
               + 2 * p.bookmark_count + 0.02 * p.view_count - 4 * p.hide_count + 1)
             / power(extract(epoch FROM (${utcNow} - p.created_at)) / 3600.0 + 2, 1.5)
           )::float8 AS score
    FROM posts p
    JOIN users au ON au.id = p.author_id
    JOIN user_privacy apv ON apv.user_id = p.author_id
    WHERE p.created_at > ${utcNow} - make_interval(hours => ${GLOBAL_WINDOW_HOURS[kind]}::int)
      AND ${visiblePostSql(null)}
      AND NOT EXISTS (SELECT 1 FROM moderation_cases mc WHERE mc.open_key = 'POST:' || p.id::text)
      ${GLOBAL_TYPES[kind]}
    ORDER BY score DESC, p.created_at DESC
    LIMIT 400
  `);

  // Reuse the diversity stage so one prolific account cannot own the list.
  const diverse = diversify(
    rows.map(
      (r): ScoredCandidate => ({
        candidate: { postId: r.id, authorId: r.author_id } as FeedCandidate,
        score: r.score,
        signals: { recency: 0, relationship: 0, engagement: 0, quality: 0, interest: 0, relevance: 0, negative: 0 },
        reason: 'TRENDING',
      }),
    ),
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ordered = diverse.map((d) => byId.get(d.candidate.postId)!);
  await deps.redis.set(key, JSON.stringify(ordered), 'EX', 60);
  return ordered;
}

export async function getGlobalFeed(kind: GlobalFeedKind, viewerId: string | null, query: PageQuery): Promise<Page<PostView>> {
  const cursor = decodeCursor<{ o?: unknown }>(query.cursor);
  const offset = cursor ? Number(cursor.o) : 0;
  if (!Number.isInteger(offset) || offset < 0 || offset > 400) throw Errors.badRequest('Invalid pagination cursor.');

  const snapshot = await globalSnapshot(kind);
  let excluded = new Set<string>();
  let showSensitive = false;
  if (viewerId) {
    const [mutes, hides, settings] = await Promise.all([
      deps.prisma.mute.findMany({ where: { muterId: viewerId }, select: { mutedId: true } }),
      deps.prisma.postHide.findMany({ where: { userId: viewerId }, orderBy: { createdAt: 'desc' }, take: 500, select: { postId: true } }),
      deps.prisma.userSetting.findUnique({ where: { userId: viewerId }, select: { showSensitiveContent: true } }),
    ]);
    excluded = new Set([...mutes.map((m) => m.mutedId), ...hides.map((h) => h.postId)]);
    showSensitive = settings?.showSensitiveContent ?? false;
  }

  // Walk forward from the offset until the page is full; the cursor records
  // how far we walked, so filtered-out rows never cause gaps or repeats.
  const picked: string[] = [];
  let index = offset;
  while (index < snapshot.length && picked.length < query.limit) {
    const row = snapshot[index]!;
    index += 1;
    if (excluded.has(row.author_id) || excluded.has(row.id)) continue;
    if (row.is_sensitive && !showSensitive) continue;
    picked.push(row.id);
  }
  // Hydration re-applies block rules for this viewer.
  const posts = await hydratePosts(picked, viewerId);
  const items = picked.flatMap((id) => (posts.has(id) ? [withFeedContext(posts.get(id)!, { reason: kind === 'trending' ? 'Trending' : null })] : []));
  return { items, nextCursor: index < snapshot.length ? encodeCursor({ o: index }) : null };
}

/** Drop the cached ranked snapshots so the next request re-ranks (tests, admin). */
export async function invalidateGlobalFeeds(): Promise<void> {
  await deps.redis.del('feed:global:trending', 'feed:global:reels', 'feed:global:videos');
}
