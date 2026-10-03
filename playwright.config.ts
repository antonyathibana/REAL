import { defineConfig, devices } from '@playwright/test';
import { API_PORT, API_URL, WEB_URL, WORKER_PORT, e2eEnv } from './e2e/support/env';

/**
 * End-to-end tests drive the real product in a real browser.
 *
 * Playwright starts an isolated stack for the run (see e2e/support/env.ts):
 * the API (after preparing an empty `_e2e` database), the worker, and a
 * PRODUCTION BUILD of the web app — so what is tested is what would be
 * deployed, including the Content-Security-Policy.
 *
 * Requirements: PostgreSQL, Redis and S3-compatible storage reachable as
 * configured in `.env` (`npm run services:up` or `npm run services:native start`).
 *
 *   npm run test:e2e
 */
const env = e2eEnv();
/** Set E2E_REUSE=1 to run against a stack started with `npm run e2e:stack`. */
const reuse = Boolean(process.env.E2E_REUSE);

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: WEB_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  webServer: [
    {
      name: 'api',
      command: 'npx tsx e2e/support/prepare.ts && npx tsx apps/api/src/main.ts',
      url: `${API_URL}/ready`,
      env,
      reuseExistingServer: reuse,
      timeout: 120_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      name: 'worker',
      command: 'npx tsx apps/worker/src/main.ts',
      url: `http://localhost:${WORKER_PORT}/health`,
      env,
      reuseExistingServer: reuse,
      timeout: 120_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      name: 'web',
      command: 'npm run build -w @app/web && npm run start -w @app/web -- --port 3100',
      url: `${WEB_URL}/login`,
      env,
      reuseExistingServer: reuse,
      timeout: 300_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
  ],
});

export { API_PORT };
