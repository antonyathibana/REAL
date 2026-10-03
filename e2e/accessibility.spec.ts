import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ApiSession, login, newAccount, resetSharedState, signupCode } from './support/helpers';

/**
 * Automated accessibility checks (axe-core, WCAG 2.1 A and AA) on every main
 * screen, in the light and the dark theme. Automated checks catch roughly a
 * third of real accessibility problems — missing names, contrast, structure —
 * so this is a floor, not a certificate. Keyboard behaviour is checked
 * separately below.
 */
const member = newAccount('axe');
const friend = newAccount('axefriend');
let postId: string;

test.beforeAll(async ({ browser }) => {
  await resetSharedState();
  const a = await ApiSession.register(browser, member);
  const b = await ApiSession.register(browser, friend);
  await a.session.call('patch', '/users/me/profile', { bio: 'Account used by the accessibility checks.', location: 'Chennai, India' });
  const post = await b.session.call<{ id: string }>('post', '/posts', { content: 'A post to look at #accessibility with a poll', poll: { options: ['Yes', 'No'], durationHours: 24 } });
  postId = post.id;
  await b.session.call('post', `/posts/${postId}/comments`, { content: 'A comment on the post.' });
  await a.session.call('post', `/users/${b.id}/follow`);
  await b.session.call('post', `/users/${a.id}/follow`);
  const conversation = await b.session.call<{ id: string }>('post', '/conversations', { type: 'DIRECT', userIds: [a.id] });
  await b.session.call('post', `/conversations/${conversation.id}/messages`, { content: 'Hello there' });
  await a.context.close();
  await b.context.close();
});

async function scan(page: Page, label: string): Promise<void> {
  // Measure the settled UI: an element part-way through a fade-in has, for a
  // few frames, less contrast than it will have a moment later.
  await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== 'running' || animation.effect?.getTiming().iterations === Infinity));
  // …and a finished navigation: the title is swapped in a moment after the route changes.
  await page.waitForFunction(() => document.title.trim().length > 0);
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const problems = results.violations.map((v) => `${v.impact}: ${v.id} — ${v.help}\n      ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join('\n      ')}`);
  expect(problems, `accessibility violations on ${label}`).toEqual([]);
}

const PUBLIC_ROUTES = ['/', '/login', '/register', '/forgot-password', '/recover', '/privacy', '/terms', '/offline', '/not-a-real-page'];
const MEMBER_ROUTES = (username: string, post: string) => [
  '/home',
  '/explore',
  '/search?q=accessibility',
  '/notifications',
  '/messages',
  '/bookmarks',
  `/profile/${username}`,
  `/post/${post}`,
  '/settings',
  '/settings/privacy',
  '/settings/security',
  '/hashtag/accessibility',
];

for (const theme of ['light', 'dark'] as const) {
  test(`public pages have no WCAG A/AA violations (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
    for (const route of PUBLIC_ROUTES) {
      await page.goto(route, { waitUntil: 'networkidle' });
      await scan(page, `${route} [${theme}]`);
    }
  });

  test(`signed-in pages have no WCAG A/AA violations (${theme})`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
    await login(page, member.email, member.password);
    for (const route of MEMBER_ROUTES(friend.username, postId)) {
      await page.goto(route, { waitUntil: 'networkidle' });
      await scan(page, `${route} [${theme}]`);
    }
  });
}

for (const theme of ['light', 'dark'] as const) {
  test(`sign-up and onboarding have no WCAG A/AA violations (${theme})`, async ({ page }) => {
    const student = newAccount(`axe${theme}`);
    await page.addInitScript((t) => localStorage.setItem('theme', t), theme);

    await page.goto('/register', { waitUntil: 'networkidle' });
    await page.getByLabel('College email').fill('not-a-student@gmail.com');
    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(page.getByRole('alert').first()).toBeVisible();
    await scan(page, `sign-up: email step with an error [${theme}]`);

    await page.getByLabel('College email').fill(student.email);
    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
    await scan(page, `sign-up: code step [${theme}]`);

    await page.getByLabel('6-digit code').fill(await signupCode(page.request, student.email));
    await page.getByRole('button', { name: 'Confirm' }).click();
    await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('alert').first()).toBeVisible();
    await scan(page, `sign-up: details step with errors [${theme}]`);

    await page.getByLabel('Full name').fill(student.displayName);
    await page.getByLabel('Username').fill(student.username);
    await page.getByLabel('Password', { exact: true }).fill(student.password);
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page).toHaveURL(/\/onboarding/);
    await expect(page.getByLabel('Department')).toBeVisible();
    await scan(page, `onboarding [${theme}]`);
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('alert').first()).toBeVisible();
    await scan(page, `onboarding with errors [${theme}]`);
  });
}

test('dialogs are accessible and trap focus', async ({ page }) => {
  await login(page, member.email, member.password);
  await page.goto('/home');
  // Composer dialog (opened from the sidebar).
  await page.getByRole('banner').getByRole('button', { name: 'Create Post', exact: true }).click();
  const composer = page.getByRole('dialog');
  await expect(composer).toBeVisible();
  await scan(page, 'composer dialog');
  // Focus starts inside the dialog and Tab never reaches the page behind it
  // (it cycles through the dialog, passing through the browser's own UI).
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest('dialog')))).toBe(true);
  for (let i = 0; i < 14; i += 1) {
    await page.keyboard.press('Tab');
    const where = await page.evaluate(() => {
      const el = document.activeElement;
      return !el || el === document.body ? 'browser' : el.closest('dialog') ? 'dialog' : `outside: ${el.tagName} ${el.getAttribute('aria-label') ?? el.textContent?.slice(0, 30)}`;
    });
    expect(['dialog', 'browser']).toContain(where);
  }
  // Escape closes it and focus returns to the page.
  await page.keyboard.press('Escape');
  await expect(composer).toBeHidden();
});

test('the app can be used with the keyboard alone', async ({ page }) => {
  // The first Tab stop on a page is the skip link, and it becomes visible when focused.
  await page.goto('/');
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#main$/);

  // Log in without touching the mouse (the form focuses its first field).
  await page.goto('/login');
  await expect(page.getByLabel('College email')).toBeFocused();
  await page.keyboard.type(member.email);
  await page.keyboard.press('Tab');
  await page.keyboard.type(member.password);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/home/);

  // Every focused control shows a visible focus ring.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  const outline = await page.evaluate(() => {
    const style = getComputedStyle(document.activeElement as HTMLElement);
    return { width: parseFloat(style.outlineWidth), style: style.outlineStyle };
  });
  expect(outline.style).not.toBe('none');
  expect(outline.width).toBeGreaterThanOrEqual(2);

  // Write and publish a post from the keyboard (Ctrl/⌘+Enter submits).
  await page.getByRole('textbox', { name: 'Write a post' }).focus();
  await page.keyboard.type('Posted using only the keyboard');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.locator('[aria-live="polite"]').getByText(/posted/i).first()).toBeVisible();

  // Menus open, move and close with the keyboard.
  await page.goto(`/profile/${member.username}`);
  const trigger = page.getByRole('article').first().getByRole('button', { name: 'More actions' });
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('reduced motion is respected', async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto('/login');
  const durations = await page.evaluate(() => {
    const style = getComputedStyle(document.querySelector('button[type=submit]')!);
    const toMs = (value: string) => value.split(',').map((part) => (part.trim().endsWith('ms') ? parseFloat(part) : parseFloat(part) * 1000));
    return [...toMs(style.transitionDuration), ...toMs(style.animationDuration)];
  });
  for (const ms of durations) expect(ms).toBeLessThanOrEqual(1);
  await context.close();
});
