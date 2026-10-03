import { isBadgeActive } from '@app/verification';
import { deps } from '../../core/deps';

/**
 * Recompute the three public badge booleans on user_profiles from the
 * authoritative user_verification rows. This is the only writer of those
 * columns, and they are the only verification data any other user ever sees.
 *
 *   identity  — IDENTITY track verified and not expired.
 *   official  — BUSINESS track verified, and the account is a business / organisation.
 *   creator   — CREATOR track verified, and the account is a creator account.
 */
export async function syncBadges(userId: string): Promise<{ identity: boolean; official: boolean; creator: boolean }> {
  const user = await deps.prisma.user.findUnique({
    where: { id: userId },
    select: { accountType: true, verifications: { select: { type: true, status: true, expiresAt: true } } },
  });
  if (!user) return { identity: false, official: false, creator: false };

  const track = (type: 'IDENTITY' | 'BUSINESS' | 'CREATOR') => user.verifications.find((v) => v.type === type) ?? null;
  const badges = {
    identity: isBadgeActive(track('IDENTITY')),
    official: isBadgeActive(track('BUSINESS')) && (user.accountType === 'BUSINESS' || user.accountType === 'ORGANIZATION'),
    creator: isBadgeActive(track('CREATOR')) && user.accountType === 'CREATOR',
  };
  await deps.prisma.userProfile.updateMany({
    where: { userId },
    data: { isIdentityVerified: badges.identity, isOfficial: badges.official, isCreatorVerified: badges.creator },
  });
  return badges;
}
