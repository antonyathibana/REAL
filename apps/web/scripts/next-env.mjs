#!/usr/bin/env node
/**
 * Run a Next.js command with the NODE_ENV that command requires.
 *
 *   node scripts/next-env.mjs build          -> NODE_ENV=production
 *   node scripts/next-env.mjs start ...      -> NODE_ENV=production
 *   node scripts/next-env.mjs dev ...        -> NODE_ENV=development
 *
 * Why this exists: `next build` only works with NODE_ENV=production. If the
 * shell (or a wrapper such as scripts/with-env.mjs loading the root `.env`,
 * which sets NODE_ENV=development) leaks another value in, React's
 * development build is bundled into the production server output and
 * prerendering fails on `/404` with "Minified React error #31" /
 * "<Html> should not be imported outside of pages/_document", followed by
 * "Cannot read properties of null (reading 'useState')" on other pages.
 * Pinning the value here makes the build independent of the caller's shell.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const [command = 'build', ...args] = process.argv.slice(2);
const required = command === 'dev' ? 'development' : 'production';

// A test runner setting NODE_ENV=test is expected and not worth a warning.
if (process.env.NODE_ENV && process.env.NODE_ENV !== required && process.env.NODE_ENV !== 'test') {
  console.warn(`[web] NODE_ENV=${process.env.NODE_ENV} is not valid for \`next ${command}\`; using ${required}.`);
}

const next = createRequire(import.meta.url).resolve('next/dist/bin/next');
const child = spawn(process.execPath, [next, command, ...args], {
  stdio: 'inherit',
  env: { ...process.env, NODE_ENV: required },
});
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
child.on('error', (err) => {
  console.error(`[web] failed to run next ${command}: ${err.message}`);
  process.exit(1);
});
