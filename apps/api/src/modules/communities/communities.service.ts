import { randomBytes } from 'node:crypto';
import { limits } from '@app/config';
import { Prisma, visiblePostWhere, type CommunityRole } from '@app/database';
import {
  communitySlug,
  type CommunityMemberView,
  type CommunityView,
  type Page,
  type PostView,
  type createCommunitySchema,
  type createPostSchema,
  type updateCommunitySchema,
} from '@app/types';
import type { z } from 'zod';
import { audit, enqueueSafely } from '../../core/audit';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';
import type { RequestMeta } from '../../core/http';
import { decodeKeyset, decodeOffset, encodeKeyset, keysetOrder, keysetWhere, offsetPage, toPage } from '../../core/pagination';
import { assertNotRestricted, toUserSummary, userSummarySelect } from '../../core/users';
import { requireMembership } from '../campus/campus.service';
import { screenContent } from '../moderation/screening';
import { notify } from '../notifications/notify';
import { hydrateOrdered } from '../posts/post.view';
import { createPost } from '../posts/posts.service';

/**
 * Communities: Reddit-style discussion spaces inside one college.
 *
 * Every rule here is enforced on the server:
 *   - a community belongs to ONE college; a student only ever sees, joins or
 *     posts in communities of their own college (another college's community
 *     is a 404, never a 403, so its existence does not leak);
 *   - reading needs only a campus membership; posting needs joining;
 *   - pinning and removing posts needs a community MODERATOR / OWNER, or a
 *     college MODERATOR / COLLEGE_ADMIN;
 *   - renaming and appointing moderators needs the OWNER or a COLLEGE_ADMIN.
 *
 * Community posts are ordinary posts with `community_id` set, so comments,
 * likes, polls, reports and platform moderation apply to them unchanged.
 */

type CreateCommunityData = z.output<typeof createCommunitySchema>;
type UpdateCommunityData = z.output<typeof updateCommunitySchema>;
type CreatePostData = z.output<typeof createPostSchema>;

const communitySelect = {
  id: true,
  collegeId: true,
  slug: true,
  name: true,
  description: true,
  category: true,
  memberCount: true,
  postCount: true,
  createdAt: true,
} satisfies Prisma.CommunitySelect;

type CommunityRow = Prisma.CommunityGetPayload<{ select: typeof communitySelect }>;
type Campus = Awaited<ReturnType<typeof requireMembership>>;

function canModerate(campus: Campus, role: CommunityRole | null): boolean {
  return role === 'OWNER' || role === 'MODERATOR' || campus.role === 'MODERATOR' || campus.role === 'COLLEGE_ADMIN';
}

function canManage(campus: Campus, role: CommunityRole | null): boolean {
  return role === 'OWNER' || campus.role === 'COLLEGE_ADMIN';
}

function toCommunityView(row: CommunityRow, campus: Campus, role: CommunityRole | null): CommunityView {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    category: row.category,
    memberCount: row.memberCount,
    postCount: row.postCount,
    createdAt: row.createdAt.toISOString(),
    viewer: { role, canModerate: canModerate(campus, role), canManage: canManage(campus, role) },
  };
}

async function viewerRole(communityId: string, userId: string): Promise<CommunityRole | null> {
  const member = await deps.prisma.communityMember.findUnique({
    where: { communityId_userId: { communityId, userId } },
    select: { role: true },
  });
  return member?.role ?? null;
}

/**
 * The caller's campus, the community (looked up inside that campus only) and
 * the caller's role in it. Every endpoint starts here.
 */
async function load(userId: string, slug: string): Promise<{ campus: Campus; community: CommunityRow; role: CommunityRole | null }> {
  const campus = await requireMembership(userId);
  const community = await deps.prisma.community.findUnique({
    where: { collegeId_slug: { collegeId: campus.collegeId, slug } },
    select: communitySelect,
  });
  if (!community) throw Errors.notFound('Community');
  return { campus, community, role: await viewerRole(community.id, userId) };
}

/** Name and description must pass the same automated rules as profile text. */
async function screenCommunityText(userId: string, name: string, description: string): Promise<void> {
  const screening = await screenContent({ kind: 'PROFILE', text: `${name}\n${description}`, authorId: userId });
  // A community has no "held for review" state: anything that would be held is refused.
  if (screening.verdict === 'HOLD') {
    throw Errors.contentRejected('That name or description breaks our community rules. Try different wording.');
  }
}

async function assertNameFree(collegeId: string, name: string, exceptId?: string): Promise<void> {
  const taken = await deps.prisma.community.findFirst({
    where: { collegeId, name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (taken) throw Errors.conflict('Your college already has a community with this name.', { name: ['Choose another name.'] });
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

// ------------------------------------------------------------------- read --

export async function listCommunities(
  userId: string,
  query: { cursor?: string; limit: number; filter: 'all' | 'joined'; q?: string },
): Promise<Page<CommunityView>> {
  const campus = await requireMembership(userId);
  const offset = decodeOffset(query.cursor);
  const where: Prisma.CommunityWhereInput = {
    collegeId: campus.collegeId,
    ...(query.filter === 'joined' ? { members: { some: { userId } } } : {}),
    ...(query.q ? { name: { contains: query.q, mode: 'insensitive' } } : {}),
  };
  const rows = await deps.prisma.community.findMany({
    where,
    // Biggest first, then newest; id last so the order is total and pages never overlap.
    orderBy: [{ memberCount: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
    skip: offset,
    take: query.limit + 1,
    select: { ...communitySelect, members: { where: { userId }, select: { role: true } } },
  });
  const page = rows.slice(0, query.limit);
  return offsetPage(
    page.map((row) => toCommunityView(row, campus, row.members[0]?.role ?? null)),
    offset,
    query.limit,
    rows.length,
  );
}

export async function getCommunity(userId: string, slug: string): Promise<CommunityView> {
  const { campus, community, role } = await load(userId, slug);
  return toCommunityView(community, campus, role);
}

/** Visible, ACTIVE posts of one community, minus authors the viewer muted. */
function communityPostsWhere(communityId: string, viewerId: string, extra: Prisma.PostWhereInput): Prisma.PostWhereInput {
  return {
    AND: [
      visiblePostWhere(viewerId),
      { communityId },
      { NOT: { author: { mutesReceived: { some: { muterId: viewerId } } } } },
      extra,
    ],
  };
}

/** Pinned posts, newest pin first. At most `limits.community.maxPinned`. */
export async function listPinnedPosts(userId: string, slug: string): Promise<PostView[]> {
  const { community } = await load(userId, slug);
  const rows = await deps.prisma.post.findMany({
    where: communityPostsWhere(community.id, userId, { pinnedAt: { not: null } }),
    orderBy: [{ pinnedAt: 'desc' }, { id: 'desc' }],
    take: limits.community.maxPinned,
    select: { id: true },
  });
  return hydrateOrdered(
    rows.map((r) => r.id),
    userId,
  );
}

/**
 * The discussion list, pinned posts excluded (they are shown above it).
 *   new: latest first, keyset-paginated.
 *   top: most discussed in the last 30 days (comments, then likes).
 */
export async function listCommunityPosts(
  userId: string,
  slug: string,
  query: { cursor?: string; limit: number; sort: 'new' | 'top' },
): Promise<Page<PostView>> {
  const { community } = await load(userId, slug);
  if (query.sort === 'top') {
    const offset = decodeOffset(query.cursor, 500);
    const rows = await deps.prisma.post.findMany({
      where: communityPostsWhere(community.id, userId, { pinnedAt: null, createdAt: { gte: new Date(Date.now() - 30 * 86_400_000) } }),
      orderBy: [{ commentCount: 'desc' }, { likeCount: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      skip: offset,
      take: query.limit + 1,
      select: { id: true },
    });
    const items = await hydrateOrdered(
      rows.slice(0, query.limit).map((r) => r.id),
      userId,
    );
    return offsetPage(items, offset, query.limit, rows.length);
  }

  const cursor = decodeKeyset(query.cursor);
  const rows = await deps.prisma.post.findMany({
    where: communityPostsWhere(community.id, userId, { pinnedAt: null, ...keysetWhere(cursor) }),
    orderBy: keysetOrder,
    take: query.limit + 1,
    select: { id: true, createdAt: true },
  });
  const page = toPage(rows, query.limit, encodeKeyset, (r) => r.id);
  return { items: await hydrateOrdered(page.items, userId), nextCursor: page.nextCursor };
}

export async function listMembers(userId: string, slug: string, query: { cursor?: string; limit: number }): Promise<Page<CommunityMemberView>> {
  const { community } = await load(userId, slug);
  const offset = decodeOffset(query.cursor);
  const rows = await deps.prisma.communityMember.findMany({
    where: {
      communityId: community.id,
      user: {
        status: 'ACTIVE',
        deletedAt: null,
        blocksMade: { none: { blockedId: userId } },
        blocksReceived: { none: { blockerId: userId } },
      },
    },
    // Enum order in the database is MEMBER, MODERATOR, OWNER: descending puts the owner first.
    orderBy: [{ role: 'desc' }, { createdAt: 'asc' }, { userId: 'asc' }],
    skip: offset,
    take: query.limit + 1,
    select: { role: true, createdAt: true, user: { select: userSummarySelect } },
  });
  const items = rows.slice(0, query.limit).map((m) => ({ user: toUserSummary(m.user), role: m.role, joinedAt: m.createdAt.toISOString() }));
  return offsetPage(items, offset, query.limit, rows.length);
}

// ------------------------------------------------------------------ write --

export async function createCommunity(userId: string, input: CreateCommunityData, meta: RequestMeta): Promise<CommunityView> {
  const campus = await requireMembership(userId);
  await assertNotRestricted(userId, 'post');
  await screenCommunityText(userId, input.name, input.description);
  await assertNameFree(campus.collegeId, input.name);

  // A name in another script has no Latin slug; give it a short random one.
  const slug = communitySlug(input.name) || `community-${randomBytes(4).toString('hex')}`;
  let created: CommunityRow;
  try {
    created = await deps.prisma.$transaction(async (tx) => {
      const community = await tx.community.create({
        data: {
          collegeId: campus.collegeId,
          slug,
          name: input.name,
          description: input.description,
          category: input.category,
          createdById: userId,
          memberCount: 1,
          members: { create: { userId, role: 'OWNER' } },
        },
        select: communitySelect,
      });
      await audit(
        {
          actorType: 'USER',
          actorId: userId,
          action: 'community.create',
          entityType: 'COMMUNITY',
          entityId: community.id,
          metadata: { collegeId: campus.collegeId, slug },
          meta,
        },
        tx,
      );
      return community;
    });
  } catch (err) {
    // Two names that differ only in punctuation share a slug ("C++ Club" / "C Club").
    if (isUniqueViolation(err)) throw Errors.conflict('Your college already has a community with a very similar name.', { name: ['Choose another name.'] });
    throw err;
  }
  return toCommunityView(created, campus, 'OWNER');
}

export async function updateCommunity(userId: string, slug: string, input: UpdateCommunityData, meta: RequestMeta): Promise<CommunityView> {
  const { campus, community, role } = await load(userId, slug);
  if (!canManage(campus, role)) throw Errors.forbidden('Only the person who started this community can change it.');
  const name = input.name ?? community.name;
  const description = input.description ?? community.description;
  await screenCommunityText(userId, name, description);
  if (input.name !== undefined) await assertNameFree(campus.collegeId, input.name, community.id);

  // The slug never changes: links people have shared keep working after a rename.
  const updated = await deps.prisma.community.update({
    where: { id: community.id },
    data: { name: input.name, description: input.description, category: input.category },
    select: communitySelect,
  });
  await audit({
    actorType: 'USER',
    actorId: userId,
    action: 'community.update',
    entityType: 'COMMUNITY',
    entityId: community.id,
    metadata: { fields: Object.keys(input) },
    meta,
  });
  return toCommunityView(updated, campus, role);
}

export async function joinCommunity(userId: string, slug: string): Promise<CommunityView> {
  const { campus, community } = await load(userId, slug);
  const updated = await deps.prisma.$transaction(async (tx) => {
    const inserted = await tx.communityMember.createMany({
      data: [{ communityId: community.id, userId, collegeId: campus.collegeId }],
      skipDuplicates: true,
    });
    if (inserted.count === 0) return null;
    return tx.community.update({ where: { id: community.id }, data: { memberCount: { increment: 1 } }, select: communitySelect });
  });
  return toCommunityView(updated ?? community, campus, (await viewerRole(community.id, userId)) ?? 'MEMBER');
}

/**
 * Leave a community. When the owner leaves, ownership passes to the longest-
 * serving moderator, or else the longest-standing member, so a community is
 * never left without someone who can look after it.
 */
export async function leaveCommunity(userId: string, slug: string, meta: RequestMeta): Promise<CommunityView> {
  const { campus, community, role } = await load(userId, slug);
  if (!role) return toCommunityView(community, campus, null);

  const updated = await deps.prisma.$transaction(async (tx) => {
    const removed = await tx.communityMember.deleteMany({ where: { communityId: community.id, userId } });
    if (removed.count === 0) return community;
    if (role === 'OWNER') {
      const heir = await tx.communityMember.findFirst({
        where: { communityId: community.id },
        orderBy: [{ role: 'desc' }, { createdAt: 'asc' }, { userId: 'asc' }],
        select: { userId: true },
      });
      if (heir) {
        await tx.communityMember.update({ where: { communityId_userId: { communityId: community.id, userId: heir.userId } }, data: { role: 'OWNER' } });
        await audit(
          {
            actorType: 'USER',
            actorId: userId,
            action: 'community.owner.transfer',
            entityType: 'COMMUNITY',
            entityId: community.id,
            metadata: { to: heir.userId, reason: 'owner left' },
            meta,
          },
          tx,
        );
      }
    }
    return tx.community.update({ where: { id: community.id }, data: { memberCount: { decrement: 1 } }, select: communitySelect });
  });
  return toCommunityView(updated, campus, null);
}

/** Start a discussion, ask a question, run a poll or share a link or photo. */
export async function createCommunityPost(userId: string, slug: string, input: CreatePostData): Promise<PostView> {
  const { community, role } = await load(userId, slug);
  if (!role) throw Errors.forbidden(`Join ${community.name} to post in it.`);
  if (input.visibility !== 'PUBLIC') throw Errors.field('visibility', 'A community post is visible to the whole community.');
  if (input.asReel) throw Errors.field('asReel', 'Reels belong on Home, not in a community.');
  return createPost(userId, input, { communityId: community.id });
}

/** A post of this community, checked to be live. Anything else is a 404. */
async function requireCommunityPost(communityId: string, postId: string) {
  const post = await deps.prisma.post.findFirst({
    where: { id: postId, communityId, deletedAt: null, status: 'ACTIVE' },
    select: { id: true, authorId: true, pinnedAt: true },
  });
  if (!post) throw Errors.notFound('Post');
  return post;
}

export async function setPinned(userId: string, slug: string, postId: string, pinned: boolean, meta: RequestMeta): Promise<PostView> {
  const { campus, community, role } = await load(userId, slug);
  if (!canModerate(campus, role)) throw Errors.forbidden('Only moderators can pin posts.');
  const post = await requireCommunityPost(community.id, postId);

  if (pinned && !post.pinnedAt) {
    const count = await deps.prisma.post.count({ where: { communityId: community.id, pinnedAt: { not: null }, deletedAt: null, status: 'ACTIVE' } });
    if (count >= limits.community.maxPinned) {
      throw Errors.conflict(`A community can pin up to ${limits.community.maxPinned} posts. Unpin one first.`);
    }
  }
  if (pinned !== (post.pinnedAt !== null)) {
    await deps.prisma.post.update({ where: { id: postId }, data: { pinnedAt: pinned ? new Date() : null } });
    await audit({
      actorType: 'USER',
      actorId: userId,
      action: pinned ? 'community.post.pin' : 'community.post.unpin',
      entityType: 'POST',
      entityId: postId,
      metadata: { communityId: community.id },
      meta,
    });
  }
  const [view] = await hydrateOrdered([postId], userId);
  if (!view) throw Errors.notFound('Post');
  return view;
}

/**
 * A moderator takes a post out of the community. It is hidden everywhere (the
 * same REMOVED state platform moderation uses), the action is audited, and
 * the author is told. Platform staff can still restore it.
 */
export async function removeCommunityPost(userId: string, slug: string, postId: string, meta: RequestMeta): Promise<void> {
  const { campus, community, role } = await load(userId, slug);
  if (!canModerate(campus, role)) throw Errors.forbidden('Only moderators can remove posts.');
  const post = await requireCommunityPost(community.id, postId);

  await deps.prisma.$transaction(async (tx) => {
    await tx.post.update({ where: { id: postId }, data: { status: 'REMOVED', pinnedAt: null } });
    await audit(
      {
        actorType: 'USER',
        actorId: userId,
        action: 'community.post.remove',
        entityType: 'POST',
        entityId: postId,
        metadata: { communityId: community.id, authorId: post.authorId },
        meta,
      },
      tx,
    );
  });
  if (post.authorId !== userId) {
    await notify({
      type: 'MODERATION',
      recipientId: post.authorId,
      data: { message: `A moderator removed your post from ${community.name}.`, action: 'REMOVE_CONTENT' },
    });
  }
  enqueueSafely(deps.jobs.enqueue('search', 'index', { kind: 'post', id: postId, op: 'remove' }), 'search.index');
}

/** Appoint or stand down a moderator. The owner's own role cannot be changed here. */
export async function setMemberRole(
  userId: string,
  slug: string,
  targetUserId: string,
  newRole: 'MEMBER' | 'MODERATOR',
  meta: RequestMeta,
): Promise<CommunityMemberView> {
  const { campus, community, role } = await load(userId, slug);
  if (!canManage(campus, role)) throw Errors.forbidden('Only the person who started this community can appoint moderators.');
  const target = await deps.prisma.communityMember.findUnique({
    where: { communityId_userId: { communityId: community.id, userId: targetUserId } },
    select: { role: true },
  });
  if (!target) throw Errors.notFound('Member');
  if (target.role === 'OWNER') throw Errors.forbidden('The owner’s role cannot be changed.');

  const updated = await deps.prisma.communityMember.update({
    where: { communityId_userId: { communityId: community.id, userId: targetUserId } },
    data: { role: newRole },
    select: { role: true, createdAt: true, user: { select: userSummarySelect } },
  });
  if (target.role !== newRole) {
    await audit({
      actorType: 'USER',
      actorId: userId,
      action: newRole === 'MODERATOR' ? 'community.moderator.add' : 'community.moderator.remove',
      entityType: 'COMMUNITY',
      entityId: community.id,
      metadata: { userId: targetUserId },
      meta,
    });
  }
  return { user: toUserSummary(updated.user), role: updated.role, joinedAt: updated.createdAt.toISOString() };
}
