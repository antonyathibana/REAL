/**
 * Create the object-storage buckets and apply their access policies.
 * Idempotent. Intended for local development (MinIO) and first-time bootstrap;
 * production buckets should be provisioned as infrastructure-as-code.
 */
import { getEnv } from '@app/config';
import { getStorage } from '@app/storage';

async function main() {
  const env = getEnv();
  const storage = getStorage();
  await storage.ensureBuckets(env.corsOrigins);
  console.log(
    `[storage] buckets ready: uploads=${env.buckets.uploads} media=${env.buckets.media} private=${env.buckets.private}`,
  );
}

main().catch((err) => {
  console.error('[storage] failed to initialise buckets:', err instanceof Error ? err.message : err);
  process.exit(1);
});
