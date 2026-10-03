import type { PrismaClient } from '@app/database';
import { PostgresSearchProvider } from './postgres-provider';
import type { SearchProvider } from './provider';

export * from './provider';
export { PostgresSearchProvider } from './postgres-provider';

/**
 * Choose the search backend. Add an `opensearch` branch here when an
 * external engine is introduced; callers are unaffected.
 */
export function createSearchProvider(prisma: PrismaClient): SearchProvider {
  return new PostgresSearchProvider(prisma);
}
