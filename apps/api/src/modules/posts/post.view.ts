import { visiblePostWhere, type Prisma } from '@app/database';
import { toMediaView } from '@app/storage';
import type { PollView, PostView, ReactionType, UserSummary } from '@app/types';
import { deps } from '../../core/deps';
import { toUserSummary, userSummarySelect } from '../../core/users';

const postSelect = {
  id: true,
  authorId: true,
  type: true,
  content: true,
  visibility: true,
  status: true,
  quotedPostId: true,
  linkUrl: true,
  audioTitle: true,
  pinnedAt: true,
  community: { select: { id: true, slug: true, name: true } },
  isSensitive: true,
  commentsDisabled: true,
  likeCount: true,
  reactionCount: true,
  commentCount: true,
  repostCount: true,
  quoteCount: true,
  bookmarkCount: true,
  viewCount: true,
  editedAt: true,
  createdAt: true,
  author: { select: { ...userSummarySelect, privacy: { select: { hideLikes: true } } } },
  media: { orderBy: { position: 'asc' }, select: { media: true } },
  poll: {
    select: {
      id: true,
      expiresAt: true,
      voteCount: true,
      options: { orderBy: { position: 'asc' }, select: { id: true, text: true, voteCount: true } },
    },
  },
  hashtags: { select: { hashtag: { select: { tag: true } } } },
} satisfies Prisma.PostSelect;

type PostRow = Prisma.PostGetPayload<{ select: typeof postSelect }>;

export interface HydrateOptions {
  /**
   * Also return the viewer's own posts that are not yet publicly visible
   * (PROCESSING or HELD). Used on the author's own profile and right after
   * creating a post.
   */
  includeOwnPending?: boolean;
  /** Internal: do not expand quoted posts (prevents unbounded nesting). */
  skipQuoted?: boolean;
}

interface ViewerState {
  liked: Set<string>;
  reactions: Map<string, ReactionType>;
  reposted: Set<string>;
  bookmarked: Set<string>;
  pollVotes: Map<string, string>;
}

async function loadViewerState(viewerId: string | null, postIds: string[], pollIds: string[]): Promise<ViewerState> {
  const state: ViewerState = {
    liked: new Set(),
    reactions: new Map(),
    reposted: new Set(),
    bookmarked: new Set(),
    pollVotes: new Map(),
  };
  if (!viewerId || postIds.length === 0) return state;
  const { prisma } = deps;
  const [likes, reactions, reposts, bookmarks, votes] = await Promise.all([
    prisma.postLike.findMany({ where: { userId: viewerId, postId: { in: postIds } }, select: { postId: true } }),
    prisma.postReaction.findMany({ where: { userId: viewerId, postId: { in: postIds } }, select: { postId: true, type: true } }),
    prisma.repost.findMany({ where: { userId: viewerId, postId: { in: postIds } }, select: { postId: true } }),
    prisma.bookmark.findMany({ where: { userId: viewerId, postId: { in: postIds } }, select: { postId: true } }),
    pollIds.length
      ? prisma.pollVote.findMany({ where: { userId: viewerId, pollId: { in: pollIds } }, select: { pollId: true, optionId: true } })
      : Promise.resolve([]),
  ]);
  for (const l of likes) state.liked.add(l.postId);
  for (const r of reactions) state.reactions.set(r.postId, r.type);
  for (const r of reposts) state.reposted.add(r.postId);
  for (const b of bookmarks) state.bookmarked.add(b.postId);
  for (const v of votes) state.pollVotes.set(v.pollId, v.optionId);
  return state;
}

function toPollView(poll: NonNullable<PostRow['poll']>, votedOptionId: string | null, revealResults: boolean): PollView {
  const closed = poll.expiresAt <= new Date();
  return {
    id: poll.id,
    expiresAt: poll.expiresAt.toISOString(),
    closed,
    totalVotes: poll.voteCount,
    // Results stay hidden until you vote (or the poll closes), so they cannot
    // steer the vote.
    options: poll.options.map((o) => ({ id: o.id, text: o.text, voteCount: revealResults || closed ? o.voteCount : 0 })),
    votedOptionId,
  };
}

/**
 * Load posts as `PostView`s for a given viewer.
 *
 * Visibility is re-applied here (not just by whoever produced the ids), so a
 * post id obtained from a feed cache, a notification or a guess can never be
 * turned into content the viewer is not allowed to see. Ids that are missing
 * or not visible are simply absent from the result.
 */
export async function hydratePosts(
  ids: string[],
  viewerId: string | null,
  options: HydrateOptions = {},
): Promise<Map<string, PostView>> {
  const unique = [...new Set(ids)];
  const result = new Map<string, PostView>();
  if (unique.length === 0) return result;

  const visibility: Prisma.PostWhereInput =
    options.includeOwnPending && viewerId
      ? { OR: [visiblePostWhere(viewerId), { authorId: viewerId, deletedAt: null, status: { in: ['PROCESSING', 'HELD'] } }] }
      : visiblePostWhere(viewerId);

  const rows = await deps.prisma.post.findMany({ where: { id: { in: unique }, ...visibility }, select: postSelect });
  if (rows.length === 0) return result;

  const pollIds = rows.flatMap((r) => (r.poll ? [r.poll.id] : []));
  const quotedIds = options.skipQuoted ? [] : rows.flatMap((r) => (r.quotedPostId ? [r.quotedPostId] : []));
  const [state, quoted] = await Promise.all([
    loadViewerState(
      viewerId,
      rows.map((r) => r.id),
      pollIds,
    ),
    quotedIds.length ? hydratePosts(quotedIds, viewerId, { skipQuoted: true }) : Promise.resolve(new Map<string, PostView>()),
  ]);

  for (const row of rows) {
    const isAuthor = viewerId === row.authorId;
    const media = await Promise.all(row.media.map((m) => toMediaView(deps.storage, m.media)));
    const votedOptionId = row.poll ? (state.pollVotes.get(row.poll.id) ?? null) : null;

    let quotedView: PostView['quoted'] = null;
    if (row.quotedPostId) {
      const q = quoted.get(row.quotedPostId);
      // When nesting is cut off we still signal "this is a quote" via `unavailable`.
      quotedView = q ? { unavailable: false, post: q } : { unavailable: true };
    }

    result.set(row.id, {
      id: row.id,
      author: toUserSummary(row.author),
      type: row.type,
      content: row.content,
      visibility: row.visibility,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      editedAt: row.editedAt?.toISOString() ?? null,
      media,
      poll: row.poll ? toPollView(row.poll, votedOptionId, isAuthor || votedOptionId !== null) : null,
      quoted: quotedView,
      linkUrl: row.linkUrl,
      audioTitle: row.audioTitle,
      hashtags: row.hashtags.map((h) => h.hashtag.tag),
      community: row.community,
      pinned: row.pinnedAt !== null,
      isSensitive: row.isSensitive,
      commentsDisabled: row.commentsDisabled,
      counts: {
        likes: row.author.privacy?.hideLikes && !isAuthor ? null : row.likeCount,
        reactions: row.reactionCount,
        comments: row.commentCount,
        reposts: row.repostCount,
        quotes: row.quoteCount,
        bookmarks: row.bookmarkCount,
        views: row.viewCount,
      },
      viewer: {
        liked: state.liked.has(row.id),
        reaction: state.reactions.get(row.id) ?? null,
        reposted: state.reposted.has(row.id),
        bookmarked: state.bookmarked.has(row.id),
        isAuthor,
      },
    });
  }
  return result;
}

/** Hydrate and return in the order of `ids`, dropping anything not visible. */
export async function hydrateOrdered(ids: string[], viewerId: string | null, options: HydrateOptions = {}): Promise<PostView[]> {
  const map = await hydratePosts(ids, viewerId, options);
  const out: PostView[] = [];
  for (const id of ids) {
    const view = map.get(id);
    if (view) out.push(view);
  }
  return out;
}

/** Attach feed context (who reposted it into the feed, why it was ranked). */
export function withFeedContext(
  post: PostView,
  context: { repostedBy?: UserSummary | null; reason?: string | null },
): PostView {
  return { ...post, repostedBy: context.repostedBy ?? null, reason: context.reason ?? null };
}
