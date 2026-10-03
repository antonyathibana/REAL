/**
 * Browser QA against a RUNNING development stack (web :3000, API :4000).
 *
 *   node e2e/support/manual-qa.mjs <output-directory>
 *
 * Not part of the automated suite. It walks the screens a new student sees —
 * entry page, log in, sign up (with the code read from the DEVELOPMENT ONLY
 * outbox), onboarding, home, profile, settings — at desktop and phone widths
 * in the light and dark themes, saves a screenshot of each, and prints a
 * table of what it found: HTTP status, console errors, which wordmark file
 * was painted, and whether anything scrolls sideways.
 *
 * It creates ONE account in the development database, named "QA Student".
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const WEB = process.env.QA_WEB_URL ?? 'http://localhost:3000';
const API = process.env.QA_API_URL ?? 'http://localhost:4000';
const out = path.resolve(process.argv[2] ?? 'qa-screenshots');
mkdirSync(out, { recursive: true });

const rows = [];
const browser = await chromium.launch();

function watch(page) {
  const problems = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    const text = message.text();
    if (message.type() === 'error' && !/Failed to load resource/.test(text)) problems.push(`console: ${text.slice(0, 160)}`);
    if (/hydrat/i.test(text)) problems.push(`hydration: ${text.slice(0, 160)}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 500) problems.push(`HTTP ${response.status()} ${new URL(response.url()).pathname}`);
  });
  return problems;
}

async function inspect(page) {
  return page.evaluate(() => {
    const painted = [...document.querySelectorAll('img[alt="REAL"]')].filter((img) => img.offsetParent !== null);
    return {
      theme: document.documentElement.dataset.theme,
      wordmarks: painted.map((img) => `${img.currentSrc.split('/').pop()}${img.complete && img.naturalWidth > 0 ? '' : ' (NOT LOADED)'} ${Math.round(img.getBoundingClientRect().width)}x${Math.round(img.getBoundingClientRect().height)}`),
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      title: document.title,
      usesIcon: Boolean(document.querySelector('img[src*="real-logo"]')),
    };
  });
}

async function visit(page, problems, label, route, shot) {
  problems.length = 0;
  const response = await page.goto(WEB + route, { waitUntil: 'networkidle' });
  const info = await inspect(page);
  if (shot) await page.screenshot({ path: path.join(out, `${shot}.png`) });
  rows.push({
    where: label,
    route,
    landed: new URL(page.url()).pathname,
    status: response?.status(),
    theme: info.theme,
    wordmark: info.wordmarks.join(', ') || '—',
    overflowPx: info.overflow,
    icon: info.usesIcon ? 'USED' : 'no',
    problems: problems.length ? problems.join(' | ') : 'none',
  });
  return info;
}

const VIEWS = [
  ['desktop-light', { width: 1280, height: 800 }, 'light', false],
  ['desktop-dark', { width: 1280, height: 800 }, 'dark', false],
  ['mobile-light', { width: 390, height: 844 }, 'light', true],
  ['mobile-dark', { width: 390, height: 844 }, 'dark', true],
];
const contextFor = (viewport, scheme, mobile, storageState) =>
  browser.newContext({ viewport, colorScheme: scheme, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1, storageState });

// ------------------------------------------------------------ signed out --
for (const [name, viewport, scheme, mobile] of VIEWS) {
  const context = await contextFor(viewport, scheme, mobile);
  const page = await context.newPage();
  const problems = watch(page);
  for (const route of ['/', '/login', '/register', '/verify', '/privacy', '/terms', '/home']) {
    await visit(page, problems, `${name} signed-out`, route, ['/', '/login', '/register'].includes(route) ? `${name}--${route === '/' ? 'entry' : route.slice(1)}` : null);
  }
  await context.close();
}

// ------------------------------------------- sign up, onboard, look around --
const tag = Math.random().toString(36).slice(2, 8);
const student = { email: `qa.${tag}@skasc.ac.in`, username: `qa_student_${tag}`, name: 'QA Student', password: `Qa-student-${tag}-pass!` };
{
  const context = await contextFor({ width: 1280, height: 800 }, 'light', false);
  const page = await context.newPage();
  const problems = watch(page);
  const step = (what, detail = 'ok') => rows.push({ where: 'desktop-light sign-up', route: what, landed: new URL(page.url()).pathname, status: '', theme: 'light', wordmark: '', overflowPx: '', icon: '', problems: problems.length ? problems.join(' | ') : detail });

  await page.goto(`${WEB}/register`, { waitUntil: 'networkidle' });
  await page.getByLabel('College email').fill('someone@gmail.com');
  await page.getByRole('button', { name: 'Send code' }).click();
  await page.getByRole('main').getByRole('alert').first().waitFor();
  await page.screenshot({ path: path.join(out, 'desktop-light--register-unsupported-email.png') });
  step('unsupported email refused', (await page.getByRole('main').getByRole('alert').first().innerText()).slice(0, 90));
  problems.length = 0;

  await page.getByLabel('College email').fill(student.email);
  await page.getByRole('button', { name: 'Send code' }).click();
  await page.getByRole('heading', { name: 'Check your email' }).waitFor();
  await page.screenshot({ path: path.join(out, 'desktop-light--register-code.png') });
  let code;
  for (let i = 0; i < 40 && !code; i += 1) {
    const mail = (await (await fetch(`${API}/api/v1/auth/dev/outbox?to=${encodeURIComponent(student.email)}`)).json()).data ?? [];
    code = mail.find((entry) => entry.template === 'college-signup-code')?.params.code;
    if (!code) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!code) throw new Error('no sign-up code arrived in the development outbox (is the worker running?)');
  step('code emailed', (await page.content()).includes(code) ? 'CODE VISIBLE IN PAGE' : 'code not present in the page');

  await page.getByLabel('6-digit code').fill(code);
  await page.getByRole('button', { name: 'Confirm' }).click();
  await page.getByRole('heading', { name: 'Create your account' }).waitFor();
  await page.getByLabel('Full name').fill(student.name);
  await page.getByLabel('Username').fill(student.username);
  await page.getByLabel('Password', { exact: true }).fill(student.password);
  await page.getByRole('checkbox').check();
  await page.screenshot({ path: path.join(out, 'desktop-light--register-details.png') });
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.waitForURL(/\/onboarding/);
  await page.getByLabel('Department').waitFor();
  step('account created');
  await page.screenshot({ path: path.join(out, 'desktop-light--onboarding.png') });

  await page.getByLabel('Department').selectOption({ index: 1 });
  await page.getByLabel('Course').selectOption({ index: 1 });
  await page.getByLabel('Year').selectOption({ index: 1 });
  await page.screenshot({ path: path.join(out, 'desktop-light--onboarding-filled.png') });
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(/\/home/);
  await page.getByRole('heading', { name: 'Your campus', level: 1 }).waitFor();
  step('onboarding done');

  // Signed in: the entry page and the guest pages lead to the app, with no loop.
  for (const route of ['/', '/login', '/register']) {
    await page.goto(WEB + route, { waitUntil: 'networkidle' });
    step(`signed in: ${route} leads to`, new URL(page.url()).pathname);
  }
  const state = await context.storageState();
  await context.close();

  for (const [name, viewport, scheme, mobile] of VIEWS) {
    const signedIn = await contextFor(viewport, scheme, mobile, state);
    const view = await signedIn.newPage();
    const viewProblems = watch(view);
    for (const [route, shot] of [['/home', 'home'], [`/profile/${student.username}`, 'profile'], ['/settings', 'settings'], ['/settings/privacy', null], ['/explore', 'discover'], ['/notifications', null], ['/messages', null]]) {
      await visit(view, viewProblems, `${name} signed-in`, route, shot ? `${name}--${shot}` : null);
    }
    await signedIn.close();
  }

  // Log out, and the session is really gone.
  const last = await contextFor({ width: 1280, height: 800 }, 'light', false, state);
  const page2 = await last.newPage();
  const problems2 = watch(page2);
  await page2.goto(`${WEB}/settings`, { waitUntil: 'networkidle' });
  await page2.getByRole('button', { name: 'Log out', exact: true }).click();
  // Logging out is a full page load to /login (it drops every cached query).
  await page2.waitForFunction(() => window.location.pathname === '/login');
  await page2.waitForLoadState('networkidle');
  await page2.goto(`${WEB}/home`, { waitUntil: 'networkidle' });
  rows.push({ where: 'desktop-light', route: 'after log out: /home', landed: new URL(page2.url()).pathname, status: '', theme: '', wordmark: '', overflowPx: '', icon: '', problems: problems2.join(' | ') || 'none' });
  await page2.goto(`${WEB}/`, { waitUntil: 'networkidle' });
  rows.push({ where: 'desktop-light', route: 'after log out: /', landed: new URL(page2.url()).pathname, status: '', theme: '', wordmark: '', overflowPx: '', icon: '', problems: 'none' });
  // …and logging in again works.
  await page2.goto(`${WEB}/login`, { waitUntil: 'networkidle' });
  await page2.getByLabel('College email').fill(student.email);
  await page2.getByLabel('Password', { exact: true }).fill(student.password);
  await page2.getByRole('button', { name: 'Log in' }).click();
  await page2.waitForURL(/\/home/);
  rows.push({ where: 'desktop-light', route: 'log in again', landed: new URL(page2.url()).pathname, status: '', theme: '', wordmark: '', overflowPx: '', icon: '', problems: problems2.join(' | ') || 'none' });
  await last.close();
}

await browser.close();
console.log(`account created in the development database: @${student.username} (${student.email})`);
console.table(rows);
const bad = rows.filter((row) => row.problems !== 'none' && !/^(ok|code not present|\/home|REAL is|refused)/.test(String(row.problems)) && !['unsupported email refused', 'code emailed', 'account created', 'onboarding done'].includes(row.route) && !String(row.route).startsWith('signed in:'));
console.log(bad.length ? `PROBLEMS: ${bad.length}` : 'NO PROBLEMS FOUND');
process.exit(bad.length ? 1 : 0);
