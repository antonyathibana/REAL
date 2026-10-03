import { expect, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { API_URL, COLLEGE, PASSWORD, WEB_URL, e2eEnv } from './env';

/**
 * Helpers shared by the journey specs. Anything a person does goes through
 * the UI in the specs themselves; these helpers only cover set-up that is not
 * the thing under test (a second account to follow, reading the DEVELOPMENT
 * ONLY mail outbox), and they use the same public API the web app uses.
 */

let counter = 0;
const runId = Date.now().toString(36).slice(-5);

export interface Account {
  username: string;
  displayName: string;
  email: string;
  password: string;
}

/**
 * A student of the pilot college. The email address is deliberately NOT built
 * from the username: a username is public and a college address is private,
 * and several specs check that the address never shows up anywhere public.
 */
export function newAccount(label: string): Account {
  counter += 1;
  const username = `${label}_${runId}${counter}`.toLowerCase().slice(0, 24);
  return {
    username,
    displayName: `${label[0]!.toUpperCase()}${label.slice(1)} Tester`,
    email: `roll.${runId}${counter}.${Math.random().toString(36).slice(2, 7)}@${COLLEGE.domain}`,
    password: PASSWORD,
  };
}

interface OutboxEntry {
  template: string;
  body: string;
  params: Record<string, string>;
}

/** Wait for a message in the DEVELOPMENT ONLY outbox (the console email / SMS providers). */
export async function waitForMail(request: APIRequestContext, to: string, template: string): Promise<OutboxEntry> {
  let found: OutboxEntry | undefined;
  await expect
    .poll(
      async () => {
        const res = await request.get(`${API_URL}/api/v1/auth/dev/outbox?to=${encodeURIComponent(to)}`);
        const entries = ((await res.json()) as { data: OutboxEntry[] }).data;
        found = entries.find((e) => e.template === template);
        return Boolean(found);
      },
      { message: `${template} email to ${to}`, timeout: 20_000 },
    )
    .toBe(true);
  return found!;
}

/** The 6-digit sign-up code emailed to `email` (read from the DEVELOPMENT ONLY outbox). */
export async function signupCode(request: APIRequestContext, email: string): Promise<string> {
  const mail = await waitForMail(request, email, 'college-signup-code');
  const code = mail.params.code;
  if (!code || !/^\d{6}$/.test(code)) throw new Error(`no sign-up code in the mail to ${email}`);
  return code;
}

export function linkPath(mail: OutboxEntry): string {
  const match = /https?:\/\/[^\s]+/.exec(mail.body);
  if (!match) throw new Error(`no link in mail: ${mail.body}`);
  const url = new URL(match[0]);
  return `${url.pathname}${url.search}`;
}

/** An API session for set-up work, authenticated the way a browser is (cookies + CSRF). */
export class ApiSession {
  private csrf = '';
  constructor(
    readonly request: APIRequestContext,
    readonly account: Account,
  ) {}

  private async refreshCsrf(): Promise<void> {
    const state = await this.request.storageState();
    this.csrf = decodeURIComponent(state.cookies.find((c) => c.name === 'real_csrf')?.value ?? '');
  }

  async call<T = any>(method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, data?: unknown): Promise<T> {
    const res = await this.request[method](`${API_URL}/api/v1${path}`, {
      headers: { Origin: WEB_URL, ...(method === 'get' ? {} : { 'X-CSRF-Token': this.csrf }) },
      // Like the web client, writes always carry a JSON body (an empty object when there is nothing to say).
      ...(method === 'get' || method === 'delete' ? {} : { data: data ?? {} }),
    });
    const body = (await res.json()) as { ok: boolean; data: T; error?: { message: string } };
    if (!body.ok) throw new Error(`${method.toUpperCase()} ${path} -> ${res.status()} ${body.error?.message}`);
    await this.refreshCsrf();
    return body.data;
  }

  /** Like `call`, for requests that are expected to be refused: the status and the error, never a throw. */
  async attempt(method: 'post' | 'put' | 'patch' | 'delete', path: string, data: unknown): Promise<{ status: number; code: string | null; fields: string[] }> {
    const res = await this.request[method](`${API_URL}/api/v1${path}`, { headers: { Origin: WEB_URL, 'X-CSRF-Token': this.csrf }, data: data ?? {} });
    const body = (await res.json()) as { error?: { code: string; details?: Record<string, string[]> } };
    await this.refreshCsrf();
    return { status: res.status(), code: body.error?.code ?? null, fields: Object.keys(body.error?.details ?? {}) };
  }

  /**
   * Sign a student up exactly as the web app does — code by email, confirm it,
   * create the account — and (unless `onboard` is false) pick the first
   * department and course of their college. Entirely through the public API.
   */
  static async register(
    browser: Browser,
    account: Account,
    options: { onboard?: false | { department: string; course: string; yearOfStudy: number } } = {},
  ): Promise<{ session: ApiSession; context: BrowserContext; id: string }> {
    const context = await browser.newContext();
    const session = new ApiSession(context.request, account);
    await session.call('post', '/auth/signup/start', { email: account.email });
    const code = await signupCode(context.request, account.email);
    const { signupToken } = await session.call<{ signupToken: string }>('post', '/auth/signup/verify', { email: account.email, code });
    const { user } = await session.call<{ user: { id: string } }>('post', '/auth/signup/complete', {
      signupToken,
      username: account.username,
      displayName: account.displayName,
      password: account.password,
      acceptTerms: true,
    });
    const wanted = options.onboard;
    if (wanted !== false) {
      const catalogue = await session.call<{ departments: { id: string; name: string; courses: { id: string; name: string }[] }[] }>('get', '/campus/onboarding');
      const department = wanted ? catalogue.departments.find((d) => d.name === wanted.department) : catalogue.departments[0];
      const course = wanted ? department?.courses.find((c) => c.name === wanted.course) : department?.courses[0];
      if (!department || !course) throw new Error('the e2e college has no department / course to onboard into');
      await session.call('post', '/campus/onboarding', { departmentId: department.id, courseId: course.id, yearOfStudy: wanted ? wanted.yearOfStudy : 1 });
    }
    return { session, context, id: user.id };
  }
}

/** Direct access to the e2e database, for facts the public API (rightly) does not expose. */
export async function withE2eDatabase<T>(run: (prisma: import('@prisma/client').PrismaClient) => Promise<T>): Promise<T> {
  const env = e2eEnv();
  if (!new URL(env.DATABASE_URL).pathname.endsWith('_e2e')) throw new Error('refusing to touch a non-e2e database');
  const { PrismaClient } = await import('@prisma/client');
  const prisma = new PrismaClient({ datasourceUrl: env.DATABASE_URL });
  try {
    return await run(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

/**
 * Reset the little bit of state that outlives one run of the suite, so it can
 * be re-run against a stack that is still up (E2E_REUSE=1):
 *
 *  - rate-limit counters (the suite signs up several accounts from one address);
 *  - cached trending lists (so a spec sees the content it just created);
 *  - the mock provider's "this persona already verified an account" links.
 *
 * A fresh stack starts with an empty database and Redis, so this is a no-op there.
 */
export async function resetSharedState(): Promise<void> {
  const env = e2eEnv();
  if (!new URL(env.DATABASE_URL).pathname.endsWith('_e2e')) throw new Error('refusing to touch a non-e2e database');
  const [{ Redis }, { PrismaClient }] = await Promise.all([import('ioredis'), import('@prisma/client')]);
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2 });
  try {
    // Rate-limit counters, plus the short-lived caches of trending content:
    // a list cached by an earlier spec would otherwise hide this run's posts
    // from Explore for a few minutes.
    const keys = [...(await redis.keys('rl:*')), ...(await redis.keys('feed:global:*')), 'hashtags:trending', 'admin:overview'];
    await redis.del(...keys);
  } finally {
    redis.disconnect();
  }
  const prisma = new PrismaClient({ datasourceUrl: env.DATABASE_URL });
  try {
    await prisma.verificationIdentityLink.deleteMany({});
  } finally {
    await prisma.$disconnect();
  }
}

export async function login(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('College email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/(home|verify|onboarding)/);
}

/** Collect browser-side problems so a journey can assert it ran cleanly. */
export function watchForErrors(page: Page): { errors: string[] } {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    // A failed fetch the app handles (and shows) is not a console defect.
    if (/Failed to load resource/.test(text)) return;
    errors.push(`console: ${text}`);
  });
  return { errors };
}

export const toast = (page: Page, text: string | RegExp) => page.getByRole('status').filter({ hasText: text }).or(page.getByRole('alert').filter({ hasText: text })).first();
