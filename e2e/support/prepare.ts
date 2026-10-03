/**
 * Bring the isolated end-to-end data stores to a known, empty state:
 * create the `_e2e` database if needed, apply migrations, truncate every
 * table, flush the e2e Redis database, create the buckets, and add the pilot
 * college, a second (closed) college and one staff account. Runs before the
 * API starts (see playwright.config.ts).
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { ADMIN, COLLEGE, OTHER_COLLEGE, e2eEnv, repoRoot } from './env';

Object.assign(process.env, e2eEnv());

async function ensureDatabase(): Promise<void> {
  const url = new URL(process.env.DATABASE_URL!);
  const name = url.pathname.slice(1);
  if (!name.endsWith('_e2e')) throw new Error(`Refusing to prepare a database that is not an e2e database: ${name}`);
  const admin = new URL(url);
  admin.pathname = '/postgres';
  admin.search = '';
  // The maintenance database is only used to create the e2e database.
  const maintenance = new PrismaClient({ datasourceUrl: admin.toString() });
  try {
    const exists = await maintenance.$queryRaw<{ ok: number }[]>`SELECT 1 AS ok FROM pg_database WHERE datname = ${name}`;
    if (exists.length === 0) await maintenance.$executeRawUnsafe(`CREATE DATABASE "${name.replace(/[^A-Za-z0-9_]/g, '')}"`);
  } finally {
    await maintenance.$disconnect();
  }
}

async function main(): Promise<void> {
  await ensureDatabase();
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], { cwd: path.join(repoRoot, 'packages/database'), env: process.env, stdio: 'pipe' });

  const [{ getPrisma, disconnectPrisma }, { hashPassword }, { getStorage }, { Redis }] = await Promise.all([
    import('@app/database'),
    import('@app/auth'),
    import('@app/storage'),
    import('ioredis'),
  ]);
  const prisma = getPrisma();
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((t) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);

  const redis = new Redis(process.env.REDIS_URL!);
  await redis.flushdb();
  redis.disconnect();

  await getStorage().ensureBuckets([process.env.APP_URL!]);

  // The pilot college is open for sign-up; the other one is not.
  for (const [college, registrationOpen] of [[COLLEGE, true], [OTHER_COLLEGE, false]] as const) {
    const created = await prisma.college.create({
      data: {
        name: college.name,
        shortName: college.shortName,
        slug: college.slug,
        registrationOpen,
        domains: { create: { domain: college.domain, verifiedAt: new Date() } },
      },
      select: { id: true },
    });
    for (const [departmentName, courses] of Object.entries(college.departments)) {
      const department = await prisma.department.create({ data: { collegeId: created.id, name: departmentName }, select: { id: true } });
      await prisma.course.createMany({
        data: Object.entries(courses).map(([name, durationYears]) => ({ collegeId: created.id, departmentId: department.id, name, durationYears })),
      });
    }
  }

  // Staff are not students: this account has no college membership.
  await prisma.user.create({
    data: {
      username: ADMIN.username,
      email: ADMIN.email,
      passwordHash: await hashPassword(ADMIN.password),
      emailVerifiedAt: new Date(),
      profile: { create: { displayName: 'E2E Admin' } },
      settings: { create: {} },
      privacy: { create: {} },
      admin: { create: { role: 'SUPER_ADMIN' } },
    },
  });
  await disconnectPrisma();
  console.log('[e2e] data stores ready');
}

main().catch((err) => {
  console.error('[e2e] prepare failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
