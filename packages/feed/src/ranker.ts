import type {
  FeedCandidate,
  RankReason,
  Ranker,
  RankingWeights,
  ScoredCandidate,
  SignalBreakdown,
  ViewerContext,
} from './types';

export const DEFAULT_WEIGHTS: RankingWeights = {
  recency: 0.28,
  relationship: 0.24,
  engagement: 0.18,
  interest: 0.12,
  quality: 0.1,
  relevance: 0.08,
};

const HOUR_MS = 3_600_000;
const clamp01 = (n: number) => (n < 0 ? 0 : n > 1 ? 1 : n);
/** Saturating map of an unbounded non-negative value onto 0..1. */
const saturate = (value: number, halfPoint: number) => (value <= 0 ? 0 : value / (value + halfPoint));

export function ageHours(candidate: FeedCandidate, now: Date): number {
  return Math.max(0, (now.getTime() - candidate.createdAt.getTime()) / HOUR_MS);
}

/** Interactions weighted by how much effort / intent each one represents. */
export function weightedEngagement(c: FeedCandidate): number {
  return (
    c.likeCount +
    c.reactionCount +
    2 * c.commentCount +
    3 * c.repostCount +
    3 * c.quoteCount +
    2 * c.bookmarkCount
  );
}

/** Exponential decay: 1 when brand new, 0.5 after `halfLifeHours`. */
export function recencySignal(c: FeedCandidate, now: Date, halfLifeHours = 18): number {
  return Math.pow(0.5, ageHours(c, now) / halfLifeHours);
}

/**
 * Blend of absolute volume (log-scaled so a viral post does not drown out
 * everything), velocity (engagement per hour) and rate (engagement per view,
 * smoothed so tiny samples are not over-trusted).
 */
export function engagementSignal(c: FeedCandidate, now: Date): number {
  const e = weightedEngagement(c);
  const volume = Math.log1p(e) / Math.log1p(2000);
  const velocity = saturate(e / (ageHours(c, now) + 2), 8);
  const rate = saturate(e / (c.viewCount + 50), 0.08);
  return clamp01(0.45 * clamp01(volume) + 0.35 * velocity + 0.2 * rate);
}

export function relationshipSignal(c: FeedCandidate, ctx: ViewerContext): number {
  const follows = ctx.followingIds.has(c.authorId);
  const mutual = ctx.mutualIds.has(c.authorId);
  const affinity = saturate(ctx.affinity.get(c.authorId) ?? 0, 6);
  // Out-of-network posts earn relationship credit only through social proof.
  const proof = follows ? 0 : 0.35 * saturate(c.socialProofCount, 2);
  return clamp01((follows ? 0.4 : 0) + (mutual ? 0.15 : 0) + 0.45 * affinity + proof);
}

/** Author- and content-level quality heuristics. No signal here is personal. */
export function qualitySignal(c: FeedCandidate): number {
  let q = 0.35;
  if (c.authorVerified) q += 0.15;
  q += 0.15 * Math.min(1, c.authorAccountAgeDays / 30);
  if (c.hasMedia) q += 0.1;
  if (c.contentLength >= 20 && c.contentLength <= 800) q += 0.15;
  // Link-heavy posts with little text are the classic spam shape.
  if (c.linkCount > 0 && c.contentLength < 40) q -= 0.15;
  if (c.linkCount > 2) q -= 0.1;
  if (c.hashtagIds.length > 8) q -= 0.15;
  q -= 0.2 * Math.min(3, c.authorStrikes);
  // Many hides relative to reach is a strong "low quality" signal.
  q -= 0.4 * saturate((c.hideCount * 20) / (c.viewCount + 100), 1);
  return clamp01(q);
}

export function interestSignal(c: FeedCandidate, ctx: ViewerContext): number {
  if (c.hashtagIds.length === 0) return 0;
  let learned = 0;
  let followed = false;
  for (const id of c.hashtagIds) {
    learned += ctx.interests.get(id) ?? 0;
    if (ctx.followedHashtagIds.has(id)) followed = true;
  }
  return clamp01((followed ? 0.5 : 0) + 0.5 * saturate(learned, 4));
}

/** How well the candidate's source matches what a home feed is for. */
export function relevanceSignal(c: FeedCandidate, ctx: ViewerContext): number {
  const prior = { in_network: 1, campus: 0.85, community: 0.8, social_proof: 0.75, interest: 0.65, trending: 0.45 }[c.source];
  // An author the viewer already interacts with is relevant wherever it came from.
  const known = saturate(ctx.affinity.get(c.authorId) ?? 0, 10);
  return clamp01(0.8 * prior + 0.2 * known);
}

/** Explicit negative feedback from this viewer. */
export function negativeSignal(c: FeedCandidate, ctx: ViewerContext): number {
  const authorHides = ctx.negativeAuthors.get(c.authorId) ?? 0;
  let topicHides = 0;
  for (const id of c.hashtagIds) topicHides = Math.max(topicHides, ctx.negativeHashtags.get(id) ?? 0);
  return clamp01(0.35 * authorHides + 0.2 * topicHides);
}

export function computeSignals(c: FeedCandidate, ctx: ViewerContext): SignalBreakdown {
  return {
    recency: recencySignal(c, ctx.now),
    relationship: relationshipSignal(c, ctx),
    engagement: engagementSignal(c, ctx.now),
    quality: qualitySignal(c),
    interest: interestSignal(c, ctx),
    relevance: relevanceSignal(c, ctx),
    negative: negativeSignal(c, ctx),
  };
}

export function combine(signals: SignalBreakdown, weights: RankingWeights): number {
  const positive =
    weights.recency * signals.recency +
    weights.relationship * signals.relationship +
    weights.engagement * signals.engagement +
    weights.quality * signals.quality +
    weights.interest * signals.interest +
    weights.relevance * signals.relevance;
  // Negative feedback scales the whole score down rather than subtracting, so
  // it cannot be cancelled out by a post simply being popular.
  return positive * (1 - 0.85 * signals.negative);
}

function reasonFor(c: FeedCandidate, ctx: ViewerContext, signals: SignalBreakdown): RankReason {
  if (ctx.followingIds.has(c.authorId)) {
    return (ctx.affinity.get(c.authorId) ?? 0) >= 6 || ctx.mutualIds.has(c.authorId) ? 'CLOSE_CONNECTION' : 'FOLLOWING';
  }
  if (c.repostedById) return 'FOLLOWING';
  if (c.source === 'campus') return 'CAMPUS';
  if (c.source === 'community') return 'COMMUNITY';
  if (c.socialProofCount > 0 && c.source === 'social_proof') return 'POPULAR_WITH_FOLLOWING';
  if (signals.interest >= 0.25 || c.source === 'interest') return 'TOPIC';
  return 'TRENDING';
}

/**
 * Transparent, hand-tuned ranker. It is the baseline a learned model has to
 * beat, and its per-signal breakdown doubles as the feature vector for one.
 */
export class HeuristicRanker implements Ranker {
  readonly name = 'heuristic-v1';

  constructor(private readonly weights: RankingWeights = DEFAULT_WEIGHTS) {}

  rank(candidates: FeedCandidate[], context: ViewerContext): ScoredCandidate[] {
    const scored = candidates.map((candidate) => {
      const signals = computeSignals(candidate, context);
      return { candidate, signals, score: combine(signals, this.weights), reason: reasonFor(candidate, context, signals) };
    });
    // Deterministic order: score, then newest, then id.
    return scored.sort(
      (a, b) =>
        b.score - a.score ||
        b.candidate.createdAt.getTime() - a.candidate.createdAt.getTime() ||
        (a.candidate.postId < b.candidate.postId ? 1 : -1),
    );
  }
}

/**
 * Global "what is hot right now" score, independent of any viewer. Engagement
 * divided by a power of age (gravity), so posts rise fast and fall off.
 * The worker stores this on posts.trending_score.
 */
export function trendingScore(
  counts: Pick<
    FeedCandidate,
    'likeCount' | 'reactionCount' | 'commentCount' | 'repostCount' | 'quoteCount' | 'bookmarkCount' | 'viewCount' | 'hideCount'
  >,
  ageInHours: number,
  gravity = 1.5,
): number {
  const e = weightedEngagement(counts as FeedCandidate) + 0.02 * counts.viewCount - 4 * counts.hideCount;
  if (e <= 0) return 0;
  return e / Math.pow(Math.max(0, ageInHours) + 2, gravity);
}
