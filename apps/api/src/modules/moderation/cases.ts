import type { Prisma, ReportTargetType } from '@app/database';
import {
  recomputeCase as sharedRecomputeCase,
  recordAutomatedFlags as sharedRecordAutomatedFlags,
  upsertOpenCase as sharedUpsertOpenCase,
  type CaseTarget,
  type Evaluation,
} from '@app/moderation';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';

/**
 * Moderation cases: one open case per piece of content / account. User
 * reports and automated rule hits both attach to it, so reviewers see
 * everything known about a target in one place.
 */

export type ResolvedTarget = CaseTarget;

/**
 * Look up the thing being reported and capture a snapshot of it. Throws 404
 * when it does not exist or the reporter has no way of seeing it.
 */
export async function resolveTarget(targetType: ReportTargetType, targetId: string, reporterId: string | null): Promise<ResolvedTarget> {
  const { prisma } = deps;
  switch (targetType) {
    case 'POST':
    case 'VIDEO': {
      const post = await prisma.post.findFirst({
        where: { id: targetId, deletedAt: null },
        select: { id: true, authorId: true, content: true, type: true, status: true, createdAt: true, media: { select: { mediaId: true } } },
      });
      if (!post) throw Errors.notFound('Post');
      if (targetType === 'VIDEO' && post.type !== 'VIDEO' && post.type !== 'REEL') {
        throw Errors.badRequest('That post is not a video.');
      }
      return {
        targetType,
        targetId,
        targetUserId: post.authorId,
        snapshot: {
          content: post.content,
          postType: post.type,
          mediaCount: post.media.length,
          createdAt: post.createdAt.toISOString(),
        },
      };
    }
    case 'COMMENT': {
      const comment = await prisma.comment.findFirst({
        where: { id: targetId, deletedAt: null },
        select: { authorId: true, content: true, postId: true, createdAt: true },
      });
      if (!comment) throw Errors.notFound('Comment');
      return {
        targetType,
        targetId,
        targetUserId: comment.authorId,
        snapshot: { content: comment.content, postId: comment.postId, createdAt: comment.createdAt.toISOString() },
      };
    }
    case 'MESSAGE': {
      const message = await prisma.message.findFirst({
        where: { id: targetId, deletedAt: null },
        select: { senderId: true, content: true, conversationId: true, type: true, createdAt: true },
      });
      if (!message) throw Errors.notFound('Message');
      // Only a participant can report a message: reporting is the one way its
      // content reaches moderators, and it must be the reporter's to share.
      if (reporterId) {
        const member = await prisma.conversationMember.findUnique({
          where: { conversationId_userId: { conversationId: message.conversationId, userId: reporterId } },
          select: { status: true },
        });
        if (!member || member.status === 'REMOVED' || member.status === 'LEFT') throw Errors.notFound('Message');
      }
      return {
        targetType,
        targetId,
        targetUserId: message.senderId,
        snapshot: { content: message.content, messageType: message.type, createdAt: message.createdAt.toISOString() },
      };
    }
    case 'ACCOUNT':
    case 'PROFILE': {
      const user = await prisma.user.findFirst({
        where: { id: targetId, deletedAt: null },
        select: { id: true, username: true, profile: { select: { displayName: true, bio: true, website: true } } },
      });
      if (!user) throw Errors.notFound('Account');
      return {
        targetType,
        targetId,
        targetUserId: user.id,
        snapshot: {
          username: user.username,
          displayName: user.profile?.displayName ?? '',
          bio: user.profile?.bio ?? '',
          website: user.profile?.website ?? null,
        },
      };
    }
  }
}

/** Hide or restore the content a case points at. Returns false for accounts. */
export async function setTargetContentStatus(
  targetType: ReportTargetType,
  targetId: string,
  status: 'ACTIVE' | 'HELD' | 'REMOVED',
  db: Prisma.TransactionClient | typeof deps.prisma = deps.prisma,
): Promise<boolean> {
  switch (targetType) {
    case 'POST':
    case 'VIDEO':
      await db.post.updateMany({ where: { id: targetId, deletedAt: null }, data: { status } });
      return true;
    case 'COMMENT':
      await db.comment.updateMany({ where: { id: targetId, deletedAt: null }, data: { status } });
      return true;
    case 'MESSAGE':
      // Messages have no "held" state: removal blanks the message for everyone.
      if (status === 'REMOVED') {
        await db.message.updateMany({ where: { id: targetId }, data: { deletedAt: new Date(), content: '' } });
      }
      return status === 'REMOVED';
    case 'PROFILE':
      // Removing profile content resets the free-text fields and pictures.
      if (status === 'REMOVED') {
        await db.userProfile.updateMany({
          where: { userId: targetId },
          data: { bio: '', website: null, avatarMediaId: null, coverMediaId: null },
        });
      }
      return status === 'REMOVED';
    case 'ACCOUNT':
      return false;
  }
}

/** Find the open case for a target, or create one. */
export function upsertOpenCase(target: ResolvedTarget, source: 'USER_REPORT' | 'AUTOMATED') {
  return sharedUpsertOpenCase(deps.prisma, target, source);
}

/** Recalculate priority and apply the automatic hold when thresholds are crossed. */
export function recomputeCase(caseId: string, autoVerdict: Evaluation['verdict'] = 'ALLOW') {
  return sharedRecomputeCase(deps.prisma, caseId, autoVerdict);
}

/** Attach automated rule hits to the target's case (creating it if needed). */
export function recordAutomatedFlags(target: ResolvedTarget, evaluation: Evaluation) {
  return sharedRecordAutomatedFlags(deps.prisma, target, evaluation);
}
