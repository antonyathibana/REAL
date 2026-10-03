import { brand } from '@app/config';
import { Prisma, notBlockedSql } from '@app/database';
import type { FollowRequestView, FollowResult, Page, UserListItem } from '@app/types';
import { enqueueSafely, track } from '../../core/audit';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';
import { decodeKeyset, encodeKeyset, toPage } from '../../core/pagination';
import {
  canViewContent,
  isBlockedEitherWay,
  requireVisibleUser,
  toUserListItems,
  toUserSummary,
  userListSelect,
  userSummarySelect,
} from '../../core/users';
import { dedupe, notify, retractNotification, unreadCountKey, unreadNotificationCount } from '../notifications/notify';

type Tx = Prisma.TransactionClient;

/** Anything that changes who you follow / block invalidates cached suggestions. */
async function invalidateGraphCaches(...userIds: string[]): Promise<void> {
  const keys = userIds.map((id) => `suggest:users:${id}`);
  if (keys.length) await deps.redis.del(...keys);
}

/** Create the follow edge and bump both counters, exactly once. */
async function addFollowEdge(tx: Tx, followerId: string, followingId: string): Promise<boolean> {
  const inserted = await tx.follow.createMany({ data: [{ followerId, followingId }], skipDuplicates: true });
  if (inserted.count !== 1) return false;
  await tx.userProfile.update({ where: { userId: followingId }, data: { followersCount: { increment: 1 } } });
  await tx.userProfile.update({ where: { userId: followerId }, data: { followingCount: { increment: 1 } } });
  return true;
}

async function removeFollowEdge(tx: Tx, followerId: string, followingId: string): Promise<boolean> {
  const removed = await tx.follow.deleteMany({ where: { followerId, followingId } });
  if (removed.count !== 1) return false;
  await tx.userProfile.updateMany({ where: { userId: followingId, followersCount: { gt: 0 } }, data: { followersCount: { decrement: 1 } } });
  await tx.userProfile.updateMany({ where: { userId: followerId, followingCount: { gt: 0 } }, data: { followingCount: { decrement: 1 } } });
  return true;
}

// ------------------------------------------------------------------ follow --

export async function follow(viewerId: string, targetId: string): Promise<FollowResult> {
  if (viewerId === targetId) throw Errors.badRequest('You cannot follow yourself.');
  await requireVisibleUser({ id: targetId }, viewerId);
  if (await isBlockedEitherWay(viewerId, targetId)) throw Errors.forbidden('Unblock this account before following it.');

  const privacy = await deps.prisma.userPrivacy.findUnique({ where: { userId: targetId }, select: { isPrivate: true } });

  if (privacy?.isPrivate) {
    const already = await deps.prisma.follow.findUnique({
      where: { followerId_followingId: { followerId: viewerId, followingId: targetId } },
      select: { followerId: true },
    });
    if (already) return { state: 'FOLLOWING' };
    // Private account: the owner must approve.
    await deps.prisma.followRequest.upsert({
      where: { requesterId_targetId: { requesterId: viewerId, targetId } },
      create: { requesterId: viewerId, targetId },
      update: { status: 'PENDING' },
    });
    await notify({
      type: 'FOLLOW_REQUEST',
      recipientId: targetId,
      actorId: viewerId,
      entityType: 'USER',
      entityId: viewerId,
      dedupeKey: dedupe.followRequest(targetId, viewerId),
    });
    return { state: 'REQUESTED' };
  }

  const created = await deps.prisma.$transaction((tx) => addFollowEdge(tx, viewerId, targetId));
  if (created) {
    await notify({
      type: 'FOLLOW',
      recipientId: targetId,
      actorId: viewerId,
      entityType: 'USER',
      entityId: viewerId,
      dedupeKey: dedupe.follow(targetId, viewerId),
    });
    enqueueSafely(deps.jobs.enqueue('feed', 'affinity', { viewerId, authorId: targetId, weight: 4 }), 'feed.affinity');
    track('follow', viewerId);
    await invalidateGraphCaches(viewerId);
  }
  return { state: 'FOLLOWING' };
}

/** Unfollow, or withdraw a pending follow request. */
export async function unfollow(viewerId: string, targetId: string): Promise<FollowResult> {
  const removed = await deps.prisma.$transaction(async (tx) => {
    await tx.followRequest.deleteMany({ where: { requesterId: viewerId, targetId } });
    return removeFollowEdge(tx, viewerId, targetId);
  });
  await retractNotification(dedupe.follow(targetId, viewerId));
  await retractNotification(dedupe.followRequest(targetId, viewerId));
  if (removed) {
    track('unfollow', viewerId);
    await invalidateGraphCaches(viewerId);
  }
  return { state: 'NONE' };
}

/** Remove someone from your own followers. */
export async function removeFollower(userId: string, followerId: string): Promise<void> {
  await deps.prisma.$transaction((tx) => removeFollowEdge(tx, followerId, userId));
  await invalidateGraphCaches(followerId);
}

export async function listFollowRequests(userId: string, query: { cursor?: string; limit: number }): Promise<Page<FollowRequestView>> {
  const cursor = decodeKeyset(query.cursor);
  const rows = await deps.prisma.followRequest.findMany({
    where: {
      targetId: userId,
      status: 'PENDING',
      requester: { status: 'ACTIVE' },
      ...(cursor ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    select: { id: true, createdAt: true, requester: { select: userSummarySelect } },
  });
  return toPage(rows, query.limit, encodeKeyset, (r) => ({
    id: r.id,
    requester: toUserSummary(r.requester),
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function respondToFollowRequest(userId: string, requestId: string, accept: boolean): Promise<void> {
  // The request must be addressed to the caller; anyone else's id is a 404.
  const request = await deps.prisma.followRequest.findFirst({
    where: { id: requestId, targetId: userId, status: 'PENDING' },
    select: { id: true, requesterId: true },
  });
  if (!request) throw Errors.notFound('Follow request');

  await deps.prisma.$transaction(async (tx) => {
    await tx.followRequest.update({ where: { id: request.id }, data: { status: accept ? 'ACCEPTED' : 'REJECTED' } });
    if (accept) await addFollowEdge(tx, request.requesterId, userId);
  });
  await retractNotification(dedupe.followRequest(userId, request.requesterId));
  if (accept) {
    await notify({ type: 'FOLLOW_ACCEPTED', recipientId: request.requesterId, actorId: userId, entityType: 'USER', entityId: userId });
    await invalidateGraphCaches(request.requesterId);
  }
}

/** When an account switches from private to public, pending requests are approved. */
export async function acceptAllPendingRequests(userId: string): Promise<number> {
  const pending = await deps.prisma.followRequest.findMany({
    where: { targetId: userId, status: 'PENDING' },
    select: { id: true, requesterId: true },
  });
  for (const request of pending) {
    await deps.prisma.$transaction(async (tx) => {
      await tx.followRequest.update({ where: { id: request.id }, data: { status: 'ACCEPTED' } });
      await addFollowEdge(tx, request.requesterId, userId);
    });
    await retractNotification(dedupe.followRequest(userId, request.requesterId));
  }
  if (pending.length) await invalidateGraphCaches(...pending.map((p) => p.requesterId));
  return pending.length;
}

// ------------------------------------------------- block / mute / restrict --

export async function block(viewerId: string, targetId: string): Promise<void> {
  if (viewerId === targetId) throw Errors.badRequest('You cannot block yourself.');
  const target = await deps.prisma.user.findFirst({ where: { id: targetId, deletedAt: null }, select: { id: true } });
  if (!target) throw Errors.notFound('Account');

  await deps.prisma.$transaction(async (tx) => {
    await tx.block.createMany({ data: [{ blockerId: viewerId, blockedId: targetId }], skipDuplicates: true });
    // Blocking severs the relationship in both directions.
    await removeFollowEdge(tx, viewerId, targetId);
    await removeFollowEdge(tx, targetId, viewerId);
    await tx.followRequest.deleteMany({
      where: {
        OR: [
          { requesterId: viewerId, targetId },
          { requesterId: targetId, targetId: viewerId },
        ],
      },
    });
    // Neither side should keep being shown the other in their notifications.
    await tx.notification.deleteMany({
      where: {
        OR: [
          { recipientId: viewerId, actorId: targetId },
          { recipientId: targetId, actorId: viewerId },
        ],
      },
    });
  });
  await invalidateGraphCaches(viewerId, targetId);
  await deps.redis.del(unreadCountKey(viewerId), unreadCountKey(targetId));
  for (const userId of [viewerId, targetId]) {
    deps.realtime.toUser(userId, 'notification:count', { unreadCount: await unreadNotificationCount(userId) });
  }
}

export async function unblock(viewerId: string, targetId: string): Promise<void> {
  await deps.prisma.block.deleteMany({ where: { blockerId: viewerId, blockedId: targetId } });
  await invalidateGraphCaches(viewerId, targetId);
}

export async function mute(viewerId: string, targetId: string): Promise<void> {
  if (viewerId === targetId) throw Errors.badRequest('You cannot mute yourself.');
  await requireVisibleUser({ id: targetId }, viewerId);
  await deps.prisma.mute.createMany({ data: [{ muterId: viewerId, mutedId: targetId }], skipDuplicates: true });
  await invalidateGraphCaches(viewerId);
}

export async function unmute(viewerId: string, targetId: string): Promise<void> {
  await deps.prisma.mute.deleteMany({ where: { muterId: viewerId, mutedId: targetId } });
  await invalidateGraphCaches(viewerId);
}

export async function restrict(viewerId: string, targetId: string): Promise<void> {
  if (viewerId === targetId) throw Errors.badRequest('You cannot restrict yourself.');
  await requireVisibleUser({ id: targetId }, viewerId);
  await deps.prisma.restrict.createMany({ data: [{ restricterId: viewerId, restrictedId: targetId }], skipDuplicates: true });
}

export async function unrestrict(viewerId: string, targetId: string): Promise<void> {
  await deps.prisma.restrict.deleteMany({ where: { restricterId: viewerId, restrictedId: targetId } });
}

// ------------------------------------------------------------------- lists --

type Direction = 'followers' | 'following';

/**
 * Followers / following of an account. Honours the owner's privacy: a private
 * account's lists are for approved followers only, and "hide follower list"
 * makes them visible to the owner alone.
 */
export async function listConnections(
  username: string,
  direction: Direction,
  viewerId: string | null,
  query: { cursor?: string; limit: number },
): Promise<Page<UserListItem>> {
  const target = await requireVisibleUser({ username }, viewerId);
  if (viewerId !== target.id) {
    const privacy = await deps.prisma.userPrivacy.findUnique({ where: { userId: target.id }, select: { hideFollowerList: true } });
    if (privacy?.hideFollowerList) throw Errors.forbidden('This account keeps its connections private.');
    if (!(await canViewContent(viewerId, target.id))) throw Errors.forbidden('Follow this account to see its connections.');
  }

  const cursor = decodeKeyset(query.cursor);
  const userKey = direction === 'followers' ? 'followerId' : 'followingId';
  const relation = direction === 'followers' ? 'follower' : 'following';
  const rows = await deps.prisma.follow.findMany({
    where: {
      ...(direction === 'followers' ? { followingId: target.id } : { followerId: target.id }),
      [relation]: {
        status: 'ACTIVE',
        ...(viewerId
          ? { blocksMade: { none: { blockedId: viewerId } }, blocksReceived: { none: { blockerId: viewerId } } }
          : {}),
      },
      ...(cursor
        ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, [userKey]: { lt: cursor.id } }] }
        : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { [userKey]: 'desc' }],
    take: query.limit + 1,
    select: { createdAt: true, followerId: true, followingId: true, follower: { select: userListSelect }, following: { select: userListSelect } },
  });
  const page = toPage(
    rows,
    query.limit,
    (r) => encodeKeyset({ createdAt: r.createdAt, id: r[userKey] }),
    (r) => r[relation],
  );
  return { items: await toUserListItems(page.items, viewerId), nextCursor: page.nextCursor };
}

/** People the viewer follows who also follow `targetId` ("followed by …"). */
export async function mutualConnections(
  viewerId: string,
  targetId: string,
  limit: number,
): Promise<{ count: number; ids: string[] }> {
  if (viewerId === targetId) return { count: 0, ids: [] };
  const rows = await deps.prisma.$queryRaw<{ id: string; total: bigint }[]>(Prisma.sql`
    SELECT mine.following_id AS id, count(*) OVER () AS total
    FROM follows mine
    JOIN follows theirs ON theirs.follower_id = mine.following_id AND theirs.following_id = ${targetId}::uuid
    JOIN users u ON u.id = mine.following_id AND u.status = 'ACTIVE'
    WHERE mine.follower_id = ${viewerId}::uuid
    ORDER BY mine.created_at DESC
    LIMIT ${limit}
  `);
  return { count: rows.length ? Number(rows[0]!.total) : 0, ids: rows.map((r) => r.id) };
}

export async function listMutuals(username: string, viewerId: string, limit: number): Promise<UserListItem[]> {
  const target = await requireVisibleUser({ username }, viewerId);
  const { ids } = await mutualConnections(viewerId, target.id, limit);
  if (ids.length === 0) return [];
  const rows = await deps.prisma.user.findMany({ where: { id: { in: ids } }, select: userListSelect });
  const order = new Map(ids.map((id, index) => [id, index]));
  rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  return toUserListItems(rows, viewerId);
}

async function listEdgeTargets(
  kind: 'block' | 'mute' | 'restrict',
  userId: string,
  query: { cursor?: string; limit: number },
): Promise<Page<UserListItem>> {
  const cursor = decodeKeyset(query.cursor);
  const keyset = (idField: string) =>
    cursor ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, [idField]: { lt: cursor.id } }] } : {};
  const take = query.limit + 1;

  let rows: { createdAt: Date; id: string; user: Prisma.UserGetPayload<{ select: typeof userListSelect }> }[];
  if (kind === 'block') {
    const found = await deps.prisma.block.findMany({
      where: { blockerId: userId, ...keyset('blockedId') },
      orderBy: [{ createdAt: 'desc' }, { blockedId: 'desc' }],
      take,
      select: { createdAt: true, blockedId: true, blocked: { select: userListSelect } },
    });
    rows = found.map((r) => ({ createdAt: r.createdAt, id: r.blockedId, user: r.blocked }));
  } else if (kind === 'mute') {
    const found = await deps.prisma.mute.findMany({
      where: { muterId: userId, ...keyset('mutedId') },
      orderBy: [{ createdAt: 'desc' }, { mutedId: 'desc' }],
      take,
      select: { createdAt: true, mutedId: true, muted: { select: userListSelect } },
    });
    rows = found.map((r) => ({ createdAt: r.createdAt, id: r.mutedId, user: r.muted }));
  } else {
    const found = await deps.prisma.restrict.findMany({
      where: { restricterId: userId, ...keyset('restrictedId') },
      orderBy: [{ createdAt: 'desc' }, { restrictedId: 'desc' }],
      take,
      select: { createdAt: true, restrictedId: true, restricted: { select: userListSelect } },
    });
    rows = found.map((r) => ({ createdAt: r.createdAt, id: r.restrictedId, user: r.restricted }));
  }
  const page = toPage(rows, query.limit, encodeKeyset, (r) => r.user);
  return { items: await toUserListItems(page.items, userId), nextCursor: page.nextCursor };
}

export const listBlocked = (userId: string, query: { cursor?: string; limit: number }) => listEdgeTargets('block', userId, query);
export const listMuted = (userId: string, query: { cursor?: string; limit: number }) => listEdgeTargets('mute', userId, query);
export const listRestricted = (userId: string, query: { cursor?: string; limit: number }) => listEdgeTargets('restrict', userId, query);

// ------------------------------------------------------------- suggestions --

interface SuggestionRow {
  id: string;
  /** Why this person is suggested. Always a statement that is actually true of them. */
  reason: string;
}

/** Drop every cached suggestion list (a privacy change affects other people's lists). */
export async function invalidateSuggestionCaches(): Promise<void> {
  // SCAN, not KEYS: this must not stall Redis while it walks the keyspace.
  let cursor = '0';
  do {
    const [next, keys] = await deps.redis.scan(cursor, 'MATCH', 'suggest:users:*', 'COUNT', 500);
    if (keys.length) await deps.redis.del(...keys);
    cursor = next;
  } while (cursor !== '0');
}

/**
 * "People you may know".
 *
 * For a student, in this order:
 *  1. their own batch, then course, then department (people they are likely
 *     to sit next to);
 *  2. friends of friends, ranked by how many of the viewer's connections
 *     follow them;
 *  3. everyone else at their college, most-followed first.
 *
 * The reason attached to each person says which of those it was. A mutual
 * count is a real count from the follow graph, and an academic reason is only
 * ever given for someone who has left their academic details visible.
 *
 * Excludes accounts already followed, requested, blocked, muted, or opted out
 * of discovery (search_visible = false). Accounts that are not students
 * (staff) fall back to friends-of-friends and well-followed accounts. `only`
 * narrows to creator-type accounts for the "suggested creators" surface.
 */
export async function suggestUsers(
  viewerId: string | null,
  limit: number,
  only?: 'creators',
): Promise<UserListItem[]> {
  const cacheKey = viewerId && !only ? `suggest:users:${viewerId}` : null;
  let ranked: SuggestionRow[] | null = null;
  if (cacheKey) {
    const cached = await deps.redis.get(cacheKey);
    if (cached) ranked = JSON.parse(cached) as SuggestionRow[];
  }

  if (!ranked) {
    const typeFilter = only === 'creators' ? Prisma.sql`AND u.account_type IN ('CREATOR', 'BUSINESS', 'ORGANIZATION')` : Prisma.empty;
    const me = viewerId ?? '00000000-0000-0000-0000-000000000000';
    const eligible = Prisma.sql`
      u.status = 'ACTIVE' AND u.deleted_at IS NULL AND upv.search_visible AND u.id <> ${me}::uuid
      ${typeFilter}
      AND NOT EXISTS (SELECT 1 FROM follows x WHERE x.follower_id = ${me}::uuid AND x.following_id = u.id)
      AND NOT EXISTS (SELECT 1 FROM follow_requests r WHERE r.requester_id = ${me}::uuid AND r.target_id = u.id AND r.status = 'PENDING')
      AND NOT EXISTS (SELECT 1 FROM mutes m WHERE m.muter_id = ${me}::uuid AND m.muted_id = u.id)
      AND ${notBlockedSql(viewerId, Prisma.sql`u.id`)}
    `;

    const membership =
      viewerId && !only
        ? await deps.prisma.collegeMembership.findUnique({
            where: { userId: viewerId },
            select: {
              collegeId: true,
              departmentId: true,
              courseId: true,
              batchId: true,
              college: { select: { name: true, shortName: true } },
            },
          })
        : null;

    // Classmates: same batch (3), same course (2), same department (1); the
    // rest of the college is tier 0. A hidden department never counts.
    const campus = membership
      ? await deps.prisma.$queryRaw<{ id: string; tier: number; department: string | null; course: string | null }[]>(Prisma.sql`
          SELECT u.id,
                 CASE WHEN NOT upv.show_academic_info THEN 0
                      WHEN cm.batch_id IS NOT NULL AND cm.batch_id = ${membership.batchId}::uuid THEN 3
                      WHEN cm.course_id IS NOT NULL AND cm.course_id = ${membership.courseId}::uuid THEN 2
                      WHEN cm.department_id IS NOT NULL AND cm.department_id = ${membership.departmentId}::uuid THEN 1
                      ELSE 0 END AS tier,
                 d.name AS department,
                 c.name AS course
          FROM college_memberships cm
          JOIN users u ON u.id = cm.user_id
          JOIN user_profiles up ON up.user_id = u.id
          JOIN user_privacy upv ON upv.user_id = u.id
          LEFT JOIN departments d ON d.id = cm.department_id
          LEFT JOIN courses c ON c.id = cm.course_id
          WHERE cm.college_id = ${membership.collegeId}::uuid AND ${eligible}
          ORDER BY tier DESC, up.followers_count DESC, u.id
          LIMIT 60
        `)
      : [];

    const graph = viewerId
      ? await deps.prisma.$queryRaw<{ id: string; mutuals: number }[]>(Prisma.sql`
          SELECT u.id, count(*)::int AS mutuals
          FROM follows mine
          JOIN follows theirs ON theirs.follower_id = mine.following_id
          JOIN users u ON u.id = theirs.following_id
          JOIN user_privacy upv ON upv.user_id = u.id
          WHERE mine.follower_id = ${viewerId}::uuid AND ${eligible}
          GROUP BY u.id
          ORDER BY mutuals DESC, u.id
          LIMIT 40
        `)
      : [];

    const collegeName = membership ? (membership.college.shortName ?? membership.college.name) : null;
    const classmateReason = (row: (typeof campus)[number]): string =>
      row.tier === 3
        ? `In your batch${row.course ? ` · ${row.course}` : ''}`
        : row.tier === 2
          ? `Same course${row.course ? ` · ${row.course}` : ''}`
          : `Same department${row.department ? ` · ${row.department}` : ''}`;
    const mutualReason = (count: number) => `Followed by ${count} ${count === 1 ? 'person' : 'people'} you follow`;

    const order: SuggestionRow[] = [
      ...campus.filter((row) => row.tier > 0).map((row) => ({ id: row.id, reason: classmateReason(row) })),
      ...graph.map((row) => ({ id: row.id, reason: mutualReason(row.mutuals) })),
      ...campus.filter((row) => row.tier === 0).map((row) => ({ id: row.id, reason: `At ${collegeName}` })),
    ];

    if (!membership) {
      // Not a student (staff, or a signed-out caller on an internal path):
      // there is no campus to draw from, so top up with well-followed accounts.
      const popular = await deps.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
        SELECT u.id
        FROM users u
        JOIN user_profiles up ON up.user_id = u.id
        JOIN user_privacy upv ON upv.user_id = u.id
        WHERE ${eligible}
        ORDER BY (up.is_identity_verified OR up.is_official) DESC, up.followers_count DESC, u.id
        LIMIT 40
      `);
      order.push(...popular.map((row) => ({ id: row.id, reason: `Popular on ${brand.name}` })));
    }

    const seen = new Set<string>();
    ranked = order.filter((row) => (seen.has(row.id) ? false : (seen.add(row.id), true)));
    if (cacheKey) await deps.redis.set(cacheKey, JSON.stringify(ranked), 'EX', 600);
  }

  const top = ranked.slice(0, limit);
  if (top.length === 0) return [];
  const rows = await deps.prisma.user.findMany({ where: { id: { in: top.map((t) => t.id) }, status: 'ACTIVE' }, select: userListSelect });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ordered = top.flatMap((t) => (byId.has(t.id) ? [byId.get(t.id)!] : []));
  const reasons = new Map(top.map((t) => [t.id, t.reason]));
  return toUserListItems(ordered, viewerId, reasons);
}
