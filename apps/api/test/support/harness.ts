import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Express } from 'express';
import { io as connectSocket, type Socket } from 'socket.io-client';
import supertest from 'supertest';
import { hashPassword } from '@app/auth';
import type { AccountType, AdminRole } from '@app/database';
import { createQueueConnection, type DevOutboxEntry } from '@app/jobs';
import { batchForYearOfStudy, type ClientToServerEvents, type ServerToClientEvents } from '@app/types';
import { startWorkers, type RunningWorkers, type WorkerContext } from '@app/worker';
import { createApp } from '../../src/app';
import { boot, type BootResult } from '../../src/bootstrap';
import { deps } from '../../src/core/deps';
import { SocketRealtime } from '../../src/core/realtime';
import { createSession } from '../../src/modules/auth/sessions';

/**
 * Integration test harness: the real Express app, the real Socket.IO gateway
 * and the real job processors, wired to the test database, Redis db 1 and the
 * test buckets. Nothing is mocked except the verification provider, which is
 * the DEVELOPMENT ONLY mock by configuration.
 */

export const ORIGIN = 'http://localhost:3000';
/** One shared password for factory users; hashed once per run. */
export const PASSWORD = 'Integration-test-pass-1';
let passwordHash: Promise<string> | undefined;

export interface TestContext {
  app: Express;
  url: string;
  close(): Promise<void>;
}

let booted: BootResult | undefined;
let server: Server | undefined;
let baseUrl: string | undefined;

/**
 * Where test requests are sent: the harness's own HTTP server, which listens
 * on 127.0.0.1 explicitly.
 *
 * Handing supertest the Express app instead makes it open a throwaway server
 * on a wildcard ephemeral port for every request and then call
 * 127.0.0.1:<port>. If another program on the machine already owns that port
 * on the loopback address, the request silently goes to that program — which
 * shows up as rare, baffling failures (a 404 HTML page, someone else's 401).
 */
function target(application: Express): string | Express {
  return baseUrl ?? application;
}
let workers: RunningWorkers | undefined;
let app: Express | undefined;

async function resetState(): Promise<void> {
  const dbName = new URL(deps.env.DATABASE_URL).pathname;
  if (!dbName.includes('test')) throw new Error(`Refusing to truncate non-test database ${dbName}`);
  const tables = await deps.prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  const truncate = `TRUNCATE TABLE ${tables.map((t) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`;
  // A background write from the previous file can still be finishing; a
  // deadlock with it is retried rather than failing the whole next file.
  for (let attempt = 1; ; attempt += 1) {
    try {
      await deps.prisma.$executeRawUnsafe(truncate);
      break;
    } catch (err) {
      if (attempt >= 5) throw err;
      await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
    }
  }
  await deps.redis.flushdb();
  // The database is empty again: the cached bystander went with it.
  strangerClient = undefined;
}

/** Start the app (once per test file) with a clean database and Redis. */
export async function startApp(): Promise<TestContext> {
  if (!booted) {
    booted = boot();
    deps.flags.rateLimit = false;
    app = createApp();
    server = createServer(app);
    deps.realtime = new SocketRealtime(server, { env: deps.env, redis: deps.redis, prisma: deps.prisma, logger: deps.logger });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));

    const workerContext: WorkerContext = {
      env: deps.env,
      logger: deps.logger,
      prisma: deps.prisma,
      redis: deps.redis,
      storage: deps.storage,
      jobs: deps.jobs,
      search: deps.search,
      emit: (userId, event, payload) => deps.realtime.toUser(userId, event, payload),
    };
    await resetState();
    workers = startWorkers(workerContext, () => createQueueConnection(deps.env.REDIS_URL));
  } else {
    await resetState();
  }
  const { port } = server!.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
  return { app: app!, url: baseUrl, close: stopApp };
}

export async function stopApp(): Promise<void> {
  if (!booted) return;
  await workers?.close();
  // Let fire-and-forget work started by the last requests (audit rows,
  // enqueues) settle before the connections under it are closed.
  await new Promise((resolve) => setTimeout(resolve, 150));
  await new Promise<void>((resolve) => server!.close(() => resolve()));
  // Test files share one process and therefore one Prisma client: it stays
  // connected for the next file and is released when the process exits.
  await booted.shutdown({ keepDatabase: true });
  booted = undefined;
  workers = undefined;
  server = undefined;
  app = undefined;
  baseUrl = undefined;
}

// ------------------------------------------------------------------ users --

export interface TestUser {
  id: string;
  username: string;
  email: string;
  displayName: string;
}

let counter = 0;

export interface UserOptions {
  username?: string;
  displayName?: string;
  verified?: boolean;
  isPrivate?: boolean;
  accountType?: AccountType;
  createdAt?: Date;
  adminRole?: AdminRole;
  /** Make the user a student of this college (their email then uses its domain). */
  college?: TestCollege;
  /** With `college`: also record department, course and year, as onboarding would. */
  academic?: { department: string; course: string; yearOfStudy: number };
}

// --------------------------------------------------------------- colleges --

export interface TestCollege {
  id: string;
  name: string;
  domain: string;
  /** Departments by name, each with its courses by name. */
  departments: Record<string, { id: string; courses: Record<string, { id: string; durationYears: number }> }>;
}

export interface CollegeOptions {
  name?: string;
  shortName?: string;
  domain?: string;
  registrationOpen?: boolean;
  /** False leaves the domain unverified. */
  domainVerified?: boolean;
  status?: 'ACTIVE' | 'INACTIVE';
  departments?: Record<string, Record<string, number>>;
}

const DEFAULT_DEPARTMENTS: Record<string, Record<string, number>> = {
  'Computer Science': { 'B.Sc Computer Science': 3, BCA: 3 },
  Management: { MBA: 2 },
};

let collegeCounter = 0;

/** Insert a college with a domain, departments and courses. */
export async function createCollege(options: CollegeOptions = {}): Promise<TestCollege> {
  collegeCounter += 1;
  const name = options.name ?? `Test College ${collegeCounter}`;
  const domain = options.domain ?? `college${collegeCounter}.test`;
  const college = await deps.prisma.college.create({
    data: {
      name,
      shortName: options.shortName ?? null,
      slug: `test-college-${collegeCounter}-${Math.random().toString(36).slice(2, 7)}`,
      status: options.status ?? 'ACTIVE',
      registrationOpen: options.registrationOpen ?? true,
      domains: { create: { domain, verifiedAt: options.domainVerified === false ? null : new Date() } },
    },
    select: { id: true },
  });
  const departments: TestCollege['departments'] = {};
  for (const [departmentName, courses] of Object.entries(options.departments ?? DEFAULT_DEPARTMENTS)) {
    const department = await deps.prisma.department.create({ data: { collegeId: college.id, name: departmentName }, select: { id: true } });
    departments[departmentName] = { id: department.id, courses: {} };
    for (const [courseName, durationYears] of Object.entries(courses)) {
      const course = await deps.prisma.course.create({
        data: { collegeId: college.id, departmentId: department.id, name: courseName, durationYears },
        select: { id: true },
      });
      departments[departmentName]!.courses[courseName] = { id: course.id, durationYears };
    }
  }
  // The "which college is open" answer is cached briefly.
  await deps.redis.del('campus:open-college');
  return { id: college.id, name, domain, departments };
}

/** Insert a user directly (bypassing sign-up) so tests can set up worlds fast. */
export async function createUser(options: UserOptions = {}): Promise<TestUser> {
  counter += 1;
  passwordHash ??= hashPassword(PASSWORD);
  const username = options.username ?? `user${counter}_${Math.random().toString(36).slice(2, 7)}`;
  // Deliberately not derived from the username: a username is public, an email is not.
  const email = `${options.college ? `s${counter}.${Math.random().toString(36).slice(2, 8)}` : username}@${options.college?.domain ?? 'example.test'}`;
  const displayName = options.displayName ?? `User ${counter}`;
  const user = await deps.prisma.user.create({
    data: {
      username,
      email,
      passwordHash: await passwordHash,
      accountType: options.accountType ?? 'PERSONAL',
      emailVerifiedAt: options.verified === false ? null : new Date(),
      createdAt: options.createdAt ?? new Date(Date.now() - 90 * 86_400_000),
      profile: { create: { displayName } },
      settings: { create: {} },
      privacy: { create: { isPrivate: options.isPrivate ?? false } },
      ...(options.adminRole ? { admin: { create: { role: options.adminRole } } } : {}),
      ...(options.college ? { membership: { create: { collegeId: options.college.id, verifiedDomain: options.college.domain } } } : {}),
    },
    select: { id: true },
  });
  if (options.college && options.academic) {
    const department = options.college.departments[options.academic.department]!;
    const course = department.courses[options.academic.course]!;
    const years = batchForYearOfStudy(options.academic.yearOfStudy, course.durationYears)!;
    const batch = await deps.prisma.batch.upsert({
      where: { courseId_startYear: { courseId: course.id, startYear: years.startYear } },
      create: { collegeId: options.college.id, courseId: course.id, ...years },
      update: {},
      select: { id: true },
    });
    await deps.prisma.collegeMembership.update({
      where: { userId: user.id },
      data: { departmentId: department.id, courseId: course.id, batchId: batch.id, onboardedAt: new Date() },
    });
  }
  return { id: user.id, username, email, displayName };
}

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

export interface ApiResult<T = any> {
  status: number;
  ok: boolean;
  data: T;
  error: { code: string; message: string; details?: Record<string, string[]>; requestId: string };
  headers: Record<string, string>;
}

/** An API client acting as one user (or anonymously), using a bearer token. */
export class Client {
  constructor(
    private readonly application: Express,
    public readonly token: string | null,
    public readonly user: TestUser | null,
  ) {}

  private async send<T>(method: Method, path: string, body?: unknown): Promise<ApiResult<T>> {
    let request = supertest(target(this.application))[method](`/api/v1${path}`).set('Origin', ORIGIN);
    if (this.token) request = request.set('Authorization', `Bearer ${this.token}`);
    if (body !== undefined) request = request.send(body as object);
    const response = await request;
    if (response.status >= 400 && !response.body?.error) {
      // Every API error carries the JSON envelope; anything else is a harness or routing fault.
      throw new Error(`${method.toUpperCase()} ${path} -> ${response.status} without an error envelope: ${response.text?.slice(0, 300)} [${response.headers['content-type']}]`);
    }
    return {
      status: response.status,
      ok: response.body?.ok === true,
      data: response.body?.data as T,
      error: response.body?.error,
      headers: response.headers as Record<string, string>,
    };
  }

  get = <T = any>(path: string) => this.send<T>('get', path);
  post = <T = any>(path: string, body?: unknown) => this.send<T>('post', path, body ?? {});
  put = <T = any>(path: string, body?: unknown) => this.send<T>('put', path, body ?? {});
  patch = <T = any>(path: string, body?: unknown) => this.send<T>('patch', path, body ?? {});
  delete = <T = any>(path: string) => this.send<T>('delete', path);

  /** Like `post`, but fails the test with the API's error if it did not succeed. */
  async must<T = any>(method: Method, path: string, body?: unknown): Promise<T> {
    const result = await this.send<T>(method, path, method === 'get' || method === 'delete' ? undefined : (body ?? {}));
    if (!result.ok) throw new Error(`${method.toUpperCase()} ${path} -> ${result.status} ${JSON.stringify(result.error)}`);
    return result.data;
  }
}

export function anonymous(ctx: TestContext): Client {
  return new Client(ctx.app, null, null);
}

let strangerClient: Promise<Client & { user: TestUser }> | undefined;

/**
 * "Any other student": signed in, follows no one, followed by no one, blocked
 * by no one. REAL is college-only, so nothing about students can be read
 * without a session; where a test asks "what does someone unconnected to this
 * account see?", this is who is looking. One per test file.
 */
export function stranger(ctx: TestContext): Promise<Client & { user: TestUser }> {
  strangerClient ??= signedIn(ctx, { username: `stranger_${Math.random().toString(36).slice(2, 8)}`, displayName: 'A Stranger' });
  return strangerClient;
}

/** A client signed in as `user`, with a real session row behind the token. */
export async function clientFor(ctx: TestContext, user: TestUser): Promise<Client> {
  const session = await createSession(user.id, { requestId: 'test', traceId: null, ip: '203.0.113.10', userAgent: 'vitest', deviceToken: null }, null);
  return new Client(ctx.app, session.accessToken, user);
}

/** Create a user and sign them in, in one step. */
export async function signedIn(ctx: TestContext, options: UserOptions = {}): Promise<Client & { user: TestUser }> {
  const user = await createUser(options);
  return (await clientFor(ctx, user)) as Client & { user: TestUser };
}

// ---------------------------------------------------------------- browser --

/**
 * A cookie-based client that behaves like the web app: it keeps the session
 * cookies the API sets, sends the CSRF token back in `X-CSRF-Token`, and
 * always sends an Origin header. Used for the flows where cookies ARE the
 * thing under test (login, refresh rotation, logout, CSRF).
 */
export class Browser {
  private readonly jar = new Map<string, string>();
  /** Send (or withhold) the CSRF header, to test the protection itself. */
  sendCsrf = true;
  origin: string | null = ORIGIN;

  constructor(private readonly application: Express) {}

  cookie(name: string): string | undefined {
    return this.jar.get(name);
  }

  setCookie(name: string, value: string): void {
    this.jar.set(name, value);
  }

  private absorb(setCookie: string[] | string | undefined): void {
    for (const line of ([] as string[]).concat(setCookie ?? [])) {
      const [pair, ...attributes] = line.split(';');
      const eq = pair!.indexOf('=');
      const name = pair!.slice(0, eq).trim();
      const value = pair!.slice(eq + 1).trim();
      const expired = attributes.some((a) => /^\s*expires=thu, 01 jan 1970/i.test(a) || /^\s*max-age=0\b/i.test(a));
      if (expired || value === '') this.jar.delete(name);
      else this.jar.set(name, value);
    }
  }

  async send<T = any>(method: Method, path: string, body?: unknown): Promise<ApiResult<T>> {
    let request = supertest(target(this.application))[method](`/api/v1${path}`);
    if (this.origin) request = request.set('Origin', this.origin);
    if (this.jar.size) request = request.set('Cookie', [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '));
    const csrf = this.jar.get('real_csrf');
    if (this.sendCsrf && csrf && method !== 'get') request = request.set('X-CSRF-Token', decodeURIComponent(csrf));
    if (body !== undefined) request = request.send(body as object);
    const response = await request;
    this.absorb(response.headers['set-cookie'] as unknown as string[] | undefined);
    return {
      status: response.status,
      ok: response.body?.ok === true,
      data: response.body?.data as T,
      error: response.body?.error,
      headers: response.headers as Record<string, string>,
    };
  }

  get = <T = any>(path: string) => this.send<T>('get', path);
  post = <T = any>(path: string, body?: unknown) => this.send<T>('post', path, body ?? {});
  put = <T = any>(path: string, body?: unknown) => this.send<T>('put', path, body ?? {});
  patch = <T = any>(path: string, body?: unknown) => this.send<T>('patch', path, body ?? {});
  delete = <T = any>(path: string) => this.send<T>('delete', path);
}

export function browser(ctx: TestContext): Browser {
  return new Browser(ctx.app);
}

// ---------------------------------------------------------------- helpers --

export async function follow(follower: Client, target: TestUser): Promise<void> {
  await follower.must('post', `/users/${target.id}/follow`);
}

/** Poll until `probe` returns a truthy value (background jobs are asynchronous). */
export async function eventually<T>(probe: () => Promise<T | null | undefined | false>, what: string, timeoutMs = 15_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Messages "sent" by the DEVELOPMENT ONLY console email / SMS providers. */
export async function outbox(ctx: TestContext, to: string, template: string): Promise<DevOutboxEntry> {
  return eventually(async () => {
    const result = await anonymous(ctx).get<DevOutboxEntry[]>(`/auth/dev/outbox?to=${encodeURIComponent(to)}`);
    return result.data?.find((entry) => entry.template === template);
  }, `${template} message to ${to}`);
}

// ------------------------------------------------------------------ media --

export const storageAvailable = () => process.env.TEST_STORAGE_AVAILABLE === '1';

export interface UploadSpec {
  kind: 'IMAGE' | 'VIDEO' | 'GIF' | 'AUDIO' | 'FILE';
  purpose: 'POST' | 'STORY' | 'MESSAGE' | 'AVATAR' | 'COVER';
  mimeType: string;
  bytes: Buffer;
  fileName?: string;
  altText?: string;
}

/**
 * The real client upload flow: ask the API for a signed URL, PUT the bytes
 * straight to object storage, then confirm. Returns the media id; processing
 * continues in the worker.
 */
export async function uploadMedia(client: Client, spec: UploadSpec): Promise<string> {
  const ticket = await client.must<{ mediaId: string; upload: { url: string; method: string; headers: Record<string, string> } }>('post', '/media/uploads', {
    kind: spec.kind,
    purpose: spec.purpose,
    mimeType: spec.mimeType,
    sizeBytes: spec.bytes.length,
    fileName: spec.fileName,
    altText: spec.altText,
  });
  const put = await fetch(ticket.upload.url, { method: ticket.upload.method, headers: ticket.upload.headers, body: new Uint8Array(spec.bytes) });
  if (!put.ok) throw new Error(`direct upload failed: ${put.status} ${await put.text()}`);
  await client.must('post', `/media/${ticket.mediaId}/complete`);
  return ticket.mediaId;
}

/** Wait until the worker has finished with an upload, whatever the outcome. */
export async function mediaSettled<T extends { status: string } = any>(client: Client, mediaId: string, timeoutMs = 60_000): Promise<T> {
  return eventually(async () => {
    const media = (await client.get<T>(`/media/${mediaId}`)).data;
    return media && ['READY', 'FAILED', 'REJECTED'].includes(media.status) ? media : null;
  }, `media ${mediaId} to finish processing`, timeoutMs);
}

export type TestSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

export function socketFor(ctx: TestContext, client: Client): Promise<TestSocket> {
  return new Promise((resolve, reject) => {
    const socket: TestSocket = connectSocket(ctx.url, {
      path: '/socket.io',
      transports: ['websocket'],
      auth: { token: client.token },
      extraHeaders: { Origin: ORIGIN },
      reconnection: false,
    });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (err) => reject(err));
  });
}

/** Resolve with the payload of the next `event` on this socket. */
export function nextEvent<E extends keyof ServerToClientEvents>(socket: TestSocket, event: E, timeoutMs = 8000): Promise<Parameters<ServerToClientEvents[E]>[0]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for socket event "${event}"`)), timeoutMs);
    (socket as unknown as { once: (e: string, cb: (payload: never) => void) => void }).once(event, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

export { deps };
