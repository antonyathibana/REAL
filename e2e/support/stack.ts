/**
 * Start the isolated end-to-end stack and keep it running:
 *
 *   npm run e2e:stack          # terminal 1: prepare data, start api + worker + web
 *   E2E_REUSE=1 npm run test:e2e   # terminal 2: run (and re-run) the specs against it
 *
 * `npm run test:e2e` on its own starts and stops the same stack automatically;
 * this is only for iterating on a spec without paying the start-up cost each time.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { e2eEnv, repoRoot } from './env';

const env = { ...process.env, ...e2eEnv() };
const children: ChildProcess[] = [];

function start(name: string, command: string): void {
  const child = spawn(command, { cwd: repoRoot, env, shell: true, stdio: ['ignore', 'inherit', 'inherit'] });
  child.on('exit', (code) => {
    console.error(`[e2e:stack] ${name} exited (${code}); stopping the stack`);
    shutdown(code ?? 1);
  });
  children.push(child);
}

function shutdown(code = 0): void {
  for (const child of children) child.kill('SIGTERM');
  process.exit(code);
}

const prepared = spawnSync('npx tsx e2e/support/prepare.ts', { cwd: repoRoot, env, shell: true, stdio: 'inherit' });
if (prepared.status !== 0) process.exit(prepared.status ?? 1);

start('api', 'npx tsx apps/api/src/main.ts');
start('worker', 'npx tsx apps/worker/src/main.ts');
start('web', 'npm run build -w @app/web && npm run start -w @app/web -- --port 3100');
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
