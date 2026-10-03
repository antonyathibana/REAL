import type { z } from 'zod';
import { limits } from '@app/config';
import { Prisma, isUniqueViolation, sqlTimestamp, type MemberStatus, type MessageType } from '@app/database';
import { toPrefixTsQuery } from '@app/search';
import { toMediaView } from '@app/storage';
import type { ConversationView, MessageView, Page, sendMessageSchema } from '@app/types';
import { enqueueSafely, track } from '../../core/audit';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';
import { decodeKeyset, encodeKeyset } from '../../core/pagination';
import { assertNotRestricted, isBlockedEitherWay, toUserSummary, userSummarySelect } from '../../core/users';
import { screenContent } from '../moderation/screening';
import { notify } from '../notifications/notify';
import { audienceAllows } from '../posts/posts.service';

/**
 * Messaging: one-to-one and group conversations with message requests,
 * replies, forwards, reactions, edits, deletes, delivery / read receipts and
 * search. Every operation first proves the caller is a member of the
 * conversation it touches; nothing is addressed by a client-supplied room.
 */

export type SendMessageData = z.output<typeof sendMessageSchema>;
type Tx = Prisma.TransactionClient;

interface PageQuery {
  cursor?: string;
  limit: number;
}

// --------------------------------------------------------------- selection --

const messageSelect = {
  id: true,
  conversationId: true,
  senderId: true,
  type: true,
  content: true,
  forwardedFromId: true,
  storyId: true,
  clientId: true,
  editedAt: true,
  createdAt: true,
  deletedAt: true,
  sender: { select: userSummarySelect },
  media: { orderBy: { position: 'asc' }, select: { media: true } },
  reactions: { select: { userId: true, emoji: true } },
  replyTo: {
    select: {
      id: true,
      content: true,
      type: true,
      deletedAt: true,
      sender: { select: { username: true, profile: { select: { displayName: true } } } },
    },
  },
} satisfies Prisma.MessageSelect;

type MessageRow = Prisma.MessageGetPayload<{ select: typeof messageSelect }>;

interface MemberState {
  userId: string;
  status: MemberStatus;
  lastReadAt: Date | null;
  lastDeliveredAt: Date | null;
  /** False when this member hides activity: their reads are never revealed. */
  sharesActivity: boolean;
}

function excerpt(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

const TYPE_LABEL: Partial<Record<MessageType, string>> = {
  IMAGE: 'Photo',
  VIDEO: 'Video',
  FILE: 'File',
  VOICE: 'Voice message',
};

/**
 * Delivery state of the viewer's own message, derived from the other
 * members' pointers. In a group it is READ only once every other active
 * member has read it.
 */
function receiptFor(row: MessageRow, viewerId: string, members: MemberState[]): MessageView['receipt'] {
  if (row.senderId !== viewerId) return undefined;
  const others = members.filter((m) => m.userId !== viewerId && (m.status === 'ACTIVE' || m.status === 'REQUEST'));
  if (others.length === 0) return 'SENT';
  const at = row.createdAt.getTime();
  if (others.every((m) => m.sharesActivity && m.lastReadAt && m.lastReadAt.getTime() >= at)) return 'READ';
  const reached = (m: MemberState) =>
    (m.lastDeliveredAt && m.lastDeliveredAt.getTime() >= at) || (m.lastReadAt && m.lastReadAt.getTime() >= at);
  return others.every(reached) ? 'DELIVERED' : 'SENT';
}

async function toMessageView(row: MessageRow, viewerId: string | null, members: MemberState[] = []): Promise<MessageView> {
  const deleted = row.deletedAt !== null;
  const reactionCounts = new Map<string, { count: number; mine: boolean }>();
  if (!deleted) {
    for (const r of row.reactions) {
      const entry = reactionCounts.get(r.emoji) ?? { count: 0, mine: false };
      entry.count += 1;
      if (r.userId === viewerId) entry.mine = true;
      reactionCounts.set(r.emoji, entry);
    }
  }
  return {
    id: row.id,
    conversationId: row.conversationId,
    sender: row.sender ? toUserSummary(row.sender) : null,
    type: row.type,
    content: deleted ? '' : row.content,
    media: deleted ? [] : await Promise.all(row.media.map((m) => toMediaView(deps.storage, m.media))),
    replyTo:
      row.replyTo && !deleted
        ? {
            id: row.replyTo.id,
            senderName: row.replyTo.sender?.profile?.displayName ?? row.replyTo.sender?.username ?? 'Deleted account',
            excerpt: row.replyTo.deletedAt ? 'Message deleted' : excerpt(row.replyTo.content) || (TYPE_LABEL[row.replyTo.type] ?? 'Message'),
          }
        : null,
    forwarded: row.forwardedFromId !== null,
    storyId: row.storyId,
    reactions: [...reactionCounts.entries()].map(([emoji, v]) => ({ emoji, count: v.count, mine: v.mine })),
    clientId: row.senderId === viewerId ? row.clientId : null,
    createdAt: row.createdAt.toISOString(),
    editedAt: row.editedAt?.toISOString() ?? null,
    deleted,
    receipt: viewerId ? receiptFor(row, viewerId, members) : undefined,
  };
}

// --------------------------------------------------------------- membership --

async function loadMemberStates(conversationId: string): Promise<MemberState[]> {
  const rows = await deps.prisma.conversationMember.findMany({
    where: { conversationId },
    select: {
      userId: true,
      status: true,
      lastReadAt: true,
      lastDeliveredAt: true,
      user: { select: { privacy: { select: { activityVisible: true } } } },
    },
  });
  return rows.map((m) => ({
    userId: m.userId,
    status: m.status,
    lastReadAt: m.lastReadAt,
    lastDeliveredAt: m.lastDeliveredAt,
    sharesActivity: m.user.privacy?.activityVisible ?? true,
  }));
}

/**
 * The caller's membership of a conversation, or 404. Being unable to tell
 * "does not exist" from "you are not in it" is deliberate.
 */
async function requireMember(conversationId: string, userId: string, allowed: MemberStatus[] = ['ACTIVE', 'REQUEST']) {
  const member = await deps.prisma.conversationMember.findUnique({
    where: { conversationId_userId: { conversationId, userId } },
    select: {
      id: true,
      role: true,
      status: true,
      joinedAt: true,
      conversation: { select: { id: true, type: true, deletedAt: true } },
    },
  });
  if (!member || member.conversation.deletedAt || !allowed.includes(member.status)) throw Errors.notFound('Conversation');
  return member;
}

/** User ids that should receive realtime events for a conversation. */
async function audience(conversationId: string): Promise<string[]> {
  const rows = await deps.prisma.conversationMember.findMany({
    where: { conversationId, status: { in: ['ACTIVE', 'REQUEST'] } },
    select: { userId: true },
  });
  return rows.map((r) => r.userId);
}

/** Push a message to every member, each with their own "mine" flags and receipt. */
async function broadcastMessage(event: 'message:new' | 'message:updated', messageId: string): Promise<void> {
  const row = await deps.prisma.message.findUnique({ where: { id: messageId }, select: messageSelect });
  if (!row) return;
  const members = await loadMemberStates(row.conversationId);
  await Promise.all(
    members
      .filter((m) => m.status === 'ACTIVE' || m.status === 'REQUEST')
      .map(async (m) => {
        const message = await toMessageView(row, m.userId, members);
        deps.realtime.toUser(m.userId, event, { message, conversationId: row.conversationId });
      }),
  );
}

// ------------------------------------------------------------ conversations --

const conversationSelect = {
  id: true,
  type: true,
  title: true,
  lastMessageAt: true,
  createdAt: true,
  members: {
    where: { status: { in: ['ACTIVE', 'REQUEST'] } },
    orderBy: { joinedAt: 'asc' },
    take: 12,
    select: {
      userId: true,
      role: true,
      status: true,
      lastReadAt: true,
      lastDeliveredAt: true,
      user: { select: { ...userSummarySelect, privacy: { select: { activityVisible: true } } } },
    },
  },
  messages: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1, select: messageSelect },
} satisfies Prisma.ConversationSelect;

type ConversationRow = Prisma.ConversationGetPayload<{ select: typeof conversationSelect }>;

async function toConversationViews(
  rows: ConversationRow[],
  viewerId: string,
  mine: Map<string, { status: MemberStatus; role: ConversationView['myRole']; unreadCount: number; mutedUntil: Date | null; joinedAt: Date }>,
): Promise<ConversationView[]> {
  const memberIds = [...new Set(rows.flatMap((r) => r.members.map((m) => m.userId)))];
  const online = await deps.realtime.onlineAmong(memberIds);

  return Promise.all(
    rows.map(async (row) => {
      const me = mine.get(row.id)!;
      const states: MemberState[] = row.members.map((m) => ({
        userId: m.userId,
        status: m.status,
        lastReadAt: m.lastReadAt,
        lastDeliveredAt: m.lastDeliveredAt,
        sharesActivity: m.user.privacy?.activityVisible ?? true,
      }));
      const others = row.members.filter((m) => m.userId !== viewerId);
      const counterpart = row.type === 'DIRECT' ? others[0] : undefined;
      const counterpartSummary = counterpart ? toUserSummary(counterpart.user) : null;
      const last = row.messages[0];
      // A member who joined a group later must not be shown an earlier message.
      const lastVisible = last && last.createdAt >= me.joinedAt ? last : undefined;

      return {
        id: row.id,
        type: row.type,
        title: row.type === 'GROUP' ? (row.title ?? 'Group') : (counterpartSummary?.displayName ?? 'Deleted account'),
        avatarUrl: counterpartSummary?.avatarUrl ?? null,
        members: row.members.map((m) => ({
          user: toUserSummary(m.user),
          role: m.role,
          status: m.status,
          // Presence and read state are shared only if that member allows it.
          online: m.user.privacy?.activityVisible === false ? null : online.has(m.userId),
          lastReadAt: m.user.privacy?.activityVisible === false ? null : (m.lastReadAt?.toISOString() ?? null),
        })),
        lastMessage: lastVisible ? await toMessageView(lastVisible, viewerId, states) : null,
        lastMessageAt: row.lastMessageAt?.toISOString() ?? null,
        unreadCount: me.unreadCount,
        myStatus: me.status,
        myRole: me.role,
        muted: Boolean(me.mutedUntil && me.mutedUntil > new Date()),
        createdAt: row.createdAt.toISOString(),
      };
    }),
  );
}

export async function getConversation(userId: string, conversationId: string): Promise<ConversationView> {
  const member = await deps.prisma.conversationMember.findUnique({
    where: { conversationId_userId: { conversationId, userId } },
    select: { status: true, role: true, unreadCount: true, mutedUntil: true, joinedAt: true },
  });
  if (!member || (member.status !== 'ACTIVE' && member.status !== 'REQUEST')) throw Errors.notFound('Conversation');
  const row = await deps.prisma.conversation.findFirst({ where: { id: conversationId, deletedAt: null }, select: conversationSelect });
  if (!row) throw Errors.notFound('Conversation');
  return (await toConversationViews([row], userId, new Map([[conversationId, member]])))[0]!;
}

export async function listConversations(
  userId: string,
  query: PageQuery & { filter: 'inbox' | 'requests' },
): Promise<Page<ConversationView>> {
  const cursor = decodeKeyset(query.cursor);
  const status: MemberStatus = query.filter === 'requests' ? 'REQUEST' : 'ACTIVE';
  // Keyset over (last_message_at, id) so new messages never shift the pages.
  const rows = await deps.prisma.$queryRaw<{ id: string; last_message_at: Date }[]>(Prisma.sql`
    SELECT c.id, c.last_message_at
    FROM conversation_members cm
    JOIN conversations c ON c.id = cm.conversation_id
    WHERE cm.user_id = ${userId}::uuid
      AND cm.status = ${status}::"MemberStatus"
      AND c.deleted_at IS NULL
      AND c.last_message_at IS NOT NULL
      ${cursor ? Prisma.sql`AND (c.last_message_at, c.id) < (${sqlTimestamp(cursor.createdAt)}, ${cursor.id}::uuid)` : Prisma.empty}
    ORDER BY c.last_message_at DESC, c.id DESC
    LIMIT ${query.limit + 1}
  `);
  const pageRows = rows.slice(0, query.limit);
  const ids = pageRows.map((r) => r.id);
  if (ids.length === 0) return { items: [], nextCursor: null };

  const [conversations, memberships] = await Promise.all([
    deps.prisma.conversation.findMany({ where: { id: { in: ids } }, select: conversationSelect }),
    deps.prisma.conversationMember.findMany({
      where: { userId, conversationId: { in: ids } },
      select: { conversationId: true, status: true, role: true, unreadCount: true, mutedUntil: true, joinedAt: true },
    }),
  ]);
  const byId = new Map(conversations.map((c) => [c.id, c]));
  const mine = new Map(memberships.map((m) => [m.conversationId, m]));
  const ordered = ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  const last = pageRows[pageRows.length - 1]!;
  return {
    items: await toConversationViews(ordered, userId, mine),
    nextCursor: rows.length > query.limit ? encodeKeyset({ createdAt: last.last_message_at, id: last.id }) : null,
  };
}

const directKeyOf = (a: string, b: string) => (a < b ? `${a}:${b}` : `${b}:${a}`);

/**
 * May `senderId` open a conversation with `recipientId`, and does it land in
 * the inbox or in message requests?
 *
 *   blocked either way                 -> not allowed
 *   recipient's message permission     -> EVERYONE / FOLLOWERS / NOBODY
 *   recipient follows the sender       -> inbox
 *   otherwise (or sender is restricted)-> message request
 */
async function initialRecipientStatus(senderId: string, recipientId: string): Promise<MemberStatus> {
  const recipient = await deps.prisma.user.findFirst({
    where: { id: recipientId, status: 'ACTIVE', deletedAt: null },
    select: { privacy: { select: { messagePermission: true } } },
  });
  if (!recipient || (await isBlockedEitherWay(senderId, recipientId))) throw Errors.notFound('Account');
  if (!(await audienceAllows(recipient.privacy?.messagePermission ?? 'EVERYONE', senderId, recipientId))) {
    throw Errors.forbidden('This account does not accept messages from you.');
  }
  const [followsBack, restricted] = await Promise.all([
    deps.prisma.follow.findUnique({
      where: { followerId_followingId: { followerId: recipientId, followingId: senderId } },
      select: { followerId: true },
    }),
    deps.prisma.restrict.findUnique({
      where: { restricterId_restrictedId: { restricterId: recipientId, restrictedId: senderId } },
      select: { restricterId: true },
    }),
  ]);
  return followsBack && !restricted ? 'ACTIVE' : 'REQUEST';
}

export async function openDirectConversation(userId: string, otherId: string): Promise<ConversationView> {
  if (userId === otherId) throw Errors.badRequest('You cannot message yourself.');
  const directKey = directKeyOf(userId, otherId);
  const existing = await deps.prisma.conversation.findUnique({ where: { directKey }, select: { id: true } });
  if (existing) {
    // Re-opening a chat you left or declined puts you back in it.
    await deps.prisma.conversationMember.updateMany({
      where: { conversationId: existing.id, userId, status: { in: ['LEFT', 'DECLINED'] } },
      data: { status: 'ACTIVE' },
    });
    return getConversation(userId, existing.id);
  }

  const recipientStatus = await initialRecipientStatus(userId, otherId);
  try {
    const created = await deps.prisma.conversation.create({
      data: {
        type: 'DIRECT',
        directKey,
        createdById: userId,
        members: { create: [{ userId, role: 'MEMBER', status: 'ACTIVE' }, { userId: otherId, role: 'MEMBER', status: recipientStatus }] },
      },
      select: { id: true },
    });
    return getConversation(userId, created.id);
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const raced = await deps.prisma.conversation.findUniqueOrThrow({ where: { directKey }, select: { id: true } });
    return getConversation(userId, raced.id);
  }
}

async function systemMessage(tx: Tx, conversationId: string, actorId: string, content: string): Promise<string> {
  const message = await tx.message.create({
    data: { conversationId, senderId: actorId, type: 'SYSTEM', content },
    select: { id: true, createdAt: true },
  });
  await tx.conversation.update({ where: { id: conversationId }, data: { lastMessageAt: message.createdAt } });
  return message.id;
}

/** Everyone invited to a group must be reachable by the inviter. */
async function assertCanAdd(actorId: string, userIds: string[]): Promise<void> {
  const users = await deps.prisma.user.findMany({
    where: { id: { in: userIds }, status: 'ACTIVE', deletedAt: null },
    select: { id: true, privacy: { select: { messagePermission: true } } },
  });
  if (users.length !== userIds.length) throw Errors.field('userIds', 'One or more accounts could not be found.');
  for (const user of users) {
    if (await isBlockedEitherWay(actorId, user.id)) throw Errors.field('userIds', 'One or more accounts cannot be added.');
    if (!(await audienceAllows(user.privacy?.messagePermission ?? 'EVERYONE', actorId, user.id))) {
      throw Errors.field('userIds', 'One or more accounts do not accept messages from you.');
    }
  }
}

export async function createGroupConversation(userId: string, title: string, userIds: string[]): Promise<ConversationView> {
  await assertNotRestricted(userId, 'message');
  const others = [...new Set(userIds)].filter((id) => id !== userId);
  if (others.length < 1) throw Errors.field('userIds', 'Add at least one other person.');
  if (others.length + 1 > limits.group.maxMembers) throw Errors.field('userIds', `A group can have at most ${limits.group.maxMembers} members.`);
  await assertCanAdd(userId, others);

  const { id, messageId } = await deps.prisma.$transaction(async (tx) => {
    const created = await tx.conversation.create({
      data: {
        type: 'GROUP',
        title,
        createdById: userId,
        members: {
          create: [{ userId, role: 'OWNER', status: 'ACTIVE' }, ...others.map((otherId) => ({ userId: otherId, role: 'MEMBER' as const, status: 'ACTIVE' as const }))],
        },
      },
      select: { id: true },
    });
    return { id: created.id, messageId: await systemMessage(tx, created.id, userId, `created the group "${title}"`) };
  });
  await broadcastMessage('message:new', messageId);
  return getConversation(userId, id);
}

export async function respondToRequest(userId: string, conversationId: string, accept: boolean): Promise<void> {
  await requireMember(conversationId, userId, ['REQUEST']);
  await deps.prisma.conversationMember.update({
    where: { conversationId_userId: { conversationId, userId } },
    data: accept ? { status: 'ACTIVE' } : { status: 'DECLINED', unreadCount: 0 },
  });
  deps.realtime.toUsers(await audience(conversationId), 'conversation:updated', { conversationId });
}

export async function updateConversation(
  userId: string,
  conversationId: string,
  input: { title?: string; muted?: boolean },
): Promise<ConversationView> {
  const member = await requireMember(conversationId, userId, ['ACTIVE']);
  if (input.muted !== undefined) {
    await deps.prisma.conversationMember.update({
      where: { conversationId_userId: { conversationId, userId } },
      data: { mutedUntil: input.muted ? new Date('2999-01-01T00:00:00Z') : null },
    });
  }
  if (input.title !== undefined) {
    if (member.conversation.type !== 'GROUP') throw Errors.badRequest('Only groups have a name.');
    if (member.role === 'MEMBER') throw Errors.forbidden('Only group admins can rename the group.');
    const messageId = await deps.prisma.$transaction(async (tx) => {
      await tx.conversation.update({ where: { id: conversationId }, data: { title: input.title } });
      return systemMessage(tx, conversationId, userId, `renamed the group to "${input.title}"`);
    });
    await broadcastMessage('message:new', messageId);
  }
  return getConversation(userId, conversationId);
}

export async function addMembers(userId: string, conversationId: string, userIds: string[]): Promise<ConversationView> {
  const member = await requireMember(conversationId, userId, ['ACTIVE']);
  if (member.conversation.type !== 'GROUP') throw Errors.badRequest('People can only be added to groups.');
  if (member.role === 'MEMBER') throw Errors.forbidden('Only group admins can add people.');
  const candidates = [...new Set(userIds)].filter((id) => id !== userId);
  await assertCanAdd(userId, candidates);

  const current = await deps.prisma.conversationMember.count({ where: { conversationId, status: 'ACTIVE' } });
  if (current + candidates.length > limits.group.maxMembers) {
    throw Errors.field('userIds', `A group can have at most ${limits.group.maxMembers} members.`);
  }
  const messageId = await deps.prisma.$transaction(async (tx) => {
    for (const id of candidates) {
      await tx.conversationMember.upsert({
        where: { conversationId_userId: { conversationId, userId: id } },
        create: { conversationId, userId: id, role: 'MEMBER', status: 'ACTIVE' },
        // Rejoining starts a fresh window: earlier messages stay hidden.
        update: { status: 'ACTIVE', joinedAt: new Date(), unreadCount: 0 },
      });
    }
    return systemMessage(tx, conversationId, userId, `added ${candidates.length} ${candidates.length === 1 ? 'person' : 'people'}`);
  });
  await broadcastMessage('message:new', messageId);
  return getConversation(userId, conversationId);
}

export async function removeMember(userId: string, conversationId: string, targetId: string): Promise<void> {
  const member = await requireMember(conversationId, userId, ['ACTIVE']);
  if (member.conversation.type !== 'GROUP') throw Errors.badRequest('People can only be removed from groups.');
  if (targetId === userId) return leaveConversation(userId, conversationId);
  if (member.role === 'MEMBER') throw Errors.forbidden('Only group admins can remove people.');
  const target = await deps.prisma.conversationMember.findUnique({
    where: { conversationId_userId: { conversationId, userId: targetId } },
    select: { role: true, status: true },
  });
  if (!target || target.status !== 'ACTIVE') throw Errors.notFound('Member');
  if (target.role === 'OWNER') throw Errors.forbidden('The group owner cannot be removed.');
  const messageId = await deps.prisma.$transaction(async (tx) => {
    await tx.conversationMember.update({
      where: { conversationId_userId: { conversationId, userId: targetId } },
      data: { status: 'REMOVED', unreadCount: 0 },
    });
    return systemMessage(tx, conversationId, userId, 'removed a member');
  });
  deps.realtime.toUser(targetId, 'conversation:updated', { conversationId });
  await broadcastMessage('message:new', messageId);
}

export async function leaveConversation(userId: string, conversationId: string): Promise<void> {
  const member = await requireMember(conversationId, userId, ['ACTIVE', 'REQUEST']);
  const messageId = await deps.prisma.$transaction(async (tx) => {
    await tx.conversationMember.update({
      where: { conversationId_userId: { conversationId, userId } },
      data: { status: 'LEFT', unreadCount: 0 },
    });
    if (member.conversation.type !== 'GROUP') return null;
    if (member.role === 'OWNER') {
      // Ownership passes to the longest-standing remaining member.
      const heir = await tx.conversationMember.findFirst({
        where: { conversationId, status: 'ACTIVE', userId: { not: userId } },
        orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }],
        select: { id: true },
      });
      if (heir) await tx.conversationMember.update({ where: { id: heir.id }, data: { role: 'OWNER' } });
    }
    return systemMessage(tx, conversationId, userId, 'left the group');
  });
  if (messageId) await broadcastMessage('message:new', messageId);
}

// ---------------------------------------------------------------- messages --

export async function listMessages(userId: string, conversationId: string, query: PageQuery): Promise<Page<MessageView>> {
  const member = await requireMember(conversationId, userId);
  const cursor = decodeKeyset(query.cursor);
  const rows = await deps.prisma.message.findMany({
    where: {
      conversationId,
      // History starts when you joined.
      createdAt: { gte: member.joinedAt },
      ...(cursor ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    select: messageSelect,
  });
  const hasMore = rows.length > query.limit;
  const slice = hasMore ? rows.slice(0, query.limit) : rows;
  const members = await loadMemberStates(conversationId);
  const last = slice[slice.length - 1];
  // Fetching the messages means they reached this device.
  if (!cursor) await markDelivered(userId, conversationId);
  return {
    items: await Promise.all(slice.map((r) => toMessageView(r, userId, members))),
    nextCursor: hasMore && last ? encodeKeyset({ createdAt: last.createdAt, id: last.id }) : null,
  };
}

function typeForMedia(kinds: string[]): MessageType {
  if (kinds.length === 0) return 'TEXT';
  if (kinds.includes('VIDEO')) return 'VIDEO';
  if (kinds.includes('AUDIO')) return 'VOICE';
  if (kinds.includes('FILE')) return 'FILE';
  return 'IMAGE';
}

interface SendOptions {
  forwardedFromId?: string;
  storyId?: string;
  type?: MessageType;
  /** Media already attached to another message (forwarding re-links it). */
  reuseMediaIds?: string[];
}

export async function sendMessage(
  userId: string,
  conversationId: string,
  input: SendMessageData,
  options: SendOptions = {},
): Promise<MessageView> {
  const { prisma } = deps;
  await assertNotRestricted(userId, 'message');
  const member = await requireMember(conversationId, userId, ['ACTIVE']);

  if (input.clientId) {
    // Idempotent retry: the same client id returns the message already stored.
    const duplicate = await prisma.message.findUnique({
      where: { senderId_clientId: { senderId: userId, clientId: input.clientId } },
      select: messageSelect,
    });
    if (duplicate) return toMessageView(duplicate, userId, await loadMemberStates(conversationId));
  }

  const members = await prisma.conversationMember.findMany({
    where: { conversationId },
    select: { userId: true, status: true, mutedUntil: true },
  });
  const others = members.filter((m) => m.userId !== userId);

  if (member.conversation.type === 'DIRECT') {
    const other = others[0];
    if (!other) throw Errors.notFound('Conversation');
    if (await isBlockedEitherWay(userId, other.userId)) throw Errors.forbidden('You cannot message this account.');
    if (other.status === 'DECLINED') throw Errors.forbidden('This account is not accepting your messages.');
    if (other.status === 'LEFT' || other.status === 'REMOVED') {
      // They left the chat; a new message becomes a fresh request.
      const status = await initialRecipientStatus(userId, other.userId);
      await prisma.conversationMember.update({
        where: { conversationId_userId: { conversationId, userId: other.userId } },
        data: { status, joinedAt: new Date() },
      });
    }
  }

  // Messages have no "held" state, so anything the rules would hold is refused.
  const screening = await screenContent({ kind: 'MESSAGE', text: input.content, authorId: userId });
  if (screening.verdict === 'HOLD') throw Errors.contentRejected('This message breaks our community rules and was not sent.');

  const media = input.mediaIds.length
    ? await prisma.mediaAsset.findMany({
        where: { id: { in: input.mediaIds }, ownerId: userId, purpose: 'MESSAGE', deletedAt: null },
        select: { id: true, kind: true, status: true, messageMedia: { select: { id: true }, take: 1 } },
      })
    : [];
  if (media.length !== new Set(input.mediaIds).size) throw Errors.field('mediaIds', 'One or more attachments could not be found.');
  for (const m of media) {
    if (m.messageMedia.length > 0) throw Errors.field('mediaIds', 'An attachment was already sent in another message.');
    if (m.status === 'PENDING_UPLOAD' || m.status === 'FAILED' || m.status === 'REJECTED') {
      throw Errors.field('mediaIds', 'An attachment is not ready. Remove it and try again.');
    }
  }
  const mediaIds = [...input.mediaIds, ...(options.reuseMediaIds ?? [])];

  let replyToId: string | null = null;
  if (input.replyToId) {
    const target = await prisma.message.findFirst({
      where: { id: input.replyToId, conversationId, createdAt: { gte: member.joinedAt } },
      select: { id: true },
    });
    if (!target) throw Errors.field('replyToId', 'The message you are replying to is not in this conversation.');
    replyToId = target.id;
  }

  const type = options.type ?? typeForMedia(media.map((m) => m.kind));
  let messageId: string;
  try {
    messageId = await prisma.$transaction(async (tx) => {
      const created = await tx.message.create({
        data: {
          conversationId,
          senderId: userId,
          type,
          content: input.content,
          replyToId,
          forwardedFromId: options.forwardedFromId ?? null,
          storyId: options.storyId ?? null,
          clientId: input.clientId ?? null,
          media: mediaIds.length ? { create: mediaIds.map((mediaId, position) => ({ mediaId, position })) } : undefined,
        },
        select: { id: true, createdAt: true },
      });
      await tx.conversation.update({ where: { id: conversationId }, data: { lastMessageAt: created.createdAt } });
      await tx.conversationMember.updateMany({
        where: { conversationId, userId: { not: userId }, status: { in: ['ACTIVE', 'REQUEST'] } },
        data: { unreadCount: { increment: 1 } },
      });
      // Sending implies you have read everything up to now.
      await tx.conversationMember.update({
        where: { conversationId_userId: { conversationId, userId } },
        data: { lastReadAt: created.createdAt, lastReadMessageId: created.id, lastDeliveredAt: created.createdAt, unreadCount: 0 },
      });
      return created.id;
    });
  } catch (err) {
    if (input.clientId && isUniqueViolation(err)) {
      const raced = await prisma.message.findUniqueOrThrow({
        where: { senderId_clientId: { senderId: userId, clientId: input.clientId } },
        select: messageSelect,
      });
      return toMessageView(raced, userId, await loadMemberStates(conversationId));
    }
    throw err;
  }

  await broadcastMessage('message:new', messageId);

  const now = new Date();
  const preview = excerpt(input.content) || TYPE_LABEL[type] || 'Sent a message';
  for (const other of others) {
    // Requests and muted chats stay quiet; they are still counted as unread.
    if (other.status !== 'ACTIVE' || (other.mutedUntil && other.mutedUntil > now)) continue;
    await notify({
      type: 'MESSAGE',
      recipientId: other.userId,
      actorId: userId,
      entityType: 'CONVERSATION',
      entityId: conversationId,
      data: { excerpt: preview },
      dedupeKey: `msg:${conversationId}:${other.userId}`,
    });
  }
  if (others.length === 1) {
    enqueueSafely(deps.jobs.enqueue('feed', 'affinity', { viewerId: userId, authorId: others[0]!.userId, weight: 1 }), 'feed.affinity');
  }
  track('message_sent', userId);

  const row = await prisma.message.findUniqueOrThrow({ where: { id: messageId }, select: messageSelect });
  return toMessageView(row, userId, await loadMemberStates(conversationId));
}

/** The caller's own message that is still theirs to change, or 404. */
async function requireOwnMessage(userId: string, messageId: string) {
  const message = await deps.prisma.message.findFirst({
    where: { id: messageId, senderId: userId, deletedAt: null },
    select: { id: true, conversationId: true, type: true, createdAt: true },
  });
  if (!message) throw Errors.notFound('Message');
  await requireMember(message.conversationId, userId, ['ACTIVE']);
  return message;
}

export async function editMessage(userId: string, messageId: string, content: string): Promise<MessageView> {
  const message = await requireOwnMessage(userId, messageId);
  if (message.type === 'SYSTEM') throw Errors.notFound('Message');
  const ageMinutes = (Date.now() - message.createdAt.getTime()) / 60_000;
  if (ageMinutes > limits.message.editWindowMinutes) {
    throw Errors.forbidden(`Messages can only be edited within ${limits.message.editWindowMinutes} minutes.`);
  }
  const screening = await screenContent({ kind: 'MESSAGE', text: content, authorId: userId });
  if (screening.verdict === 'HOLD') throw Errors.contentRejected('This message breaks our community rules.');
  await deps.prisma.message.update({ where: { id: messageId }, data: { content, editedAt: new Date() } });
  await broadcastMessage('message:updated', messageId);
  const row = await deps.prisma.message.findUniqueOrThrow({ where: { id: messageId }, select: messageSelect });
  return toMessageView(row, userId, await loadMemberStates(message.conversationId));
}

/** Delete for everyone: the content is blanked, the placeholder remains. */
export async function deleteMessage(userId: string, messageId: string): Promise<void> {
  const message = await requireOwnMessage(userId, messageId);
  await deps.prisma.$transaction([
    deps.prisma.message.update({ where: { id: messageId }, data: { deletedAt: new Date(), content: '' } }),
    deps.prisma.messageReaction.deleteMany({ where: { messageId } }),
    deps.prisma.messageMedia.deleteMany({ where: { messageId } }),
  ]);
  deps.realtime.toUsers(await audience(message.conversationId), 'message:deleted', { messageId, conversationId: message.conversationId });
}

/** A message in a conversation the caller belongs to (and joined before it). */
async function requireReadableMessage(userId: string, messageId: string) {
  const message = await deps.prisma.message.findFirst({
    where: { id: messageId, deletedAt: null },
    select: { id: true, conversationId: true, createdAt: true, content: true, type: true, media: { select: { mediaId: true } } },
  });
  if (!message) throw Errors.notFound('Message');
  const member = await requireMember(message.conversationId, userId, ['ACTIVE']);
  if (message.createdAt < member.joinedAt) throw Errors.notFound('Message');
  return message;
}

export async function reactToMessage(userId: string, messageId: string, emoji: string | null): Promise<void> {
  const message = await requireReadableMessage(userId, messageId);
  if (emoji === null) {
    await deps.prisma.messageReaction.deleteMany({ where: { messageId, userId } });
  } else {
    await deps.prisma.messageReaction.upsert({
      where: { messageId_userId: { messageId, userId } },
      create: { messageId, userId, emoji },
      update: { emoji },
    });
  }
  await broadcastMessage('message:updated', message.id);
}

export async function forwardMessage(userId: string, messageId: string, conversationIds: string[]): Promise<{ forwarded: number }> {
  const source = await requireReadableMessage(userId, messageId);
  if (source.type === 'SYSTEM') throw Errors.badRequest('This message cannot be forwarded.');
  let forwarded = 0;
  for (const conversationId of [...new Set(conversationIds)]) {
    await sendMessage(
      userId,
      conversationId,
      { content: source.content, mediaIds: [] },
      { forwardedFromId: source.id, reuseMediaIds: source.media.map((m) => m.mediaId), type: source.type === 'STORY_REPLY' ? 'TEXT' : source.type },
    );
    forwarded += 1;
  }
  return { forwarded };
}

// ---------------------------------------------------------------- receipts --

export async function markDelivered(userId: string, conversationId: string): Promise<void> {
  const now = new Date();
  const updated = await deps.prisma.conversationMember.updateMany({
    where: { conversationId, userId, status: { in: ['ACTIVE', 'REQUEST'] } },
    data: { lastDeliveredAt: now },
  });
  if (updated.count !== 1) return;
  const others = (await audience(conversationId)).filter((id) => id !== userId);
  deps.realtime.toUsers(others, 'conversation:delivered', { conversationId, userId, deliveredAt: now.toISOString() });
}

export async function markRead(userId: string, conversationId: string): Promise<{ unreadCount: number }> {
  const member = await requireMember(conversationId, userId);
  const previous = await deps.prisma.conversationMember.findUniqueOrThrow({
    where: { id: member.id },
    select: { lastReadAt: true, user: { select: { privacy: { select: { activityVisible: true } } } } },
  });
  const latest = await deps.prisma.message.findFirst({
    where: { conversationId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true },
  });
  const now = new Date();
  const sharesActivity = previous.user.privacy?.activityVisible ?? true;

  await deps.prisma.$transaction(async (tx) => {
    await tx.conversationMember.update({
      where: { id: member.id },
      data: { lastReadAt: now, lastDeliveredAt: now, lastReadMessageId: latest?.id ?? null, unreadCount: 0 },
    });
    if (sharesActivity) {
      // Per-message receipts for the messages newly read (bounded).
      const unread = await tx.message.findMany({
        where: {
          conversationId,
          senderId: { not: userId },
          deletedAt: null,
          createdAt: { gt: previous.lastReadAt ?? member.joinedAt },
        },
        orderBy: { createdAt: 'desc' },
        take: 200,
        select: { id: true },
      });
      if (unread.length) {
        await tx.messageRead.createMany({ data: unread.map((m) => ({ messageId: m.id, userId })), skipDuplicates: true });
      }
    }
  });

  // People who hide their activity do not send read receipts.
  if (sharesActivity && member.status === 'ACTIVE') {
    const others = (await audience(conversationId)).filter((id) => id !== userId);
    deps.realtime.toUsers(others, 'conversation:read', { conversationId, userId, readAt: now.toISOString() });
  }
  return { unreadCount: await totalUnread(userId) };
}

/** Unread messages across the inbox (requests and muted chats excluded). */
export async function totalUnread(userId: string): Promise<number> {
  const result = await deps.prisma.conversationMember.aggregate({
    where: { userId, status: 'ACTIVE', OR: [{ mutedUntil: null }, { mutedUntil: { lt: new Date() } }] },
    _sum: { unreadCount: true },
  });
  return result._sum.unreadCount ?? 0;
}

export async function requestCount(userId: string): Promise<number> {
  return deps.prisma.conversationMember.count({
    where: { userId, status: 'REQUEST', conversation: { lastMessageAt: { not: null }, deletedAt: null } },
  });
}

// ------------------------------------------------------------------ search --

export async function searchMessages(
  userId: string,
  query: PageQuery & { q: string; conversationId?: string },
): Promise<Page<MessageView>> {
  const tsq = toPrefixTsQuery(query.q);
  if (!tsq) return { items: [], nextCursor: null };
  if (query.conversationId) await requireMember(query.conversationId, userId);
  const cursor = decodeKeyset(query.cursor);

  // Scoped by a join on the caller's own memberships: there is no way to
  // search a conversation you are not in.
  const rows = await deps.prisma.$queryRaw<{ id: string; created_at: Date }[]>(Prisma.sql`
    SELECT m.id, m.created_at
    FROM messages m
    JOIN conversation_members cm
      ON cm.conversation_id = m.conversation_id AND cm.user_id = ${userId}::uuid AND cm.status IN ('ACTIVE', 'REQUEST')
    WHERE m.search_vector @@ to_tsquery('simple', ${tsq})
      AND m.deleted_at IS NULL
      AND m.type <> 'SYSTEM'
      AND m.created_at >= cm.joined_at
      ${query.conversationId ? Prisma.sql`AND m.conversation_id = ${query.conversationId}::uuid` : Prisma.empty}
      ${cursor ? Prisma.sql`AND (m.created_at, m.id) < (${sqlTimestamp(cursor.createdAt)}, ${cursor.id}::uuid)` : Prisma.empty}
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT ${query.limit + 1}
  `);
  const slice = rows.slice(0, query.limit);
  const found = slice.length
    ? await deps.prisma.message.findMany({ where: { id: { in: slice.map((r) => r.id) } }, select: messageSelect })
    : [];
  const byId = new Map(found.map((m) => [m.id, m]));
  const items: MessageView[] = [];
  for (const r of slice) {
    const row = byId.get(r.id);
    if (row) items.push(await toMessageView(row, userId));
  }
  const last = slice[slice.length - 1];
  return { items, nextCursor: rows.length > query.limit && last ? encodeKeyset({ createdAt: last.created_at, id: last.id }) : null };
}
