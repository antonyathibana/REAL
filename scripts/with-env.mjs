#!/usr/bin/env node
/**
 * Run a command with the repository's `.env` loaded.
 *
 *   node scripts/with-env.mjs prisma migrate deploy
 *
 * Prisma only looks for `.env` next to the schema, so workspace scripts go
 * through this wrapper to pick up the single root-level `.env` instead.
 * Variables already present in the environment always win.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = process.env.NODE_ENV === 'test' ? ['.env.test', '.env'] : ['.env'];
for (const name of files) {
  const file = path.join(root, name);
  if (existsSync(file)) dotenv.config({ path: file, override: false, quiet: true });
}

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error('usage: with-env.mjs <command> [...args]');
  process.exit(2);
}

const child = spawn(command, args, { stdio: 'inherit', env: process.env, shell: process.platform === 'win32' });
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
child.on('error', (err) => {
  console.error(`failed to run ${command}: ${err.message}`);
  process.exit(1);
});
