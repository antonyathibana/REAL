import type { z } from 'zod';
import { verifyPassword } from '@app/auth';
import { Prisma, isUniqueViolation, ownPostWhere, visiblePostWhere } from '@app/database';
import { exportKey, publicVariantUrl } from '@app/storage';
import type {
  AccountType,
  InsightsView,
  Page,
  PostView,
  PrivacyView,
  ProfileView,
  SettingsView,
  UpdatePrivacyInput,
  UpdateSettingsInput,
  updateProfileSchema,
} from '@app/types';
import { audit, enqueueSafely } from '../../core/audit';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';
import type { RequestMeta } from '../../core/http';
import { decodeKeyset, encodeKeyset, keysetOrder, keysetWhere, toPage } from '../../core/pagination';
import {
  canViewContent,
  loadRelationship,
  loadUserSummaries,
  requireVisibleUser,
  toUserSummary,
  userSummarySelect,
} from '../../core/users';
import { acceptAllPendingRequests, invalidateSuggestionCaches, mutualConnections } from '../graph/graph.service';
import { recordAutomatedFlags } from '../moderation/cases';
import { screenContent } from '../moderation/screening';
import { hydrateOrdered } from '../posts/post.view';
import { audienceAllows } from '../posts/posts.service';
import { revokeAllSessions } from '../auth/sessions';
import { getProfileCampus } from '../campus/campus.service';
import { syncBadges } from '../verification/badges';

export type UpdateProfileData = z.output<typeof updateProfileSchema>;

// ----------------------------------------------------------------- profile --

export async function getProfile(username: string, viewerId: string | null): Promise<ProfileView> {
  const { id } = await requireVisibleUser({ username }, viewerId);
  const user = await deps.prisma.user.findUniqueOrThrow({
    where: { id },
    select: {
      ...userSummarySelect,
      createdAt: true,
      profile: {
        select: {
          ...userSummarySelect.profile.select,
          bio: true,
          website: true,
          location: true,
          category: true,
          contactEmail: true,
          followersCount: true,
          followingCount: true,
          postCount: true,
          cover: { select: { status: true, variants: true } },
        },
      },
      privacy: { select: { isPrivate: true, hideFollowerList: true, messagePermission: true } },
    },
  });

  const isSelf = viewerId === id;
  const [relationship, canView, campus, mutuals, activeStory] = await Promise.all([
    loadRelationship(viewerId, id),
    canViewContent(viewerId, id),
    getProfileCampus(viewerId, id),
    viewerId && !isSelf ? mutualConnections(viewerId, id, 3) : Promise.resolve({ count: 0, ids: [] as string[] }),
    deps.prisma.story.findFirst({
      where: { authorId: id, deletedAt: null, status: 'ACTIVE', expiresAt: { gt: new Date() } },
      select: { id: true },
    }),
  ]);
  const mutualUsers = mutuals.ids.length ? await loadUserSummaries(mutuals.ids) : new Map();

  const blocked = Boolean(relationship?.blocking || relationship?.blockedBy);
  const canMessage =
    viewerId !== null &&
    !isSelf &&
    !blocked &&
    (await audienceAllows(user.privacy?.messagePermission ?? 'EVERYONE', viewerId, id));

  return {
    ...toUserSummary(user),
    bio: user.profile?.bio ?? '',
    website: user.profile?.website ?? null,
    location: user.profile?.location ?? null,
    category: user.profile?.category ?? null,
    contactEmail: user.profile?.contactEmail ?? null,
    coverUrl: publicVariantUrl(deps.storage, user.profile?.cover, ['large', 'medium']),
    joinedAt: user.createdAt.toISOString(),
    followersCount: user.profile?.followersCount ?? 0,
    followingCount: user.profile?.followingCount ?? 0,
    postCount: user.profile?.postCount ?? 0,
    isPrivate: user.privacy?.isPrivate ?? false,
    hideFollowerList: user.privacy?.hideFollowerList ?? false,
    isSelf,
    canViewContent: canView,
    canMessage,
    relationship,
    mutuals: { count: mutuals.count, sample: mutuals.ids.flatMap((mid) => (mutualUsers.has(mid) ? [mutualUsers.get(mid)!] : [])) },
    hasActiveStory: Boolean(activeStory) && canView,
    campus,
  };
}

export async function listProfilePosts(
  username: string,
  viewerId: string | null,
  query: { cursor?: string; limit: number; tab: 'posts' | 'media' | 'likes' | 'reposts' },
): Promise<Page<PostView>> {
  const target = await requireVisibleUser({ username }, viewerId);
  const isSelf = viewerId === target.id;
  const cursor = decodeKeyset(query.cursor);

  if (query.tab === 'likes') {
    // Likes are personal: only the account owner can list them.
    if (!isSelf) throw Errors.forbidden('Likes are private.');
    const rows = await deps.prisma.postLike.findMany({
      where: {
        userId: target.id,
        ...(cursor ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, postId: { lt: cursor.id } }] } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { postId: 'desc' }],
      take: query.limit + 1,
      select: { createdAt: true, postId: true },
    });
    const page = toPage(rows, query.limit, (r) => encodeKeyset({ createdAt: r.createdAt, id: r.postId }), (r) => r.postId);
    return { items: await hydrateOrdered(page.items, viewerId), nextCursor: page.nextCursor };
  }

  if (!isSelf && !(await canViewContent(viewerId, target.id))) return { items: [], nextCursor: null };

  if (query.tab === 'reposts') {
    const rows = await deps.prisma.repost.findMany({
      where: {
        userId: target.id,
        ...(cursor ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      select: { id: true, createdAt: true, postId: true },
    });
    const page = toPage(rows, query.limit, encodeKeyset, (r) => r.postId);
    return { items: await hydrateOrdered(page.items, viewerId), nextCursor: page.nextCursor };
  }

  const scope: Prisma.PostWhereInput = isSelf ? ownPostWhere(target.id) : { authorId: target.id, ...visiblePostWhere(viewerId) };
  const rows = await deps.prisma.post.findMany({
    where: {
      AND: [
        scope,
        keysetWhere(cursor),
        query.tab === 'media' ? { type: { in: ['IMAGE', 'VIDEO', 'REEL'] } } : {},
      ],
    },
    orderBy: keysetOrder,
    take: query.limit + 1,
    select: { id: true, createdAt: true },
  });
  const page = toPage(rows, query.limit, encodeKeyset, (r) => r.id);
  return { items: await hydrateOrdered(page.items, viewerId, { includeOwnPending: isSelf }), nextCursor: page.nextCursor };
}

/** A profile picture must be the user's own upload, made for that purpose. */
async function requireOwnMedia(userId: string, mediaId: string, purpose: 'AVATAR' | 'COVER'): Promise<void> {
  const media = await deps.prisma.mediaAsset.findFirst({
    where: { id: mediaId, ownerId: userId, purpose, deletedAt: null, status: { in: ['UPLOADED', 'PROCESSING', 'READY'] } },
    select: { id: true },
  });
  if (!media) throw Errors.field(purpose === 'AVATAR' ? 'avatarMediaId' : 'coverMediaId', 'That image could not be used.');
}

export async function updateProfile(userId: string, input: UpdateProfileData): Promise<ProfileView> {
  if (input.avatarMediaId) await requireOwnMedia(userId, input.avatarMediaId, 'AVATAR');
  if (input.coverMediaId) await requireOwnMedia(userId, input.coverMediaId, 'COVER');

  const text = [input.displayName, input.bio, input.location, input.category].filter(Boolean).join('\n');
  const screening = text ? await screenContent({ kind: 'PROFILE', text, authorId: userId }) : null;
  if (screening?.verdict === 'HOLD') throw Errors.contentRejected('Your profile text breaks our community rules. Please revise it.');

  const user = await deps.prisma.user.update({
    where: { id: userId },
    data: { profile: { update: input } },
    select: { username: true },
  });
  if (screening && screening.hits.length > 0) {
    await recordAutomatedFlags(
      { targetType: 'PROFILE', targetId: userId, targetUserId: userId, snapshot: { displayName: input.displayName, bio: input.bio } },
      screening,
    );
  }
  enqueueSafely(deps.jobs.enqueue('search', 'index', { kind: 'user', id: userId, op: 'upsert' }), 'search.index');
  return getProfile(user.username, userId);
}

const USERNAME_COOLDOWN_SEC = 14 * 24 * 3600;

export async function changeUsername(userId: string, username: string, meta: RequestMeta): Promise<{ username: string }> {
  const cooldownKey = `username:changed:${userId}`;
  const current = await deps.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { username: true } });
  if (current.username === username) return { username };
  if (await deps.redis.exists(cooldownKey)) throw Errors.conflict('You can change your username once every 14 days.');
  try {
    await deps.prisma.user.update({ where: { id: userId }, data: { username } });
  } catch (err) {
    if (isUniqueViolation(err)) throw Errors.conflict('That username is taken.', { username: ['That username is taken.'] });
    throw err;
  }
  await deps.redis.set(cooldownKey, '1', 'EX', USERNAME_COOLDOWN_SEC);
  await audit({ actorType: 'USER', actorId: userId, action: 'user.username_changed', metadata: { from: current.username, to: username }, meta });
  enqueueSafely(deps.jobs.enqueue('search', 'index', { kind: 'user', id: userId, op: 'upsert' }), 'search.index');
  return { username };
}

export async function changeAccountType(userId: string, accountType: AccountType, meta: RequestMeta): Promise<{ accountType: AccountType }> {
  await deps.prisma.user.update({ where: { id: userId }, data: { accountType } });
  // Badges depend on account type (e.g. "official" only applies to businesses).
  await syncBadges(userId);
  await audit({ actorType: 'USER', actorId: userId, action: 'user.account_type_changed', metadata: { accountType }, meta });
  return { accountType };
}

// ------------------------------------------------------ settings / privacy --

export async function getSettings(userId: string): Promise<SettingsView> {
  const s = await deps.prisma.userSetting.upsert({ where: { userId }, create: { userId }, update: {} });
  return {
    language: s.language,
    theme: (['system', 'light', 'dark'].includes(s.theme) ? s.theme : 'system') as SettingsView['theme'],
    autoplayVideos: s.autoplayVideos,
    showSensitiveContent: s.showSensitiveContent,
    notificationPrefs: (s.notificationPrefs ?? {}) as SettingsView['notificationPrefs'],
  };
}

export async function updateSettings(userId: string, input: UpdateSettingsInput): Promise<SettingsView> {
  await deps.prisma.userSetting.upsert({
    where: { userId },
    create: { userId, ...input },
    update: input,
  });
  return getSettings(userId);
}

export async function getPrivacy(userId: string): Promise<PrivacyView> {
  const p = await deps.prisma.userPrivacy.upsert({ where: { userId }, create: { userId }, update: {} });
  return {
    isPrivate: p.isPrivate,
    hideLikes: p.hideLikes,
    hideFollowerList: p.hideFollowerList,
    messagePermission: p.messagePermission,
    mentionPermission: p.mentionPermission,
    tagPermission: p.tagPermission,
    commentPermission: p.commentPermission,
    searchVisible: p.searchVisible,
    activityVisible: p.activityVisible,
    showAcademicInfo: p.showAcademicInfo,
  };
}

export async function updatePrivacy(userId: string, input: UpdatePrivacyInput, meta: RequestMeta): Promise<PrivacyView> {
  const before = await deps.prisma.userPrivacy.findUnique({ where: { userId }, select: { isPrivate: true } });
  await deps.prisma.userPrivacy.upsert({ where: { userId }, create: { userId, ...input }, update: input });
  if (before?.isPrivate && input.isPrivate === false) await acceptAllPendingRequests(userId);
  // Suggestions explain themselves with department and batch; hiding those
  // must take them out of everyone's cached "people you may know".
  if (input.showAcademicInfo !== undefined || input.searchVisible !== undefined) await invalidateSuggestionCaches();
  await audit({ actorType: 'USER', actorId: userId, action: 'user.privacy_updated', metadata: { changed: Object.keys(input) }, meta });
  return getPrivacy(userId);
}

// ------------------------------------------------- deletion & data export --

export async function requestAccountDeletion(
  userId: string,
  password: string | undefined,
  meta: RequestMeta,
): Promise<{ scheduledFor: string }> {
  const user = await deps.prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { passwordHash: true, email: true, emailVerifiedAt: true },
  });
  if (user.passwordHash) {
    if (!password || !(await verifyPassword(user.passwordHash, password))) {
      throw Errors.field('password', 'Enter your current password to confirm.');
    }
  }
  const scheduledFor = new Date(Date.now() + deps.env.ACCOUNT_DELETION_GRACE_DAYS * 86_400_000);
  await deps.prisma.user.update({
    where: { id: userId },
    data: { status: 'PENDING_DELETION', deletionScheduledAt: scheduledFor },
  });
  await audit({ actorType: 'USER', actorId: userId, action: 'user.deletion_requested', entityType: 'USER', entityId: userId, meta });
  if (user.email && user.emailVerifiedAt) {
    enqueueSafely(
      deps.jobs.enqueue('email', 'send', {
        to: user.email,
        template: 'account-deletion-scheduled',
        params: { date: scheduledFor.toISOString().slice(0, 10) },
      }),
      'email.account-deletion',
    );
  }
  return { scheduledFor: scheduledFor.toISOString() };
}

/**
 * Deactivate: a reversible pause. The profile, posts and stories disappear
 * for everyone else and every session ends, but nothing is erased. Signing
 * in again with the password reactivates the account exactly as it was.
 */
export async function deactivateAccount(userId: string, password: string | undefined, meta: RequestMeta): Promise<void> {
  const user = await deps.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { passwordHash: true, status: true } });
  if (!user.passwordHash) {
    // Without a password there would be no way back in to reactivate.
    throw Errors.conflict('Set a password in Settings → Security before deactivating, so you can sign back in.');
  }
  if (!password || !(await verifyPassword(user.passwordHash, password))) {
    throw Errors.field('password', 'Enter your current password to confirm.');
  }
  const updated = await deps.prisma.user.updateMany({ where: { id: userId, status: 'ACTIVE' }, data: { status: 'DEACTIVATED' } });
  if (updated.count !== 1) throw Errors.conflict('This account cannot be deactivated right now.');
  await revokeAllSessions(userId, 'DEACTIVATED');
  await audit({ actorType: 'USER', actorId: userId, action: 'user.deactivated', entityType: 'USER', entityId: userId, meta });
  enqueueSafely(deps.jobs.enqueue('search', 'index', { kind: 'user', id: userId, op: 'remove' }), 'search.index');
}

export async function cancelAccountDeletion(userId: string, meta: RequestMeta): Promise<void> {
  const updated = await deps.prisma.user.updateMany({
    where: { id: userId, status: 'PENDING_DELETION' },
    data: { status: 'ACTIVE', deletionScheduledAt: null },
  });
  if (updated.count !== 1) throw Errors.conflict('This account is not scheduled for deletion.');
  await audit({ actorType: 'USER', actorId: userId, action: 'user.deletion_cancelled', entityType: 'USER', entityId: userId, meta });
}

export async function requestDataExport(userId: string, meta: RequestMeta): Promise<{ id: string; status: string }> {
  const since = new Date(Date.now() - 24 * 3600_000);
  const recent = await deps.prisma.dataExportRequest.findFirst({
    where: { userId, requestedAt: { gte: since }, status: { in: ['PENDING', 'PROCESSING', 'READY'] } },
    select: { id: true },
  });
  if (recent) throw Errors.conflict('You already requested an export in the last 24 hours.');
  const request = await deps.prisma.dataExportRequest.create({ data: { userId }, select: { id: true, status: true } });
  await deps.jobs.enqueue('maintenance', 'data-export', { exportId: request.id }, { jobId: `export:${request.id}` });
  await audit({ actorType: 'USER', actorId: userId, action: 'user.export_requested', entityType: 'EXPORT', entityId: request.id, meta });
  return request;
}

export async function listDataExports(userId: string) {
  const rows = await deps.prisma.dataExportRequest.findMany({
    where: { userId },
    orderBy: { requestedAt: 'desc' },
    take: 10,
  });
  return Promise.all(
    rows.map(async (r) => {
      const available = r.status === 'READY' && r.fileKey && (!r.expiresAt || r.expiresAt > new Date());
      return {
        id: r.id,
        status: available || r.status !== 'READY' ? r.status : 'EXPIRED',
        requestedAt: r.requestedAt.toISOString(),
        completedAt: r.completedAt?.toISOString() ?? null,
        expiresAt: r.expiresAt?.toISOString() ?? null,
        // A short-lived signed link; the archive itself lives in the private bucket.
        downloadUrl: available
          ? await deps.storage.presignGet('private', exportKey(userId, r.id), { expiresInSec: 300, downloadName: 'real-data-export.json.gz' })
          : null,
      };
    }),
  );
}

// -------------------------------------------------------------------- push --

export async function savePushSubscription(
  userId: string,
  sessionId: string,
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
): Promise<void> {
  const session = await deps.prisma.userSession.findFirst({ where: { id: sessionId, userId }, select: { deviceId: true } });
  if (!session?.deviceId) throw Errors.badRequest('This device is not registered. Sign in again.');
  await deps.prisma.userDevice.update({ where: { id: session.deviceId }, data: { pushSubscription: subscription } });
}

export async function removePushSubscription(userId: string, sessionId: string): Promise<void> {
  const session = await deps.prisma.userSession.findFirst({ where: { id: sessionId, userId }, select: { deviceId: true } });
  if (!session?.deviceId) return;
  await deps.prisma.userDevice.update({ where: { id: session.deviceId }, data: { pushSubscription: Prisma.DbNull } });
}

// ---------------------------------------------------------------- insights --

const INSIGHTS_WINDOW_DAYS = 28;

/** The caller's own reach and engagement over the last 28 days. */
export async function getInsights(userId: string): Promise<InsightsView> {
  const since = new Date(Date.now() - INSIGHTS_WINDOW_DAYS * 86_400_000);
  const [profile, newFollowers, totals, top] = await Promise.all([
    deps.prisma.userProfile.findUnique({ where: { userId }, select: { followersCount: true } }),
    deps.prisma.follow.count({ where: { followingId: userId, createdAt: { gte: since } } }),
    deps.prisma.post.aggregate({
      where: { authorId: userId, deletedAt: null, createdAt: { gte: since } },
      _count: { _all: true },
      _sum: { viewCount: true, likeCount: true, commentCount: true, repostCount: true, quoteCount: true },
    }),
    deps.prisma.post.findMany({
      where: { authorId: userId, deletedAt: null, status: 'ACTIVE', createdAt: { gte: since } },
      orderBy: [{ likeCount: 'desc' }, { commentCount: 'desc' }, { createdAt: 'desc' }],
      take: 5,
      select: { id: true },
    }),
  ]);
  const views = totals._sum.viewCount ?? 0;
  const likes = totals._sum.likeCount ?? 0;
  const comments = totals._sum.commentCount ?? 0;
  const reposts = (totals._sum.repostCount ?? 0) + (totals._sum.quoteCount ?? 0);
  return {
    windowDays: INSIGHTS_WINDOW_DAYS,
    followers: profile?.followersCount ?? 0,
    newFollowers,
    posts: totals._count._all,
    views,
    likes,
    comments,
    reposts,
    engagementRate: views > 0 ? (likes + comments + reposts) / views : null,
    topPosts: await hydrateOrdered(
      top.map((p) => p.id),
      userId,
    ),
  };
}
