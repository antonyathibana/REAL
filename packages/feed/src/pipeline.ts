import { feedConfig } from '@app/config/limits';
import { HeuristicRanker } from './ranker';
import type {
  DiversityConfig,
  FeedCandidate,
  PipelineResult,
  Ranker,
  ScoredCandidate,
  ViewerContext,
} from './types';

export const DEFAULT_DIVERSITY: DiversityConfig = {
  maxPerAuthorInWindow: feedConfig.maxPerAuthorInWindow,
  authorWindow: feedConfig.authorWindow,
  maxPerAuthorTotal: feedConfig.maxPerAuthorPerSnapshot,
};

/** Home's order: people you follow, then your campus, then your communities, then the rest. */
const SOURCE_PRIORITY = { in_network: 5, campus: 4, community: 3, social_proof: 2, interest: 1, trending: 0 } as const;

/**
 * Stage 2 — Filtering. Removes what should never be ranked at all:
 * duplicates (keeping the strongest source), the viewer's own posts, posts
 * they hid, and posts they were already served.
 */
export function filterCandidates(candidates: FeedCandidate[], ctx: ViewerContext): FeedCandidate[] {
  const best = new Map<string, FeedCandidate>();
  for (const c of candidates) {
    if (c.authorId === ctx.viewerId) continue;
    if (ctx.hiddenPostIds.has(c.postId) || ctx.seenPostIds.has(c.postId)) continue;
    const existing = best.get(c.postId);
    if (!existing) {
      best.set(c.postId, c);
      continue;
    }
    // Merge duplicates: keep the higher-priority source, the larger social proof.
    const winner = SOURCE_PRIORITY[c.source] > SOURCE_PRIORITY[existing.source] ? c : existing;
    best.set(c.postId, {
      ...winner,
      socialProofCount: Math.max(c.socialProofCount, existing.socialProofCount),
      repostedById: winner.repostedById ?? c.repostedById ?? existing.repostedById ?? null,
    });
  }
  return [...best.values()];
}

/**
 * Stage 5 — Safety. Applied after ranking as the last gate, so nothing a
 * ranker (including a future ML one) does can surface unsafe content.
 * Visibility and block rules are also enforced in SQL at candidate time and
 * again when posts are hydrated; this is the third, independent check.
 */
export function safetyFilter(items: ScoredCandidate[], ctx: ViewerContext): ScoredCandidate[] {
  return items.filter(({ candidate: c }) => {
    if (ctx.blockedOrMutedIds.has(c.authorId)) return false;
    if (c.repostedById && ctx.blockedOrMutedIds.has(c.repostedById)) return false;
    if (c.isSensitive && !ctx.showSensitive) return false;
    // Content under moderation review is not amplified beyond the author's followers.
    if (c.underReview && !ctx.followingIds.has(c.authorId)) return false;
    // Repeat offenders are not recommended to people who do not follow them.
    if (c.authorStrikes >= 3 && !ctx.followingIds.has(c.authorId)) return false;
    return true;
  });
}

/**
 * Stage 4 — Diversity. Greedy re-rank that walks the score-ordered list and
 * defers any post that would break author spacing:
 *
 *   - never two posts in a row from the same author,
 *   - at most `maxPerAuthorInWindow` per sliding window of `authorWindow`,
 *   - at most `maxPerAuthorTotal` per author overall (a hard cap).
 *
 * Deferred posts are reconsidered at every later position, so a prolific
 * author is spread out rather than dropped (until the total cap).
 *
 * Spacing is a preference, not a reason to hide content: someone who follows
 * two accounts has nothing to interleave their posts with. So when no
 * remaining post can be placed without breaking a spacing rule, the rules are
 * relaxed for the tail — each slot goes to the author who is least crowded in
 * the current window (best score first among equals), which keeps the feed as
 * spread out as the candidates allow. Only the total cap still drops posts.
 */
export function diversify(items: ScoredCandidate[], config: DiversityConfig = DEFAULT_DIVERSITY): ScoredCandidate[] {
  const output: ScoredCandidate[] = [];
  const totals = new Map<string, number>();
  let pending = [...items];

  const countInWindow = (author: string): number => {
    const windowStart = Math.max(0, output.length - (config.authorWindow - 1));
    let inWindow = 0;
    for (let i = windowStart; i < output.length; i += 1) {
      if (output[i]!.candidate.authorId === author) inWindow += 1;
    }
    return inWindow;
  };
  const atTotalCap = (author: string): boolean => (totals.get(author) ?? 0) >= config.maxPerAuthorTotal;
  const place = (item: ScoredCandidate): void => {
    output.push(item);
    totals.set(item.candidate.authorId, (totals.get(item.candidate.authorId) ?? 0) + 1);
  };

  const allowed = (item: ScoredCandidate): 'yes' | 'later' | 'never' => {
    const author = item.candidate.authorId;
    if (atTotalCap(author)) return 'never';
    const last = output[output.length - 1];
    if (last && last.candidate.authorId === author) return 'later';
    return countInWindow(author) >= config.maxPerAuthorInWindow ? 'later' : 'yes';
  };

  while (pending.length > 0) {
    let placedIndex = -1;
    const survivors: ScoredCandidate[] = [];
    for (let i = 0; i < pending.length; i += 1) {
      const item = pending[i]!;
      if (placedIndex === -1) {
        const verdict = allowed(item);
        if (verdict === 'yes') {
          placedIndex = i;
          place(item);
          continue;
        }
        if (verdict === 'never') continue;
      }
      survivors.push(item);
    }
    pending = survivors;
    // Nothing left can be placed without breaking a spacing rule.
    if (placedIndex === -1) break;
  }

  // Tail: relax spacing, least-crowded author first.
  while (pending.length > 0) {
    const last = output[output.length - 1]?.candidate.authorId;
    let best = -1;
    let bestCrowding = Number.POSITIVE_INFINITY;
    for (let i = 0; i < pending.length; i += 1) {
      const author = pending[i]!.candidate.authorId;
      if (atTotalCap(author)) continue;
      // Sitting right after your own post counts as extra crowding, so a
      // different author is preferred whenever one is still available.
      const crowding = countInWindow(author) + (author === last ? 0.5 : 0);
      if (crowding < bestCrowding) {
        best = i;
        bestCrowding = crowding;
      }
    }
    if (best === -1) break; // everything left is over the total cap
    place(pending[best]!);
    pending.splice(best, 1);
  }
  return output;
}

export interface PipelineOptions {
  ranker?: Ranker;
  diversity?: DiversityConfig;
  /** Truncate the final list. */
  limit?: number;
}

/** Run stages 2–6 over a candidate set. */
export async function runFeedPipeline(
  candidates: FeedCandidate[],
  context: ViewerContext,
  options: PipelineOptions = {},
): Promise<PipelineResult> {
  const ranker = options.ranker ?? new HeuristicRanker();
  const filtered = filterCandidates(candidates, context);
  const ranked = await ranker.rank(filtered, context);
  const safe = safetyFilter(ranked, context);
  const diverse = diversify(safe, options.diversity);
  const items = options.limit ? diverse.slice(0, options.limit) : diverse;
  return {
    items,
    stats: {
      candidates: candidates.length,
      afterFilter: filtered.length,
      afterSafety: safe.length,
      final: items.length,
      droppedByDiversity: safe.length - diverse.length,
      ranker: ranker.name,
    },
  };
}
