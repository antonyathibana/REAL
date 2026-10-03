import { describe, expect, it } from 'vitest';
import { diversify, filterCandidates, runFeedPipeline, safetyFilter } from './pipeline';
import { HeuristicRanker, computeSignals, engagementSignal, qualitySignal, recencySignal, trendingScore } from './ranker';
import type { FeedCandidate, Ranker, ScoredCandidate, ViewerContext } from './types';

const NOW = new Date('2026-10-02T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

function candidate(overrides: Partial<FeedCandidate> = {}): FeedCandidate {
  return {
    postId: `post-${Math.random().toString(36).slice(2)}`,
    authorId: 'author-1',
    createdAt: hoursAgo(2),
    source: 'in_network',
    postType: 'TEXT',
    hasMedia: false,
    contentLength: 120,
    linkCount: 0,
    hashtagIds: [],
    isSensitive: false,
    underReview: false,
    likeCount: 10,
    reactionCount: 0,
    commentCount: 2,
    repostCount: 1,
    quoteCount: 0,
    bookmarkCount: 0,
    viewCount: 400,
    hideCount: 0,
    authorVerified: false,
    authorAccountAgeDays: 200,
    authorStrikes: 0,
    socialProofCount: 0,
    repostedById: null,
    ...overrides,
  };
}

function context(overrides: Partial<ViewerContext> = {}): ViewerContext {
  return {
    viewerId: 'viewer',
    now: NOW,
    followingIds: new Set(),
    mutualIds: new Set(),
    affinity: new Map(),
    interests: new Map(),
    followedHashtagIds: new Set(),
    negativeAuthors: new Map(),
    negativeHashtags: new Map(),
    hiddenPostIds: new Set(),
    seenPostIds: new Set(),
    blockedOrMutedIds: new Set(),
    showSensitive: false,
    ...overrides,
  };
}

const rank = (candidates: FeedCandidate[], ctx: ViewerContext) => new HeuristicRanker().rank(candidates, ctx);
const order = (scored: ScoredCandidate[]) => scored.map((s) => s.candidate.postId);

describe('signals', () => {
  it('recency halves every half-life', () => {
    expect(recencySignal(candidate({ createdAt: NOW }), NOW)).toBeCloseTo(1);
    expect(recencySignal(candidate({ createdAt: hoursAgo(18) }), NOW)).toBeCloseTo(0.5);
    expect(recencySignal(candidate({ createdAt: hoursAgo(36) }), NOW)).toBeCloseTo(0.25);
  });

  it('every signal stays within 0..1, even for extreme inputs', () => {
    const extreme = candidate({ likeCount: 5e7, commentCount: 5e6, repostCount: 5e6, viewCount: 1, hideCount: 9e6, authorStrikes: 50, hashtagIds: Array.from({ length: 40 }, (_, i) => `h${i}`) });
    const signals = computeSignals(extreme, context({ affinity: new Map([['author-1', 1e9]]), interests: new Map([['h1', 1e9]]), negativeAuthors: new Map([['author-1', 999]]) }));
    for (const value of Object.values(signals)) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
  });

  it('engagement grows with interactions but saturates', () => {
    const low = engagementSignal(candidate({ likeCount: 1, commentCount: 0, repostCount: 0 }), NOW);
    const mid = engagementSignal(candidate({ likeCount: 50, commentCount: 10, repostCount: 5 }), NOW);
    const huge = engagementSignal(candidate({ likeCount: 500_000, commentCount: 90_000, repostCount: 50_000, viewCount: 9_000_000 }), NOW);
    expect(mid).toBeGreaterThan(low);
    expect(huge).toBeGreaterThan(mid);
    expect(huge).toBeLessThanOrEqual(1);
  });

  it('quality penalises spam shapes and repeat offenders', () => {
    const normal = qualitySignal(candidate());
    expect(qualitySignal(candidate({ linkCount: 3, contentLength: 12 }))).toBeLessThan(normal);
    expect(qualitySignal(candidate({ authorStrikes: 2 }))).toBeLessThan(normal);
    expect(qualitySignal(candidate({ hideCount: 80, viewCount: 400 }))).toBeLessThan(normal);
    expect(qualitySignal(candidate({ authorVerified: true, hasMedia: true }))).toBeGreaterThan(normal);
  });
});

describe('HeuristicRanker', () => {
  it('prefers newer posts when everything else is equal', () => {
    const fresh = candidate({ postId: 'fresh', createdAt: hoursAgo(1) });
    const stale = candidate({ postId: 'stale', createdAt: hoursAgo(40) });
    expect(order(rank([stale, fresh], context()))).toEqual(['fresh', 'stale']);
  });

  it('prefers people the viewer follows and interacts with', () => {
    const friend = candidate({ postId: 'friend', authorId: 'friend' });
    const stranger = candidate({ postId: 'stranger', authorId: 'stranger', source: 'trending' });
    const ctx = context({ followingIds: new Set(['friend']), mutualIds: new Set(['friend']), affinity: new Map([['friend', 12]]) });
    const ranked = rank([stranger, friend], ctx);
    expect(order(ranked)).toEqual(['friend', 'stranger']);
    expect(ranked[0]!.reason).toBe('CLOSE_CONNECTION');
  });

  it('a popular post can outrank a quiet one from the same network', () => {
    const quiet = candidate({ postId: 'quiet', likeCount: 0, commentCount: 0, repostCount: 0 });
    const popular = candidate({ postId: 'popular', likeCount: 900, commentCount: 120, repostCount: 80, viewCount: 9000 });
    expect(order(rank([quiet, popular], context()))[0]).toBe('popular');
  });

  it('boosts topics the viewer follows or engages with', () => {
    const onTopic = candidate({ postId: 'on', source: 'interest', hashtagIds: ['cricket'] });
    const offTopic = candidate({ postId: 'off', source: 'interest', hashtagIds: ['other'] });
    const ctx = context({ followedHashtagIds: new Set(['cricket']), interests: new Map([['cricket', 8]]) });
    const ranked = rank([offTopic, onTopic], ctx);
    expect(order(ranked)[0]).toBe('on');
    expect(ranked[0]!.reason).toBe('TOPIC');
  });

  it('negative feedback pushes an author down even when they are popular', () => {
    const disliked = candidate({ postId: 'disliked', authorId: 'noisy', likeCount: 5000, commentCount: 900, viewCount: 40_000 });
    const neutral = candidate({ postId: 'neutral', authorId: 'calm' });
    const ctx = context({ negativeAuthors: new Map([['noisy', 3]]) });
    expect(order(rank([disliked, neutral], ctx))).toEqual(['neutral', 'disliked']);
  });

  it('is deterministic: the same input always yields the same order', () => {
    const items = Array.from({ length: 40 }, (_, i) => candidate({ postId: `p${i}`, authorId: `a${i % 7}`, createdAt: hoursAgo(i % 30), likeCount: (i * 37) % 90 }));
    const first = order(rank([...items], context()));
    const second = order(rank([...items].reverse(), context()));
    expect(second).toEqual(first);
  });

  it('ranks Home as: people you follow, then your campus, then your communities, then the rest', () => {
    const same = { createdAt: hoursAgo(2), likeCount: 3, commentCount: 1 };
    const followed = candidate({ ...same, postId: 'followed', authorId: 'friend' });
    const campus = candidate({ ...same, postId: 'campus', authorId: 'classmate', source: 'campus' });
    const community = candidate({ ...same, postId: 'community', authorId: 'member', source: 'community' });
    const trending = candidate({ ...same, postId: 'trending', authorId: 'stranger', source: 'trending' });
    const ranked = rank([trending, community, campus, followed], context({ followingIds: new Set(['friend']) }));
    expect(order(ranked)).toEqual(['followed', 'campus', 'community', 'trending']);
    expect(ranked.map((r) => r.reason)).toEqual(['FOLLOWING', 'CAMPUS', 'COMMUNITY', 'TRENDING']);
  });

  it('labels out-of-network posts by why they were chosen', () => {
    const proof = candidate({ postId: 'proof', authorId: 'x', source: 'social_proof', socialProofCount: 3 });
    const trending = candidate({ postId: 'trend', authorId: 'y', source: 'trending' });
    const ranked = rank([proof, trending], context());
    expect(ranked.find((r) => r.candidate.postId === 'proof')!.reason).toBe('POPULAR_WITH_FOLLOWING');
    expect(ranked.find((r) => r.candidate.postId === 'trend')!.reason).toBe('TRENDING');
  });
});

describe('filtering', () => {
  it('removes own posts, hidden posts and posts already served', () => {
    const items = [candidate({ postId: 'own', authorId: 'viewer' }), candidate({ postId: 'hidden' }), candidate({ postId: 'seen' }), candidate({ postId: 'keep' })];
    const kept = filterCandidates(items, context({ hiddenPostIds: new Set(['hidden']), seenPostIds: new Set(['seen']) }));
    expect(kept.map((c) => c.postId)).toEqual(['keep']);
  });

  it('merges duplicates, keeping the strongest source and the largest social proof', () => {
    const merged = filterCandidates(
      [candidate({ postId: 'dup', source: 'trending' }), candidate({ postId: 'dup', source: 'social_proof', socialProofCount: 4 }), candidate({ postId: 'dup', source: 'in_network' })],
      context(),
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ source: 'in_network', socialProofCount: 4 });
  });

  it('prefers the campus source over the community source for the same post', () => {
    const merged = filterCandidates([candidate({ postId: 'dup', source: 'community' }), candidate({ postId: 'dup', source: 'campus' })], context());
    expect(merged[0]!.source).toBe('campus');
  });
});

describe('safety filter', () => {
  const scored = (c: FeedCandidate): ScoredCandidate => ({ candidate: c, score: 1, reason: 'TRENDING', signals: computeSignals(c, context()) });

  it('drops blocked or muted authors, and posts reposted by them', () => {
    const items = [scored(candidate({ postId: 'blocked', authorId: 'bad' })), scored(candidate({ postId: 'via', repostedById: 'bad' })), scored(candidate({ postId: 'ok' }))];
    expect(safetyFilter(items, context({ blockedOrMutedIds: new Set(['bad']) })).map((s) => s.candidate.postId)).toEqual(['ok']);
  });

  it('hides sensitive content unless the viewer opted in', () => {
    const items = [scored(candidate({ postId: 'nsfw', isSensitive: true }))];
    expect(safetyFilter(items, context())).toHaveLength(0);
    expect(safetyFilter(items, context({ showSensitive: true }))).toHaveLength(1);
  });

  it('does not amplify content under review, or repeat offenders, beyond their followers', () => {
    const review = scored(candidate({ postId: 'review', authorId: 'a', underReview: true }));
    const offender = scored(candidate({ postId: 'offender', authorId: 'b', authorStrikes: 3 }));
    expect(safetyFilter([review, offender], context())).toHaveLength(0);
    expect(safetyFilter([review, offender], context({ followingIds: new Set(['a', 'b']) }))).toHaveLength(2);
  });
});

describe('diversity', () => {
  const scoredList = (authors: string[]): ScoredCandidate[] =>
    authors.map((authorId, i) => {
      const c = candidate({ postId: `p${i}`, authorId });
      return { candidate: c, score: 100 - i, reason: 'FOLLOWING', signals: computeSignals(c, context()) };
    });
  const config = { maxPerAuthorInWindow: 2, authorWindow: 10, maxPerAuthorTotal: 8 };

  it('never shows the same author twice in a row while other authors are available', () => {
    const result = diversify(scoredList(['a', 'a', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l']), config);
    expect(result).toHaveLength(14);
    for (let i = 1; i < result.length; i += 1) expect(result[i]!.candidate.authorId).not.toBe(result[i - 1]!.candidate.authorId);
  });

  it('limits one author to two posts in any window of ten', () => {
    const authors = [...Array.from({ length: 12 }, () => 'prolific'), ...Array.from({ length: 30 }, (_, i) => `other${i}`)];
    const result = diversify(scoredList(authors), config);
    for (let start = 0; start + 10 <= result.length; start += 1) {
      const inWindow = result.slice(start, start + 10).filter((s) => s.candidate.authorId === 'prolific').length;
      expect(inWindow).toBeLessThanOrEqual(2);
    }
  });

  it('caps an author across the whole list', () => {
    const authors = [...Array.from({ length: 30 }, () => 'prolific'), ...Array.from({ length: 200 }, (_, i) => `other${i}`)];
    const result = diversify(scoredList(authors), config);
    expect(result.filter((s) => s.candidate.authorId === 'prolific').length).toBe(8);
  });

  it('keeps score order when nothing needs spacing', () => {
    const result = diversify(scoredList(['a', 'b', 'c', 'd', 'e']), config);
    expect(result.map((s) => s.candidate.postId)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4']);
  });

  it('does not hide posts when there is nobody to interleave them with', () => {
    // Someone who follows a single account must still see that account's posts.
    const result = diversify(scoredList(['a', 'a', 'a', 'a', 'a']), config);
    expect(result.map((s) => s.candidate.postId)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4']);
  });

  it('keeps the total cap as a hard limit even when spacing is relaxed', () => {
    const result = diversify(scoredList(Array.from({ length: 20 }, () => 'a')), config);
    expect(result).toHaveLength(8);
  });

  it('with few authors, spreads them as evenly as the candidates allow', () => {
    const authors = [...Array.from({ length: 8 }, () => 'a'), ...Array.from({ length: 4 }, () => 'b')];
    const result = diversify(scoredList(authors), config);
    expect(result).toHaveLength(12);
    // "b" is never left bunched at the end while "a" fills the top of the feed.
    const firstEight = result.slice(0, 8).map((s) => s.candidate.authorId);
    expect(firstEight.filter((a) => a === 'b')).toHaveLength(4);
    for (let i = 1; i < 8; i += 1) expect(firstEight[i]).not.toBe(firstEight[i - 1]);
  });

  it('keeps a post that could only sit next to its own author', () => {
    const result = diversify(scoredList(['b', 'a', 'a']), config);
    expect(result.map((s) => s.candidate.postId)).toEqual(['p0', 'p1', 'p2']);
  });
});

describe('pipeline', () => {
  it('runs filter -> rank -> safety -> diversity and reports each stage', async () => {
    const items = [
      candidate({ postId: 'own', authorId: 'viewer' }),
      candidate({ postId: 'muted', authorId: 'muted' }),
      candidate({ postId: 'a1', authorId: 'a' }),
      candidate({ postId: 'a2', authorId: 'a' }),
      candidate({ postId: 'b1', authorId: 'b' }),
    ];
    const result = await runFeedPipeline(items, context({ blockedOrMutedIds: new Set(['muted']) }));
    expect(result.stats).toMatchObject({ candidates: 5, afterFilter: 4, afterSafety: 3, ranker: 'heuristic-v1' });
    expect(result.items.map((i) => i.candidate.postId).sort()).toEqual(['a1', 'a2', 'b1']);
  });

  it('accepts a different (even asynchronous) ranker without any other change', async () => {
    const reverseChronological: Ranker = {
      name: 'ml-stub',
      rank: async (candidates, ctx) =>
        candidates
          .map((c) => ({ candidate: c, score: -c.createdAt.getTime(), reason: 'TRENDING' as const, signals: computeSignals(c, ctx) }))
          .sort((a, b) => b.score - a.score),
    };
    const items = [candidate({ postId: 'new', authorId: 'x', createdAt: hoursAgo(1) }), candidate({ postId: 'old', authorId: 'y', createdAt: hoursAgo(30) })];
    const result = await runFeedPipeline(items, context(), { ranker: reverseChronological });
    expect(result.stats.ranker).toBe('ml-stub');
    expect(result.items.map((i) => i.candidate.postId)).toEqual(['old', 'new']);
  });

  it('safety still applies when a custom ranker scores unsafe content highest', async () => {
    const reckless: Ranker = { name: 'reckless', rank: (cs, ctx) => cs.map((c) => ({ candidate: c, score: c.isSensitive ? 999 : 1, reason: 'TRENDING', signals: computeSignals(c, ctx) })) };
    const result = await runFeedPipeline([candidate({ postId: 'nsfw', isSensitive: true }), candidate({ postId: 'ok', authorId: 'z' })], context(), { ranker: reckless });
    expect(result.items.map((i) => i.candidate.postId)).toEqual(['ok']);
  });
});

describe('trendingScore', () => {
  const counts = { likeCount: 100, reactionCount: 0, commentCount: 20, repostCount: 10, quoteCount: 0, bookmarkCount: 5, viewCount: 2000, hideCount: 0 };

  it('decays with age and rises with engagement', () => {
    expect(trendingScore(counts, 1)).toBeGreaterThan(trendingScore(counts, 12));
    expect(trendingScore({ ...counts, likeCount: 1000 }, 1)).toBeGreaterThan(trendingScore(counts, 1));
  });

  it('is never negative, even for heavily hidden posts', () => {
    expect(trendingScore({ ...counts, likeCount: 0, commentCount: 0, repostCount: 0, bookmarkCount: 0, viewCount: 0, hideCount: 50 }, 1)).toBe(0);
  });
});
