#!/usr/bin/env node
/**
 * One-command development setup.
 *
 *   npm run setup               # services from Docker Compose
 *   npm run setup -- --native   # services installed on the host (no Docker)
 *   npm run setup -- --no-seed  # skip seed data
 *
 * Steps:
 *   1. Create `.env` from `.env.example` with freshly generated secrets
 *      (never overwrites an existing `.env`).
 *   2. Wait for PostgreSQL, Redis and the object store to accept connections.
 *   3. Generate the Prisma client and apply migrations.
 *   4. Create the storage buckets.
 *   5. Load the fictional seed data.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const native = args.has('--native');
const seed = !args.has('--no-seed');
const envPath = path.join(root, '.env');

const log = (msg) => console.log(`\x1b[36m[setup]\x1b[0m ${msg}`);
const fail = (msg) => {
  console.error(`\x1b[31m[setup]\x1b[0m ${msg}`);
  process.exit(1);
};

const secret = (bytes = 48) => randomBytes(bytes).toString('base64url');

function createEnvFile() {
  if (existsSync(envPath)) {
    log('.env already exists — leaving it untouched');
    return;
  }
  let text = readFileSync(path.join(root, '.env.example'), 'utf8');
  const dbPassword = secret(18);
  const databaseUrl = native
    ? `postgresql://${encodeURIComponent(os.userInfo().username)}@localhost:5432/real_dev?schema=public`
    : `postgresql://real:${dbPassword}@localhost:5432/real_dev?schema=public`;

  const set = (key, value) => {
    const re = new RegExp(`^${key}=.*$`, 'm');
    text = re.test(text) ? text.replace(re, `${key}=${value}`) : `${text}\n${key}=${value}`;
  };

  set('DATABASE_URL', databaseUrl);
  set('POSTGRES_PASSWORD', dbPassword);
  set('JWT_SECRET', secret());
  set('SESSION_SECRET', secret());
  set('IDENTITY_FINGERPRINT_PEPPER', secret());
  set('STORAGE_ACCESS_KEY', `real${randomBytes(6).toString('hex')}`);
  set('STORAGE_SECRET_KEY', secret(30));

  writeFileSync(envPath, text, { mode: 0o600 });
  log(`created .env with generated secrets (${native ? 'native' : 'docker'} services)`);
}

function readEnv() {
  const out = {};
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
  }
  return out;
}

function waitForPort(host, port, label, timeoutMs = 60_000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.connect({ host, port });
      socket.once('connect', () => {
        socket.destroy();
        resolve();
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() - started > timeoutMs) {
          reject(new Error(`${label} is not reachable at ${host}:${port}`));
        } else {
          setTimeout(attempt, 1000);
        }
      });
    };
    attempt();
  });
}

function run(command, commandArgs, options = {}) {
  log(`$ ${command} ${commandArgs.join(' ')}`);
  const result = spawnSync(command, commandArgs, { cwd: root, stdio: 'inherit', env: process.env, ...options });
  if (result.status !== 0) fail(`command failed: ${command} ${commandArgs.join(' ')}`);
}

function hostPort(url, fallbackPort) {
  const u = new URL(url);
  return { host: u.hostname, port: Number(u.port || fallbackPort) };
}

async function main() {
  createEnvFile();
  if (args.has('--env-only')) return;
  const env = readEnv();

  if (!native && !args.has('--no-services')) {
    const docker = spawnSync('docker', ['compose', 'version'], { stdio: 'ignore' });
    if (docker.status !== 0) {
      fail('Docker Compose is not available. Start Docker, or use `npm run setup -- --native`.');
    }
    run('docker', ['compose', 'up', '-d', 'postgres', 'redis', 'minio', 'mailpit']);
  }

  log('waiting for services…');
  const hint = native
    ? 'Start them with `npm run services:native start`.'
    : 'Check `docker compose ps` and `docker compose logs`.';
  try {
    const pg = hostPort(env.DATABASE_URL, 5432);
    await waitForPort(pg.host, pg.port, 'PostgreSQL');
    const redis = hostPort(env.REDIS_URL, 6379);
    await waitForPort(redis.host, redis.port, 'Redis');
    const storage = hostPort(env.STORAGE_ENDPOINT, 9000);
    await waitForPort(storage.host, storage.port, 'Object storage');
  } catch (err) {
    fail(`${err.message}. ${hint}`);
  }

  if (native) {
    // Local PostgreSQL: make sure the development and test databases exist.
    for (const db of ['real_dev', 'real_test']) {
      const exists = spawnSync('psql', ['-d', 'postgres', '-Atc', `SELECT 1 FROM pg_database WHERE datname='${db}'`], {
        encoding: 'utf8',
      });
      if (exists.status === 0 && exists.stdout.trim() !== '1') run('createdb', [db]);
    }
  }

  run('npm', ['run', 'db:generate']);
  run('npm', ['run', 'db:migrate']);
  run('npm', ['run', 'storage:init']);
  if (seed) run('npm', ['run', 'db:seed']);

  log('done. Start everything with:  npm run dev');
  log('web → http://localhost:3000   api → http://localhost:4000   docs → http://localhost:4000/api/v1/docs');
}

main().catch((err) => fail(err.stack ?? String(err)));
