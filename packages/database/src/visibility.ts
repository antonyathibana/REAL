import { Prisma } from '@prisma/client';

/**
 * The single definition of "may this viewer see this post / this author".
 *
 * Two equivalent forms are provided — a Prisma `where` object and a raw SQL
 * fragment — because feeds and search need hand-written SQL while everything
 * else uses the query builder. Both must encode the same rules:
 *
 *   - the post is not deleted and is ACTIVE (not PROCESSING / REMOVED);
 *   - the author's account is ACTIVE;
 *   - the author always sees their own posts;
 *   - ONLY_ME posts are visible to nobody else;
 *   - neither side has blocked the other;
 *   - PUBLIC posts of a public account are visible to everyone;
 *   - everything else (FOLLOWERS posts, or any post of a private account)
 *     requires the viewer to follow the author.
 *
 * Authorisation is enforced here, in the database query, never by filtering
 * in the client.
 */

/** Prisma filter for posts visible to `viewerId` (null = signed-out visitor). */
export function visiblePostWhere(viewerId: string | null): Prisma.PostWhereInput {
  const base: Prisma.PostWhereInput = {
    deletedAt: null,
    status: 'ACTIVE',
    author: { status: 'ACTIVE', deletedAt: null },
  };
  if (!viewerId) {
    return { ...base, visibility: 'PUBLIC', author: { status: 'ACTIVE', deletedAt: null, privacy: { isPrivate: false } } };
  }
  return {
    ...base,
    OR: [
      { authorId: viewerId },
      {
        visibility: { not: 'ONLY_ME' },
        author: {
          blocksMade: { none: { blockedId: viewerId } },
          blocksReceived: { none: { blockerId: viewerId } },
        },
        OR: [
          { visibility: 'PUBLIC', author: { privacy: { isPrivate: false } } },
          { author: { followers: { some: { followerId: viewerId } } } },
        ],
      },
    ],
  };
}

/**
 * The author's own posts regardless of status, used on "my profile" so that
 * posts still PROCESSING media are shown to their owner.
 */
export function ownPostWhere(authorId: string): Prisma.PostWhereInput {
  return { authorId, deletedAt: null, status: { not: 'REMOVED' } };
}

/**
 * Raw SQL form. The surrounding query must alias:
 *   p   -> posts
 *   au  -> users        (the post's author)
 *   apv -> user_privacy (the post's author)
 */
export function visiblePostSql(viewerId: string | null): Prisma.Sql {
  const base = Prisma.sql`p.deleted_at IS NULL AND p.status = 'ACTIVE' AND au.status = 'ACTIVE' AND au.deleted_at IS NULL`;
  if (!viewerId) {
    return Prisma.sql`${base} AND p.visibility = 'PUBLIC' AND NOT apv.is_private`;
  }
  return Prisma.sql`${base} AND (
    p.author_id = ${viewerId}::uuid
    OR (
      p.visibility <> 'ONLY_ME'
      AND NOT EXISTS (
        SELECT 1 FROM blocks b
        WHERE (b.blocker_id = ${viewerId}::uuid AND b.blocked_id = p.author_id)
           OR (b.blocker_id = p.author_id AND b.blocked_id = ${viewerId}::uuid)
      )
      AND (
        (p.visibility = 'PUBLIC' AND NOT apv.is_private)
        OR EXISTS (
          SELECT 1 FROM follows f
          WHERE f.follower_id = ${viewerId}::uuid AND f.following_id = p.author_id
        )
      )
    )
  )`;
}

/** SQL: `userColumn` is not blocked by, and has not blocked, the viewer. */
export function notBlockedSql(viewerId: string | null, userColumn: Prisma.Sql): Prisma.Sql {
  if (!viewerId) return Prisma.sql`TRUE`;
  return Prisma.sql`NOT EXISTS (
    SELECT 1 FROM blocks b
    WHERE (b.blocker_id = ${viewerId}::uuid AND b.blocked_id = ${userColumn})
       OR (b.blocker_id = ${userColumn} AND b.blocked_id = ${viewerId}::uuid)
  )`;
}

/** SQL: the viewer has not muted `userColumn`. */
export function notMutedSql(viewerId: string | null, userColumn: Prisma.Sql): Prisma.Sql {
  if (!viewerId) return Prisma.sql`TRUE`;
  return Prisma.sql`NOT EXISTS (
    SELECT 1 FROM mutes m WHERE m.muter_id = ${viewerId}::uuid AND m.muted_id = ${userColumn}
  )`;
}

/** Prisma filter: accounts neither blocking nor blocked by the viewer. */
export function notBlockedUserWhere(viewerId: string | null): Prisma.UserWhereInput {
  if (!viewerId) return {};
  return {
    blocksMade: { none: { blockedId: viewerId } },
    blocksReceived: { none: { blockerId: viewerId } },
  };
}

/**
 * Current time as a UTC `timestamp` (no time zone).
 *
 * Prisma stores DateTime as `timestamp(3)` holding UTC. PostgreSQL's `now()`
 * is `timestamptz`, and mixing the two silently applies the session's time
 * zone — which is wrong on any server whose time zone is not UTC. Always use
 * this in raw SQL instead of a bare `now()`.
 */
export const utcNow = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

/** A JS Date as a UTC `timestamp` literal parameter, for the same reason. */
export function sqlTimestamp(date: Date): Prisma.Sql {
  return Prisma.sql`${date.toISOString().replace('T', ' ').replace('Z', '')}::timestamp`;
}
