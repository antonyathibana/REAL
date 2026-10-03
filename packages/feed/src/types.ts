/**
 * Feed ranking contracts.
 *
 * The pipeline is:
 *
 *   Candidate generation  (apps/api — SQL, several sources)
 *     -> Filtering        (dedupe, already seen, own posts)
 *     -> Ranking          (a `Ranker`; heuristic today, ML tomorrow)
 *     -> Diversity        (author spacing and caps)
 *     -> Safety filtering (sensitive content, blocked / muted, under review)
 *     -> Final feed
 *
 * Everything in this package is pure: no database, no clock (time is passed
 * in), no randomness. That makes ranking reproducible and unit-testable, and
 * lets a learned model replace `HeuristicRanker` without touching the rest.
 */

/** Where a candidate came from. Used as a prior and to explain the ranking. */
export type CandidateSource =
  /** Posted (or reposted) by an account the viewer follows. */
  | 'in_network'
  /** Posted by a verified student of the viewer's own college (Home only). */
  | 'campus'
  /** Posted in a community the viewer has joined (Home only). */
  | 'community'
  /** Engaged with by accounts the viewer follows. */
  | 'social_proof'
  /** Tagged with a topic the viewer follows or engages with. */
  | 'interest'
  /** Globally trending. */
  | 'trending';

export interface FeedCandidate {
  postId: string;
  authorId: string;
  createdAt: Date;
  source: CandidateSource;
  postType: string;
  hasMedia: boolean;
  contentLength: number;
  linkCount: number;
  hashtagIds: string[];
  isSensitive: boolean;
  /** An open moderation case exists for this post. */
  underReview: boolean;

  likeCount: number;
  reactionCount: number;
  commentCount: number;
  repostCount: number;
  quoteCount: number;
  bookmarkCount: number;
  viewCount: number;
  hideCount: number;

  authorVerified: boolean;
  authorAccountAgeDays: number;
  /** Moderation strikes against the author in the last 90 days. */
  authorStrikes: number;

  /** How many accounts the viewer follows engaged with this post. */
  socialProofCount: number;
  /** Set when the post entered the feed through a repost by this followed user. */
  repostedById?: string | null;
}

export interface ViewerContext {
  viewerId: string;
  now: Date;
  followingIds: ReadonlySet<string>;
  /** Accounts that also follow the viewer back. */
  mutualIds: ReadonlySet<string>;
  /** authorId -> interaction strength (unbounded, >= 0). */
  affinity: ReadonlyMap<string, number>;
  /** hashtagId -> interest strength (unbounded, >= 0). */
  interests: ReadonlyMap<string, number>;
  followedHashtagIds: ReadonlySet<string>;
  /** authorId -> number of that author's posts the viewer hid recently. */
  negativeAuthors: ReadonlyMap<string, number>;
  /** hashtagId -> number of hidden posts carrying it ("not interested"). */
  negativeHashtags: ReadonlyMap<string, number>;
  /** Posts the viewer explicitly hid. */
  hiddenPostIds: ReadonlySet<string>;
  /** Posts already served to the viewer recently. */
  seenPostIds: ReadonlySet<string>;
  blockedOrMutedIds: ReadonlySet<string>;
  showSensitive: boolean;
}

/** Each signal is normalised to 0..1. */
export interface SignalBreakdown {
  recency: number;
  relationship: number;
  engagement: number;
  quality: number;
  interest: number;
  relevance: number;
  /** 0 = no negative feedback, 1 = maximally penalised. Applied as a multiplier. */
  negative: number;
}

export type RankReason = 'FOLLOWING' | 'CLOSE_CONNECTION' | 'CAMPUS' | 'COMMUNITY' | 'POPULAR_WITH_FOLLOWING' | 'TOPIC' | 'TRENDING';

export interface ScoredCandidate {
  candidate: FeedCandidate;
  score: number;
  signals: SignalBreakdown;
  reason: RankReason;
}

/**
 * The swap point for machine-learned ranking: implement this with a model
 * (it may be async, e.g. a call to a model server) and pass it to the
 * pipeline. Candidates in, scored candidates out.
 */
export interface Ranker {
  readonly name: string;
  rank(candidates: FeedCandidate[], context: ViewerContext): ScoredCandidate[] | Promise<ScoredCandidate[]>;
}

export interface RankingWeights {
  recency: number;
  relationship: number;
  engagement: number;
  quality: number;
  interest: number;
  relevance: number;
}

export interface DiversityConfig {
  /** Max posts by one author inside any sliding window of `authorWindow`. */
  maxPerAuthorInWindow: number;
  authorWindow: number;
  /** Hard cap per author across the whole ranked list. */
  maxPerAuthorTotal: number;
}

export interface PipelineStats {
  candidates: number;
  afterFilter: number;
  afterSafety: number;
  final: number;
  droppedByDiversity: number;
  ranker: string;
}

export interface PipelineResult {
  items: ScoredCandidate[];
  stats: PipelineStats;
}
