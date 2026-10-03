/**
 * Grant (or change) a staff role for an existing account.
 *
 *   npm run admin:grant -- <username> [ROLE]
 *
 * ROLE is one of SUPER_ADMIN, ADMIN, MODERATOR, SUPPORT, ANALYST and defaults
 * to SUPER_ADMIN. This is how the FIRST administrator of a deployment is
 * created: there is deliberately no API or web page that can promote an
 * account without an existing administrator. After that, staff are managed
 * from Admin → Staff.
 *
 * The change is written to the audit log with actor SYSTEM.
 */
import { getPrisma, disconnectPrisma } from '@app/database';
import { ADMIN_ROLES, type AdminRole } from '@app/types';

async function main(): Promise<void> {
  const [rawUsername, rawRole = 'SUPER_ADMIN'] = process.argv.slice(2);
  const username = rawUsername?.trim().toLowerCase().replace(/^@/, '');
  const role = rawRole.trim().toUpperCase() as AdminRole;
  if (!username || !(ADMIN_ROLES as readonly string[]).includes(role)) {
    console.error(`usage: npm run admin:grant -- <username> [${ADMIN_ROLES.join(' | ')}]`);
    process.exit(2);
  }

  const prisma = getPrisma();
  const user = await prisma.user.findUnique({ where: { username }, select: { id: true, status: true, emailVerifiedAt: true, phoneVerifiedAt: true } });
  if (!user) throw new Error(`No account with the username "${username}". Register it in the app first.`);
  if (user.status !== 'ACTIVE') throw new Error(`@${username} is ${user.status}; only an active account can hold a staff role.`);
  if (!user.emailVerifiedAt && !user.phoneVerifiedAt) {
    throw new Error(`@${username} has not confirmed an email address or mobile number. Confirm it before granting staff access.`);
  }

  await prisma.$transaction(async (tx) => {
    await tx.adminUser.upsert({ where: { userId: user.id }, create: { userId: user.id, role, isActive: true }, update: { role, isActive: true } });
    await tx.auditLog.create({
      data: { actorType: 'SYSTEM', action: 'staff.granted_by_script', entityType: 'USER', entityId: user.id, metadata: { role, via: 'scripts/grant-admin.ts' } },
    });
  });
  console.log(`[admin] @${username} is now ${role}. They can open /admin after signing in.`);
}

main()
  .catch((err) => {
    console.error('[admin] failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => disconnectPrisma());
