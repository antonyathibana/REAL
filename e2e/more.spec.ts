import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { ApiSession, login, newAccount, resetSharedState, waitForMail, watchForErrors } from './support/helpers';

/**
 * Journeys beyond the core 28: content management, privacy, the phone
 * layout, and the account lifecycle.
 */
test.describe.configure({ mode: 'serial' });

const dev = newAccount('dev');
const maya = newAccount('maya');
let context: BrowserContext;
let page: Page;
let errors: string[];
let mayaApi: ApiSession;
let mayaId: string;
let devId: string;

const toast = (text: string | RegExp) => page.locator('[aria-live="polite"]').getByText(text).first();
const postCard = (text: string) => page.getByRole('article').filter({ hasText: text }).first();

test.beforeAll(async ({ browser }) => {
  await resetSharedState();
  const d = await ApiSession.register(browser, dev);
  devId = d.id;
  await d.context.close();
  const m = await ApiSession.register(browser, maya);
  mayaApi = m.session;
  mayaId = m.id;
  context = await browser.newContext();
  page = await context.newPage();
  ({ errors } = watchForErrors(page));
  await login(page, dev.email, dev.password);
});

test.afterAll(async () => {
  await context?.close();
});

test.afterEach(() => {
  expect(errors, 'browser console / page errors').toEqual([]);
  errors.length = 0;
});

test('edit and delete a post', async () => {
  await page.goto('/home');
  await page.getByRole('textbox', { name: 'Write a post' }).fill('A post with a tyop');
  await page.getByRole('main').getByRole('button', { name: 'Post', exact: true }).click();
  await expect(toast(/posted/i)).toBeVisible();

  await page.goto(`/profile/${dev.username}`);
  let card = postCard('A post with a tyop');
  await card.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Edit post' }).click();
  const editor = page.getByRole('dialog').getByRole('textbox', { name: 'Edit your post' });
  await editor.fill('A post with a typo, fixed');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(toast('Post updated.')).toBeVisible();
  card = postCard('A post with a typo, fixed');
  await expect(card).toBeVisible();
  await expect(card.getByText(/edited/i)).toBeVisible();

  await card.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete post' }).click();
  await page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button', { name: /^Delete/ }).click();
  await expect(postCard('A post with a typo, fixed')).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('You haven’t posted yet')).toBeVisible();
});

test('post visibility: followers only', async () => {
  await page.goto('/home');
  await page.getByRole('textbox', { name: 'Write a post' }).fill('Only my followers should read this');
  await page.getByRole('main').getByLabel('Who can see this').selectOption({ label: 'Followers' });
  await page.getByRole('main').getByRole('button', { name: 'Post', exact: true }).click();
  await expect(toast(/posted/i)).toBeVisible();
  // Maya does not follow Dev, so the API gives her nothing — enforced server-side.
  const hidden = await mayaApi.call<{ items: unknown[] }>('get', `/users/${dev.username}/posts`);
  expect(hidden.items).toEqual([]);
  await mayaApi.call('post', `/users/${devId}/follow`);
  const visible = await mayaApi.call<{ items: { content: string }[] }>('get', `/users/${dev.username}/posts`);
  expect(visible.items.map((p) => p.content)).toContain('Only my followers should read this');
});

test('edit and delete a comment', async () => {
  const post = await mayaApi.call<{ id: string }>('post', '/posts', { content: 'Maya’s post for comment editing' });
  await page.goto(`/post/${post.id}`);
  const comments = page.getByRole('region', { name: 'Comments' });
  await comments.getByRole('textbox', { name: 'Write a comment' }).fill('My frist comment');
  await comments.getByRole('button', { name: 'Comment', exact: true }).click();
  const item = comments.getByRole('listitem').filter({ hasText: 'My frist comment' });
  await item.getByRole('button', { name: 'Comment actions' }).click();
  await page.getByRole('menuitem', { name: 'Edit comment' }).click();
  await comments.getByRole('textbox', { name: 'Edit your comment' }).fill('My first comment');
  await comments.getByRole('button', { name: 'Save' }).click();
  await expect(toast('Comment updated.')).toBeVisible();
  const edited = comments.getByRole('listitem').filter({ hasText: 'My first comment' });
  await expect(edited).toContainText('edited');
  await page.reload();
  await expect(page.getByRole('region', { name: 'Comments' }).getByText('My first comment')).toBeVisible();

  await page.getByRole('region', { name: 'Comments' }).getByRole('listitem').filter({ hasText: 'My first comment' }).getByRole('button', { name: 'Comment actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete comment' }).click();
  await page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button', { name: 'Delete' }).click();
  await expect(toast('Comment deleted.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Comments' }).getByText('My first comment')).toHaveCount(0);
});

test('recent searches are remembered on this device and can be cleared', async () => {
  await page.goto('/search');
  const box = page.getByRole('main').getByRole('searchbox', { name: 'Search' });
  for (const term of ['monsoon', 'चाय']) {
    await box.fill(term);
    await box.press('Enter');
    await expect(page).toHaveURL(/q=/);
  }
  await page.goto('/search');
  const recent = page.getByRole('region', { name: 'Recent searches' });
  await expect(recent.getByRole('button', { name: 'चाय', exact: true })).toBeVisible();
  await expect(recent.getByRole('button', { name: 'monsoon', exact: true })).toBeVisible();
  await recent.getByRole('button', { name: 'Remove “monsoon” from recent searches' }).click();
  await expect(recent.getByRole('button', { name: 'monsoon', exact: true })).toHaveCount(0);
  await recent.getByRole('button', { name: 'चाय', exact: true }).click();
  await expect(page).toHaveURL(/q=%E0%A4%9A%E0%A4%BE%E0%A4%AF/);
  await page.goto('/search');
  await page.getByRole('region', { name: 'Recent searches' }).getByRole('button', { name: 'Clear all' }).click();
  await expect(page.getByRole('region', { name: 'Recent searches' })).toHaveCount(0);
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes('recent')))).toEqual([]);
});

test('theme choice applies immediately and persists', async () => {
  await page.goto('/settings');
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.getByRole('radio', { name: 'Dark' }).click();
  await expect.poll(background).toBe('rgb(17, 16, 14)');
  await page.reload();
  // No flash back to light: the theme is applied before first paint.
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
  await expect.poll(background).toBe('rgb(17, 16, 14)');
  await page.getByRole('radio', { name: 'Light' }).click();
  await expect.poll(background).toBe('rgb(251, 250, 248)');
});

test('a private account approves followers before they can see anything', async () => {
  await page.goto('/settings/privacy');
  await page.getByRole('switch', { name: /Private account/ }).click();
  await expect.poll(async () => (await mayaApi.call<{ isPrivate: boolean }>('get', `/users/${dev.username}`)).isPrivate).toBe(true);

  // A new person asks to follow.
  const stranger = newAccount('stranger');
  const s = await ApiSession.register(page.context().browser()!, stranger);
  const result = await s.session.call<{ state: string }>('post', `/users/${devId}/follow`);
  expect(result.state).toBe('REQUESTED');
  expect((await s.session.call<{ items: unknown[] }>('get', `/users/${dev.username}/posts`)).items).toEqual([]);

  await page.goto('/notifications');
  const requests = page.getByRole('region', { name: 'Follow requests' });
  await expect(requests.getByText(`@${stranger.username}`)).toBeVisible();
  await requests.getByRole('button', { name: /Approve|Accept/ }).click();
  await expect(toast('Request approved.')).toBeVisible();
  await expect.poll(async () => (await s.session.call<{ items: unknown[] }>('get', `/users/${dev.username}/posts`)).items.length).toBeGreaterThan(0);
  await s.context.close();

  await page.goto('/settings/privacy');
  await page.getByRole('switch', { name: /Private account/ }).click();
  await expect.poll(async () => (await mayaApi.call<{ isPrivate: boolean }>('get', `/users/${dev.username}`)).isPrivate).toBe(false);
});

test('sessions: see devices and log out everywhere', async ({ browser }) => {
  // A second device signs in.
  const second = await browser.newContext({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1' });
  const phone = await second.newPage();
  await login(phone, dev.email, dev.password);

  await page.goto('/settings/security');
  const sessions = page.getByRole('heading', { name: 'Devices and sessions' }).locator('xpath=ancestor::*[self::section or self::div][1]/..');
  await expect(page.getByText(/This device/i).first()).toBeVisible();
  await expect(page.getByText(/iPhone|iOS|Safari/).first()).toBeVisible();
  void sessions;

  await page.goto('/settings');
  await page.getByRole('button', { name: 'Log out of all devices' }).click();
  await page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button', { name: 'Log out everywhere' }).click();
  await expect(page).toHaveURL(/\/login/);
  // The other device is signed out too, not just this one.
  await phone.goto('/home');
  await expect(phone).toHaveURL(/\/login/);
  await second.close();
  errors.length = 0;
  await login(page, dev.email, dev.password);
});

test('the phone layout: bottom navigation, composer button and no sideways scrolling', async ({ browser }) => {
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const m = await mobile.newPage();
  const watched = watchForErrors(m);
  await login(m, dev.email, dev.password);

  const nav = m.getByRole('navigation', { name: 'Main' }).last();
  await expect(nav).toBeVisible();
  // Five destinations, all of which exist.
  await expect(nav.getByRole('link')).toHaveCount(5);
  for (const [label, url, heading] of [
    ['Discover', /\/explore/, 'Discover'],
    ['Notifications', /\/notifications/, 'Notifications'],
    ['Messages', /\/messages/, 'Messages'],
    ['Profile', /\/profile\//, dev.displayName],
    ['Home', /\/home/, 'Your campus'],
  ] as const) {
    await nav.getByRole('link', { name: label }).tap();
    await expect(m).toHaveURL(url);
    await expect(m.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
    const overflow = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${label} scrolls sideways`).toBeLessThanOrEqual(0);
  }

  // Touch targets in the navigation are comfortably large.
  for (const link of await nav.getByRole('link').all()) {
    const box = (await link.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  }

  // The floating compose button opens the composer as a sheet.
  await m.getByRole('button', { name: 'New post' }).tap();
  const sheet = m.getByRole('dialog');
  await sheet.getByRole('textbox', { name: 'Write a post' }).fill('Posted from a phone-sized screen');
  await sheet.getByRole('button', { name: 'Post', exact: true }).tap();
  await expect(m.locator('[aria-live="polite"]').getByText(/posted/i).first()).toBeVisible();

  // The wordmark, not an icon, heads the phone layout.
  await expect(m.getByRole('link', { name: 'REAL home' }).getByAltText('REAL', { exact: true }).locator('visible=true')).toHaveCount(1);
  expect(watched.errors).toEqual([]);
  await mobile.close();
});

test('deactivate, then come back', async () => {
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Deactivate my account' }).click();
  const dialog = page.getByRole('dialog', { name: 'Deactivate your account?' });
  await dialog.getByLabel('Your password').fill('definitely-wrong-password');
  await dialog.getByRole('button', { name: 'Deactivate' }).click();
  await expect(dialog.getByRole('alert')).toContainText(/current password/i);
  errors.length = 0;
  await dialog.getByLabel('Your password').fill(dev.password);
  await dialog.getByRole('button', { name: 'Deactivate' }).click();
  await expect(page).toHaveURL(/\/login\?deactivated=1/);
  await expect(page.getByText(/Your account is deactivated and hidden/)).toBeVisible();

  // Hidden from everyone while deactivated.
  await expect(mayaApi.call('get', `/users/${dev.username}`)).rejects.toThrow(/404/);

  // Logging in again restores it.
  await page.getByLabel('College email').fill(dev.email);
  await page.getByLabel('Password', { exact: true }).fill(dev.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/home/);
  expect((await mayaApi.call<{ username: string }>('get', `/users/${dev.username}`)).username).toBe(dev.username);
});

test('request a data export', async () => {
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Request data export' }).click();
  await expect(toast(/preparing your data/i)).toBeVisible();
  // The worker builds the archive and a download link appears.
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole('link', { name: 'Download' })).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 45_000 });
  await waitForMail(context.request, dev.email, 'data-export-ready');
});

test('delete the account, with a way back during the grace period', async () => {
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Delete my account' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete your account?' });
  const confirm = dialog.getByRole('button', { name: 'Schedule deletion' });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel('Your password').fill(dev.password);
  await dialog.getByLabel('Type DELETE to confirm').fill('DELETE');
  await confirm.click();
  await expect(toast('Your account is scheduled for deletion.')).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: /scheduled for deletion/ })).toBeVisible();
  await expect(mayaApi.call('get', `/users/${dev.username}`)).rejects.toThrow(/404/);

  await page.getByRole('button', { name: 'Cancel deletion' }).click();
  await expect(toast('Deletion cancelled. Welcome back.')).toBeVisible();
  expect((await mayaApi.call<{ username: string }>('get', `/users/${dev.username}`)).username).toBe(dev.username);
  void mayaId;
});
