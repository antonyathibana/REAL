import { defineConfig } from 'vitest/config';

/**
 * Two test projects:
 *
 *   unit         Pure logic in packages/ and apps/ (no I/O). Fast, parallel.
 *   integration  The real API against PostgreSQL, Redis and object storage,
 *                with the worker running in-process. One file at a time,
 *                because the files share one test database.
 */
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          environment: 'node',
          include: ['packages/*/src/**/*.test.ts', 'apps/*/src/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'integration',
          environment: 'node',
          include: ['apps/api/test/**/*.test.ts'],
          globalSetup: ['apps/api/test/support/global-setup.ts'],
          setupFiles: ['apps/api/test/support/setup-env.ts'],
          fileParallelism: false,
          pool: 'forks',
          poolOptions: { forks: { singleFork: true } },
          testTimeout: 30_000,
          hookTimeout: 90_000,
        },
      },
    ],
  },
});
