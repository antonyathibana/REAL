import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { applyTestEnv, repoRoot } from './env';

/**
 * Runs once before the integration suite: bring the test database up to the
 * current migrations and make sure the test buckets exist.
 */
export default async function globalSetup(): Promise<void> {
  applyTestEnv();
  const databaseDir = path.join(repoRoot, 'packages/database');

  try {
    execFileSync('npx', ['prisma', 'migrate', 'deploy'], { cwd: databaseDir, env: process.env, stdio: 'pipe' });
  } catch (err) {
    const output = (err as { stderr?: Buffer; stdout?: Buffer }).stderr?.toString() || (err as { stdout?: Buffer }).stdout?.toString() || String(err);
    throw new Error(
      `Could not migrate the test database (${new URL(process.env.DATABASE_URL!).pathname.slice(1)}).\n` +
        `Is PostgreSQL running, and does that database exist? (createdb real_test)\n\n${output}`,
    );
  }

  // Storage is optional for most tests; the media tests skip themselves if it is down.
  try {
    const { getStorage } = await import('@app/storage');
    await getStorage().ensureBuckets(['http://localhost:3000']);
    process.env.TEST_STORAGE_AVAILABLE = '1';
  } catch {
    process.env.TEST_STORAGE_AVAILABLE = '';
  }
}
