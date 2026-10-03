import type { Prisma } from '@app/database';
import { publicVariantUrl } from '@app/storage';
import type { RelationshipView, UserListItem, UserSummary } from '@app/types';
import { deps } from './deps';
import { Errors } from './errors';

/**
 * The one select used whenever another user is shown. It lists exactly the
 * public-safe columns, so email, phone, password hash and verification
 * details cannot be serialised by accident.
 */
export const userSummarySelect = {
  id: true,
  username: true,
  accountType: true,
  status: true,
  profile: {
    select: {
      displayName: true,
      isIdentityVerified: true,
      isOfficial: true,
      isCreatorVerified: true,
      avatar: { select: { status: true, variants: true } },
    },
  },
  // Presence only: which college is never part of a summary.
  membership: { select: { id: true } },
} satisfies Prisma.UserSelect;

/**
 * A row selected with `userSummarySelect`. Callers that select more of the
 * membership for their own use (e.g. `/auth/me`) may pass it as-is: only its
 * presence is read here.
 */
export type UserSummaryRow = Omit<Prisma.UserGetPayload<{ select: typeof userSummarySelect }>, 'membership'> & {
  membership: object | null;
};

export function toUserSummary(row: UserSummaryRow): UserSummary {
  return {
    id: row.id,
    username: row.username,
    displayName: row.profile?.displayName ?? row.username,
    avatarUrl: publicVariantUrl(deps.storage, row.profile?.avatar, ['medium', 'thumb']),
    accountType: row.accountType,
    badges: {
      identity: row.profile?.isIdentityVerified ?? false,
      official: row.profile?.isOfficial ?? false,
      creator: row.profile?.isCreatorVerified ?? false,
      student: row.membership !== null,
    },
  };
}

export const userListSelect = {
  ...userSummarySelect,
  profile: {
    select: { ...userSummarySelect.profile.select, bio: true, followersCount: true },
  },
} satisfies Prisma.UserSelect;

export type UserListRow = Prisma.UserGetPayload<{ select: typeof userListSelect }>;

const EMPTY_RELATIONSHIP: RelationshipView = {
  following: false,
  followedBy: false,
  requested: false,
  blocking: false,
  blockedBy: false,
  muting: false,
  restricting: false,
};

/** Relationship of `viewerId` towards each of `targetIds`, in six batched queries. */
export async function loadRelationships(viewerId: string, targetIds: string[]): Promise<Map<string, RelationshipView>> {
  const out = new Map<string, RelationshipView>();
  const ids = [...new Set(targetIds)].filter((id) => id !== viewerId);
  for (const id of ids) out.set(id, { ...EMPTY_RELATIONSHIP });
  if (ids.length === 0) return out;

  const { prisma } = deps;
  const [following, followedBy, requested, blocking, blockedBy, muting, restricting] = await Promise.all([
    prisma.follow.findMany({ where: { followerId: viewerId, followingId: { in: ids } }, select: { followingId: true } }),
    prisma.follow.findMany({ where: { followingId: viewerId, followerId: { in: ids } }, select: { followerId: true } }),
    prisma.followRequest.findMany({
      where: { requesterId: viewerId, targetId: { in: ids }, status: 'PENDING' },
      select: { targetId: true },
    }),
    prisma.block.findMany({ where: { blockerId: viewerId, blockedId: { in: ids } }, select: { blockedId: true } }),
    prisma.block.findMany({ where: { blockedId: viewerId, blockerId: { in: ids } }, select: { blockerId: true } }),
    prisma.mute.findMany({ where: { muterId: viewerId, mutedId: { in: ids } }, select: { mutedId: true } }),
    prisma.restrict.findMany({
      where: { restricterId: viewerId, restrictedId: { in: ids } },
      select: { restrictedId: true },
    }),
  ]);

  for (const r of following) out.get(r.followingId)!.following = true;
  for (const r of followedBy) out.get(r.followerId)!.followedBy = true;
  for (const r of requested) out.get(r.targetId)!.requested = true;
  for (const r of blocking) out.get(r.blockedId)!.blocking = true;
  for (const r of blockedBy) out.get(r.blockerId)!.blockedBy = true;
  for (const r of muting) out.get(r.mutedId)!.muting = true;
  for (const r of restricting) out.get(r.restrictedId)!.restricting = true;
  return out;
}

export async function loadRelationship(viewerId: string | null, targetId: string): Promise<RelationshipView | null> {
  if (!viewerId || viewerId === targetId) return null;
  return (await loadRelationships(viewerId, [targetId])).get(targetId) ?? { ...EMPTY_RELATIONSHIP };
}

export async function toUserListItems(
  rows: UserListRow[],
  viewerId: string | null,
  reasons?: Map<string, string>,
): Promise<UserListItem[]> {
  const relationships = viewerId
    ? await loadRelationships(
        viewerId,
        rows.map((r) => r.id),
      )
    : new Map<string, RelationshipView>();
  return rows.map((row) => ({
    ...toUserSummary(row),
    bio: row.profile?.bio ?? '',
    followersCount: row.profile?.followersCount ?? 0,
    relationship: viewerId && viewerId !== row.id ? (relationships.get(row.id) ?? { ...EMPTY_RELATIONSHIP }) : null,
    reason: reasons?.get(row.id),
  }));
}

/** Fetch user summaries by id, preserving the order of `ids`. */
export async function loadUserSummaries(ids: string[]): Promise<Map<string, UserSummary>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await deps.prisma.user.findMany({ where: { id: { in: unique } }, select: userSummarySelect });
  return new Map(rows.map((r) => [r.id, toUserSummary(r)]));
}

/** True when either user has blocked the other. */
export async function isBlockedEitherWay(a: string, b: string): Promise<boolean> {
  if (a === b) return false;
  const block = await deps.prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: a, blockedId: b },
        { blockerId: b, blockedId: a },
      ],
    },
    select: { blockerId: true },
  });
  return block !== null;
}

/**
 * Resolve an ACTIVE account that the viewer is allowed to know exists.
 * A blocked viewer gets the same 404 as for a missing account, so blocking
 * cannot be probed.
 */
export async function requireVisibleUser(
  where: { id: string } | { username: string },
  viewerId: string | null,
): Promise<{ id: string; username: string }> {
  const user = await deps.prisma.user.findFirst({
    where: { ...where, status: 'ACTIVE', deletedAt: null },
    select: { id: true, username: true },
  });
  if (!user) throw Errors.notFound('Account');
  if (viewerId && viewerId !== user.id) {
    const blockedByTarget = await deps.prisma.block.findUnique({
      where: { blockerId_blockedId: { blockerId: user.id, blockedId: viewerId } },
      select: { blockerId: true },
    });
    if (blockedByTarget) throw Errors.notFound('Account');
  }
  return user;
}

/**
 * Can the viewer see this account's content (posts, followers, stories)?
 * Public accounts: anyone not blocked. Private accounts: followers only.
 */
export async function canViewContent(viewerId: string | null, targetId: string): Promise<boolean> {
  if (viewerId === targetId) return true;
  const privacy = await deps.prisma.userPrivacy.findUnique({ where: { userId: targetId }, select: { isPrivate: true } });
  if (viewerId && (await isBlockedEitherWay(viewerId, targetId))) return false;
  if (!privacy?.isPrivate) return true;
  if (!viewerId) return false;
  const follow = await deps.prisma.follow.findUnique({
    where: { followerId_followingId: { followerId: viewerId, followingId: targetId } },
    select: { followerId: true },
  });
  return follow !== null;
}

export interface ActiveRestrictions {
  comment: boolean;
  account: boolean;
}

/** Moderation restrictions currently in force for a user (cached briefly). */
export async function getActiveRestrictions(userId: string): Promise<ActiveRestrictions> {
  const key = `user:restr:${userId}`;
  const cached = await deps.redis.get(key);
  if (cached) return JSON.parse(cached) as ActiveRestrictions;
  const rows = await deps.prisma.userRestriction.findMany({
    where: { userId, liftedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    select: { type: true },
  });
  const result: ActiveRestrictions = {
    comment: rows.some((r) => r.type === 'COMMENT' || r.type === 'ACCOUNT'),
    account: rows.some((r) => r.type === 'ACCOUNT'),
  };
  await deps.redis.set(key, JSON.stringify(result), 'EX', 60);
  return result;
}

export async function clearRestrictionCache(userId: string): Promise<void> {
  await deps.redis.del(`user:restr:${userId}`);
}

/** Throw if moderation has restricted this user from the given capability. */
export async function assertNotRestricted(userId: string, capability: 'post' | 'comment' | 'message'): Promise<void> {
  const r = await getActiveRestrictions(userId);
  if (capability === 'comment' && r.comment) {
    throw Errors.restricted('Commenting is temporarily restricted on your account.');
  }
  if (r.account) {
    throw Errors.restricted('Your account is temporarily restricted from posting and messaging.');
  }
}
