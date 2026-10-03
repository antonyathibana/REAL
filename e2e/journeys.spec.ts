import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { ADMIN, COLLEGE, OTHER_COLLEGE, PASSWORD, WEB_URL } from './support/env';
import { photoFile } from './support/fixtures';
import { ApiSession, resetSharedState, linkPath, login, newAccount, signupCode, waitForMail, watchForErrors, withE2eDatabase } from './support/helpers';

/**
 * The core user journeys, driven through the real UI against the real API,
 * worker, database, Redis and object storage.
 *
 * One student ("alice") lives through the whole story in order, starting with
 * college-email sign-up; a second ("bob") is set up through the public API so
 * there is a classmate to follow, message and report. Each numbered test is
 * one journey from the product's definition of done.
 */
test.describe.configure({ mode: 'serial' });

const alice = newAccount('alice');
const bob = newAccount('bob');
const carol = newAccount('carol');
const dana = newAccount('dana');
const NEW_PASSWORD = 'E2e-changed-pass-2!';
const TAG = `e2etag${Date.now().toString(36)}`;

let context: BrowserContext;
let page: Page;
let errors: string[];
let bobApi: ApiSession;
let bobId: string;
let carolApi: ApiSession;
let bobPostId: string;
let alicePostText: string;

const toast = (text: string | RegExp) => page.locator('[aria-live="polite"]').getByText(text).first();
/**
 * Resolves when the API has answered a write to `path`. The UI updates
 * optimistically, so a test that reloads or navigates straight after a click
 * must wait for the request itself, or it cancels it in flight.
 */
const saved = (path: RegExp) => page.waitForResponse((response) => response.request().method() !== 'GET' && path.test(new URL(response.url()).pathname) && response.ok());
const postCard = (text: string) => page.getByRole('article').filter({ hasText: text }).first();

test.beforeAll(async ({ browser }) => {
  await resetSharedState();
  context = await browser.newContext();
  page = await context.newPage();
  ({ errors } = watchForErrors(page));

  // Bob is a 2nd-year B.Sc Computer Science student: the same batch Alice will join.
  const b = await ApiSession.register(browser, bob, { onboard: { department: 'Computer Science', course: 'B.Sc Computer Science', yearOfStudy: 2 } });
  bobApi = b.session;
  bobId = b.id;
  await bobApi.call('patch', '/users/me/profile', { bio: 'Second account for the end-to-end journeys.' });
  const post = await bobApi.call<{ id: string }>('post', '/posts', { content: `Bob says hello from the e2e suite #${TAG}` });
  bobPostId = post.id;
  // Carol studies something else.
  carolApi = (await ApiSession.register(browser, carol, { onboard: { department: 'Management', course: 'MBA', yearOfStudy: 1 } })).session;
  // Dana is in the batch Alice will join, and Alice never follows her.
  const d = await ApiSession.register(browser, dana, { onboard: { department: 'Computer Science', course: 'B.Sc Computer Science', yearOfStudy: 2 } });
  await d.context.close();
});

test.afterAll(async () => {
  await context?.close();
});

test.afterEach(() => {
  // No journey may leave an uncaught error or a console error behind.
  expect(errors, 'browser console / page errors').toEqual([]);
  errors.length = 0;
});

test('01 sign up with a college email', async () => {
  await page.goto('/');
  await expect(page).toHaveTitle(/REAL/);
  await page.getByRole('link', { name: 'Sign up' }).click();
  await expect(page).toHaveURL(/\/register/);
  await expect(page.getByText(`REAL is in campus beta for students of ${COLLEGE.name}.`)).toBeVisible();

  // An address outside the pilot college is refused by the server, and no code is sent.
  const email = page.getByLabel('College email');
  await email.fill('someone@gmail.com');
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByRole('alert').filter({ hasText: `only open to students of ${COLLEGE.name}` })).toBeVisible();
  // So is a college that exists but is not open, and a "+tag" alias of a real inbox.
  await email.fill(`student@${OTHER_COLLEGE.domain}`);
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByRole('alert').filter({ hasText: `only open to students of ${COLLEGE.name}` })).toBeVisible();
  await email.fill(alice.email.replace('@', '+alias@'));
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /without a .\+. tag/ })).toBeVisible();
  errors.length = 0; // the refused requests are the point of this step

  await email.fill(alice.email);
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await expect(page.getByText(alice.email)).toBeVisible();
});

test('02 confirm the emailed code and create the account', async () => {
  const code = await signupCode(context.request, alice.email);
  // The code is never put on the page, in the URL or in storage.
  expect(await page.content()).not.toContain(code);
  expect(page.url()).not.toContain(code);

  // A wrong code is refused and creates nothing.
  const wrong = code === '000000' ? '000001' : '000000';
  await page.getByLabel('6-digit code').fill(wrong);
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /incorrect or has expired/ })).toBeVisible();
  expect(await withE2eDatabase((db) => db.user.count({ where: { email: alice.email } }))).toBe(0);
  errors.length = 0;

  await page.getByLabel('6-digit code').fill(code);
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
  await expect(page.getByText(`You’re joining ${COLLEGE.name}`, { exact: false })).toBeVisible();
  // Still no account: confirming an address is not the same as having one.
  expect(await withE2eDatabase((db) => db.user.count({ where: { email: alice.email } }))).toBe(0);

  await page.getByLabel('Full name').fill(alice.displayName);
  // The suggested username comes from the name, never from the email address.
  await expect(page.getByLabel('Username')).toHaveValue('alice_tester');
  await page.getByLabel('Username').fill(alice.username);
  await page.getByLabel('Password', { exact: true }).fill('short');
  await page.getByRole('button', { name: 'Create account' }).click();
  // Client-side validation: a weak password and missing consent are caught before any request.
  await expect(page.getByText(/at least 10 characters/i).first()).toBeVisible();
  await expect(page.getByText(/must accept the Terms/i)).toBeVisible();
  // Consent is never pre-ticked.
  await expect(page.getByRole('checkbox')).not.toBeChecked();

  await page.getByLabel('Password', { exact: true }).fill(alice.password);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/onboarding/);

  // The account now exists, verified, as a STUDENT of the pilot college — all decided by the server.
  const row = await withE2eDatabase((db) =>
    db.user.findUniqueOrThrow({
      where: { email: alice.email },
      select: { emailVerifiedAt: true, admin: true, membership: { select: { role: true, onboardedAt: true, college: { select: { name: true } } } } },
    }),
  );
  expect(row.emailVerifiedAt).not.toBeNull();
  expect(row.admin).toBeNull();
  expect(row.membership).toMatchObject({ role: 'STUDENT', onboardedAt: null, college: { name: COLLEGE.name } });
});

test('03 onboarding: department, course and year', async () => {
  await expect(page.getByRole('heading', { name: `Welcome to ${COLLEGE.name}` })).toBeVisible();
  // Until it is done, the app keeps bringing the student back here.
  await page.goto('/home');
  await expect(page).toHaveURL(/\/onboarding/);

  // Only this college's departments are offered.
  const department = page.getByLabel('Department');
  await expect(department.getByRole('option')).toHaveText(['Choose your department', ...Object.keys(COLLEGE.departments).sort()]);
  await expect(page.getByText(Object.keys(OTHER_COLLEGE.departments)[0]!)).toHaveCount(0);

  // Nothing chosen: each field says so, and each message clears as its field is filled in.
  const problems = page.getByRole('main').getByRole('alert');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(problems).toHaveText(['Choose your department', 'Choose your course', 'Choose your year']);

  await department.selectOption({ label: 'Computer Science' });
  await expect(problems).toHaveText(['Choose your course', 'Choose your year']);
  await page.getByLabel('Course').selectOption({ label: 'B.Sc Computer Science' });
  // A three-year course offers exactly three years.
  await expect(page.getByLabel('Year').getByRole('option')).toHaveText(['Choose your year', '1st year', '2nd year', '3rd year']);
  await page.getByLabel('Year').selectOption({ label: '2nd year' });
  await expect(problems).toHaveCount(0);
  await expect(page.getByText(/^Batch of \d{4}–\d{4}$/)).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page).toHaveURL(/\/home/);
  await expect(page.getByRole('heading', { name: 'Your campus', level: 1 })).toBeVisible();
  // The college shown is the student's own, from their membership.
  await expect(page.getByRole('main').getByText(COLLEGE.name)).toBeVisible();
});

test('04 log out and log in', async () => {
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Log out', exact: true }).click();
  await expect(page).toHaveURL(/\/login/);

  await page.getByLabel('College email').fill(alice.email);
  await page.getByLabel('Password', { exact: true }).fill('not-the-right-password');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /Incorrect sign-in details/ })).toBeVisible();
  errors.length = 0;

  await page.getByLabel('Password', { exact: true }).fill(alice.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/home/);
  await expect(page.getByRole('heading', { name: 'Your campus', level: 1 })).toBeVisible();

  // Signed in, the entry page and the guest pages lead straight to the app. No loop.
  for (const route of ['/', '/login', '/register']) {
    await page.goto(route);
    await expect(page).toHaveURL(/\/home$/);
  }
});

test('05 create profile', async () => {
  await page.goto(`/profile/${alice.username}`);
  await page.getByRole('button', { name: 'Edit profile' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit profile' });
  await dialog.getByLabel('Bio').fill('Tea, trains and test suites. नमस्ते!');
  await dialog.getByLabel('Location').fill('Kochi, India');
  await dialog.getByLabel('Website').fill('example.org/alice');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(toast('Profile updated.')).toBeVisible();

  const profile = page.getByRole('region', { name: 'Profile' });
  await expect(profile.getByText('Tea, trains and test suites. नमस्ते!')).toBeVisible();
  await expect(profile.getByText('Kochi, India')).toBeVisible();
  await expect(profile.getByRole('link', { name: 'example.org' })).toHaveAttribute('href', 'https://example.org/alice');
  // It persisted.
  await page.reload();
  await expect(page.getByRole('region', { name: 'Profile' }).getByText('Kochi, India')).toBeVisible();
});

test('06 follow another user', async () => {
  await page.goto(`/profile/${bob.username}`);
  const profile = page.getByRole('region', { name: 'Profile' });
  await expect(profile.getByRole('heading', { name: bob.displayName })).toBeVisible();
  await expect(profile).toContainText(/0\s*followers/);
  await profile.getByRole('button', { name: `Follow @${bob.username}` }).click();
  await expect(profile.getByRole('button', { name: new RegExp(`(Following|Unfollow) @${bob.username}`) })).toBeVisible();
  await expect(profile).toContainText(/1\s*followers?/);

  // The followed account's post now shows in the Following feed.
  await page.goto('/home');
  await page.getByRole('tab', { name: 'Following' }).click();
  await expect(postCard(`#${TAG}`)).toBeVisible();
});

test('07 create a text post', async () => {
  alicePostText = `Alice's first post, written by a robot ${Date.now()}`;
  await page.goto('/home');
  await page.getByRole('textbox', { name: 'Write a post' }).fill(`${alicePostText} #${TAG} @${bob.username}`);
  await page.getByRole('main').getByRole('button', { name: 'Post', exact: true }).click();
  await expect(toast(/posted|Your post/i)).toBeVisible();

  await page.goto(`/profile/${alice.username}`);
  const card = postCard(alicePostText);
  await expect(card).toBeVisible();
  // Hashtags and mentions are links, and the text is rendered as text.
  await expect(card.getByRole('link', { name: `#${TAG}` })).toBeVisible();
  await expect(card.getByRole('link', { name: `@${bob.username}` })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Profile' })).toContainText(/1\s*posts?/);
});

test('08 upload an image', async () => {
  await page.goto('/home');
  await page.getByRole('textbox', { name: 'Write a post' }).fill('A photo from the test suite');
  await page.locator('input[type=file]').first().setInputFiles(await photoFile());
  // The attachment uploads straight to object storage, with visible progress, before posting is possible.
  const post = page.getByRole('main').getByRole('button', { name: 'Post', exact: true });
  await expect(post).toBeEnabled({ timeout: 30_000 });
  await post.click();
  await expect(toast(/posted|Your post|processing/i)).toBeVisible();
});

test('09 view the processed image', async () => {
  await page.goto(`/profile/${alice.username}`);
  const card = postCard('A photo from the test suite');
  await expect(card).toBeVisible();
  // The worker re-encodes the upload; the post then shows the published rendition.
  const image = card.locator('img[src*="real-e2e-media"]').first();
  await expect(image).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth), { timeout: 30_000 }).toBeGreaterThan(0);
  expect(await image.getAttribute('src')).toMatch(/\.webp$/);
  await expect(card.getByText('Processing media')).toHaveCount(0);

  await page.getByRole('tab', { name: 'Media' }).click();
  await expect(postCard('A photo from the test suite')).toBeVisible();
});

test('10 like', async () => {
  await page.goto(`/post/${bobPostId}`);
  const card = postCard(`#${TAG}`);
  const liked = saved(/\/like$/);
  await card.getByRole('button', { name: 'Like', exact: true }).click();
  await expect(card.getByRole('button', { name: 'Unlike', exact: true })).toBeVisible();
  await liked;
  await page.reload();
  await expect(postCard(`#${TAG}`).getByRole('button', { name: 'Unlike', exact: true })).toBeVisible();
  const likes = await bobApi.call<{ counts: { likes: number } }>('get', `/posts/${bobPostId}`);
  expect(likes.counts.likes).toBe(1);
});

test('11 comment', async () => {
  await page.goto(`/post/${bobPostId}`);
  const comments = page.getByRole('region', { name: 'Comments' });
  await comments.getByRole('textbox', { name: 'Write a comment' }).fill('First comment from the journey test');
  await comments.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(comments.getByText('First comment from the journey test')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('region', { name: 'Comments' }).getByText('First comment from the journey test')).toBeVisible();
});

test('12 reply', async () => {
  await bobApi.call('post', `/posts/${bobPostId}/comments`, { content: 'Bob asks: what do you think?' });
  await page.goto(`/post/${bobPostId}`);
  const comments = page.getByRole('region', { name: 'Comments' });
  const bobComment = comments.getByRole('listitem').filter({ hasText: 'Bob asks: what do you think?' }).first();
  await bobComment.getByRole('button', { name: 'Reply' }).click();
  await comments.getByRole('textbox', { name: `Reply to @${bob.username}` }).fill('Replying in a thread');
  await comments.getByRole('button', { name: 'Reply', exact: true }).last().click();
  await expect(comments.getByText('Replying in a thread')).toBeVisible();
});

test('13 repost', async () => {
  await page.goto(`/post/${bobPostId}`);
  const card = postCard(`#${TAG}`);
  const reposted = saved(/\/repost$/);
  await card.getByRole('button', { name: 'Repost', exact: true }).click();
  await expect(card.getByRole('button', { name: 'Undo repost' })).toBeVisible();
  await reposted;
  await page.goto(`/profile/${alice.username}`);
  await page.getByRole('tab', { name: 'Reposts' }).click();
  await expect(postCard(`#${TAG}`)).toBeVisible();
});

test('14 bookmark', async () => {
  await page.goto(`/post/${bobPostId}`);
  const card = postCard(`#${TAG}`);
  const bookmarked = saved(/\/bookmark$/);
  await card.getByRole('button', { name: 'Bookmark', exact: true }).click();
  await expect(card.getByRole('button', { name: 'Remove bookmark' })).toBeVisible();
  await bookmarked;
  await page.goto('/bookmarks');
  await expect(postCard(`Bob says hello from the e2e suite`)).toBeVisible();
});

test('15 search', async () => {
  await page.goto('/search');
  const box = page.getByRole('main').getByRole('searchbox', { name: 'Search' });
  await box.fill(bob.username);
  await box.press('Enter');
  await expect(page.getByRole('region', { name: 'People' }).getByText(`@${bob.username}`)).toBeVisible();

  await box.fill('hello from the e2e suite');
  await box.press('Enter');
  await expect(postCard('Bob says hello from the e2e suite')).toBeVisible();

  await box.fill('zzzz-nothing-matches-this-zzzz');
  await box.press('Enter');
  await expect(page.getByText(/No results/i)).toBeVisible();
});

test('16 hashtag search', async () => {
  await page.goto('/search');
  const box = page.getByRole('main').getByRole('searchbox', { name: 'Search' });
  await box.fill(`#${TAG}`);
  await box.press('Enter');
  await page.getByRole('region', { name: 'Hashtags' }).getByRole('link', { name: new RegExp(`#${TAG}`) }).click();
  await expect(page).toHaveURL(new RegExp(`/hashtag/${TAG}`));
  await expect(page.getByRole('heading', { name: `#${TAG}`, level: 1 })).toBeVisible();
  await expect(postCard('Bob says hello from the e2e suite')).toBeVisible();
  await expect(postCard(alicePostText)).toBeVisible();
});

test('17 discover: classmates first, then what the campus is talking about', async () => {
  await page.goto('/explore');
  await expect(page.getByRole('heading', { name: 'Discover', level: 1 })).toBeVisible();
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: 'People you may know' })).toBeVisible();
  // Dana is a real classmate (same course, same year), and the reason shown says so.
  await expect(main.getByText(`@${dana.username}`, { exact: true })).toBeVisible();
  await expect(main.getByText(/^In your batch/).first()).toBeVisible();
  const suggested = ((await (await context.request.get('/api/v1/suggestions/users?limit=30')).json()) as { data: { username: string; reason?: string }[] }).data;
  expect(suggested.find((u) => u.username === dana.username)?.reason).toBe('In your batch · B.Sc Computer Science');
  // Carol is at the same college but in another department: suggested, and not called a classmate.
  expect(suggested.find((u) => u.username === carol.username)?.reason).toBe(`At ${COLLEGE.shortName}`);
  // Never yourself, never someone you already follow.
  await expect(main.getByText(`@${alice.username}`, { exact: true })).toHaveCount(0);
  await expect(main.getByText(`@${bob.username}`, { exact: true })).toHaveCount(0);

  await page.getByRole('tab', { name: 'Trending' }).click();
  await expect(page.getByRole('heading', { name: 'Trending hashtags' })).toBeVisible();
  // Trending is computed from what was actually posted in this run.
  await expect(main.getByRole('link', { name: new RegExp(`#${TAG}`) }).first()).toBeVisible();
});

test('18 campus identity on a profile, and nothing private', async () => {
  await page.goto(`/profile/${bob.username}`);
  const profile = page.getByRole('region', { name: 'Profile' });
  await expect(profile.getByText(COLLEGE.name)).toBeVisible();
  await expect(profile).toContainText('B.Sc Computer Science');
  await expect(profile).toContainText('2nd year');
  // Bob's college email is nowhere in the page a classmate is served…
  const html = await page.content();
  expect(html).not.toContain(bob.email);
  expect(html).not.toContain(bob.email.split('@')[0]!);
  // …nor in what the API returns about him.
  for (const path of [`/users/${bob.username}`, `/users/${bob.username}/posts`, `/search?q=${bob.username}&type=users`, '/suggestions/users', `/users/${bob.username}/followers`]) {
    const body = await (await context.request.get(`/api/v1${path}`)).text();
    expect(body, path).not.toContain(bob.email);
    expect(body, path).not.toContain(bob.email.split('@')[0]!);
    expect(body, path).not.toMatch(/"email"|"phone"|passwordHash/);
  }

  // Alice sees her own campus details, and her own email, in Settings only.
  await page.goto('/settings');
  const campus = page.getByRole('heading', { name: 'Your campus' }).locator('xpath=ancestor::div[1]/..');
  await expect(campus).toContainText(COLLEGE.name);
  await expect(campus).toContainText('Computer Science');
  await expect(campus).toContainText('B.Sc Computer Science');
  await expect(campus).toContainText('2nd year');
  await expect(page.getByText(alice.email)).toBeVisible();
});

test('19 hide department, course and year from other students', async () => {
  const seenByBob = async () => (await bobApi.call<{ campus: { college: string; department: string | null; course: string | null; yearOfStudy: number | null } | null }>('get', `/users/${alice.username}`)).campus;
  expect(await seenByBob()).toMatchObject({ college: COLLEGE.name, department: 'Computer Science', course: 'B.Sc Computer Science', yearOfStudy: 2 });

  await page.goto('/settings/privacy');
  const toggle = page.getByRole('switch', { name: /Show my department, course and year/ });
  await expect(toggle).toBeChecked();
  await toggle.click();
  // Enforced by the server: Bob now gets the college and nothing else.
  await expect.poll(async () => (await seenByBob())?.department ?? null).toBeNull();
  expect(await seenByBob()).toEqual({ college: COLLEGE.name, department: null, course: null, batch: null, yearOfStudy: null });

  await toggle.click();
  await expect.poll(async () => (await seenByBob())?.department ?? null).toBe('Computer Science');

  // A wrong year can be corrected from Settings; the college cannot be changed at all.
  await page.goto('/settings');
  await page.getByRole('link', { name: 'Change' }).click();
  await expect(page.getByRole('heading', { name: 'Your academic details' })).toBeVisible();
  await expect(page.getByLabel('Department')).toHaveValue(/.+/);
  await expect(page.getByLabel('College')).toHaveCount(0);
  await page.getByLabel('Year').selectOption({ label: '3rd year' });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect.poll(async () => (await seenByBob())?.yearOfStudy).toBe(3);
  // Put it back: later journeys rely on Alice being in Bob's batch.
  await page.getByRole('link', { name: 'Change' }).click();
  await page.getByLabel('Year').selectOption({ label: '2nd year' });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect.poll(async () => (await seenByBob())?.yearOfStudy).toBe(2);
});

test('20 only campus-beta features are reachable', async () => {
  // The navigation lists what exists, and nothing else.
  await page.goto('/home');
  const nav = page.getByRole('navigation', { name: 'Main' }).first();
  await expect(nav.getByRole('link', { name: 'Settings' })).toBeVisible();
  const hrefs = await nav.getByRole('link').evaluateAll((links) => links.map((link) => link.getAttribute('href')));
  expect(hrefs).toEqual(['/home', '/explore', '/messages', '/notifications', '/bookmarks', `/profile/${alice.username}`, '/settings']);
  // …and every one of them leads to a page that exists.
  for (const href of hrefs) expect((await context.request.get(href!)).status(), href!).toBe(200);
  // No story tray on the campus feed.
  await expect(page.getByRole('button', { name: 'Add to your story' })).toHaveCount(0);

  // Surfaces that belong to a general social network do not answer at their URLs.
  for (const route of ['/reels', '/creator', '/business', '/settings/verification', '/campus-beta', '/communities', '/events']) {
    const response = await page.goto(route);
    expect(response?.status(), route).toBe(404);
    await expect(page.getByRole('heading', { name: 'This page isn’t here' })).toBeVisible();
  }
  errors.length = 0; // the 404s are the point of this step
});

test('21 messaging', async () => {
  await page.goto(`/profile/${bob.username}`);
  await page.getByRole('button', { name: `Message @${bob.username}` }).click();
  await expect(page).toHaveURL(/\/messages\/[0-9a-f-]{36}/);
  const conversationId = page.url().split('/').pop()!;

  const composer = page.getByRole('textbox', { name: 'Message' });
  await composer.fill('Hello Bob, this is a real message');
  await page.getByRole('button', { name: 'Send message' }).click();
  const thread = page.getByRole('log', { name: 'Messages' }).or(page.getByRole('region', { name: 'Conversation' })).first();
  await expect(thread.getByText('Hello Bob, this is a real message')).toBeVisible();

  // Bob does not follow Alice, so her first message reaches him as a request.
  // He accepts it, which is what unlocks the chat.
  const requests = await bobApi.call<{ items: { id: string }[] }>('get', '/conversations?filter=requests');
  expect(requests.items.map((c) => c.id)).toEqual([conversationId]);
  await bobApi.call('post', `/conversations/${conversationId}/accept`);

  // Bob's reply arrives over the WebSocket, without a reload.
  await bobApi.call('post', `/conversations/${conversationId}/messages`, { content: 'Hi Alice — delivered in real time' });
  await expect(thread.getByText('Hi Alice — delivered in real time')).toBeVisible({ timeout: 15_000 });

  // It survives a reload (it was persisted, not just rendered).
  await page.reload();
  await expect(page.getByText('Hello Bob, this is a real message').first()).toBeVisible();
  await expect(page.getByText('Hi Alice — delivered in real time').first()).toBeVisible();
  // And Bob has it on his side, marked as coming from Alice.
  const bobSide = await bobApi.call<{ items: { content: string; sender: { username: string } | null }[] }>('get', `/conversations/${conversationId}/messages`);
  expect(bobSide.items.some((m) => m.content === 'Hello Bob, this is a real message' && m.sender?.username === alice.username)).toBe(true);
});

test('22 notification', async () => {
  const posts = await context.request.get(`/api/v1/users/${alice.username}/posts`);
  const mine = ((await posts.json()) as { data: { items: { id: string; content: string }[] } }).data.items.find((p) => p.content.includes(alicePostText))!;
  const me = ((await (await context.request.get('/api/v1/auth/me')).json()) as { data: { id: string } }).data;
  await bobApi.call('post', `/posts/${mine.id}/like`);
  await bobApi.call('post', `/posts/${mine.id}/comments`, { content: 'Nice first post!' });
  await bobApi.call('post', `/users/${me.id}/follow`);

  await page.goto('/notifications');
  await expect(page.getByRole('heading', { name: 'Notifications', level: 1 })).toBeVisible();
  const list = page.getByRole('main');
  await expect(list.getByText(/liked your post/).first()).toBeVisible({ timeout: 15_000 });
  await expect(list.getByText(/commented on your post/).first()).toBeVisible();
  await expect(list.getByText(/started following you|followed you/).first()).toBeVisible();
  // The mention from Bob's side of the story: Alice mentioned Bob, so Bob has one.
  const bobNotes = await bobApi.call<{ items: { type: string }[] }>('get', '/notifications?filter=mentions');
  expect(bobNotes.items.length).toBeGreaterThan(0);
});

test('23 the server, not the client, decides college, role and verification', async () => {
  // Requests made the way the web app makes them: session cookies plus the CSRF header.
  const csrf = decodeURIComponent((await context.cookies()).find((c) => c.name === 'real_csrf')?.value ?? '');
  const post = (path: string, data: unknown) => context.request.post(`/api/v1${path}`, { data, headers: { 'X-CSRF-Token': csrf } });
  const membership = () => withE2eDatabase((db) => db.collegeMembership.findFirstOrThrow({ where: { user: { email: alice.email } }, select: { role: true, collegeId: true, departmentId: true, courseId: true } }));
  const before = await membership();
  const other = await withE2eDatabase((db) =>
    db.college.findUniqueOrThrow({ where: { slug: OTHER_COLLEGE.slug }, select: { id: true, departments: { select: { id: true, courses: { select: { id: true } } } } } }),
  );

  // Someone with no account, talking to the API directly.
  const anonymous = await page.context().browser()!.newContext();
  const stranger = (path: string, data: unknown) => anonymous.request.post(`${WEB_URL}/api/v1${path}`, { data });

  // Sign-up bodies may not carry a college, a role or a verified flag.
  const mallory = newAccount('mallory');
  for (const extra of [{ collegeId: other.id }, { role: 'COLLEGE_ADMIN' }, { verified: true }, { emailVerifiedAt: new Date().toISOString() }]) {
    const res = await stranger('/auth/signup/start', { email: mallory.email, ...extra });
    expect(res.status(), JSON.stringify(extra)).toBe(400);
  }
  expect(await withE2eDatabase((db) => db.collegeSignup.count({ where: { email: mallory.email } })), 'a refused request sends no code').toBe(0);

  // A real code request, then guesses: the right code is one in a million, and five wrong ones burn it.
  expect((await stranger('/auth/signup/start', { email: mallory.email })).status()).toBe(200);
  const realCode = await signupCode(anonymous.request, mallory.email);
  const guesses = ['000000', '111111', '222222', '333333', '444444', '555555'].filter((guess) => guess !== realCode).slice(0, 5);
  for (const code of guesses) expect((await stranger('/auth/signup/verify', { email: mallory.email, code })).status()).toBe(400);
  expect((await stranger('/auth/signup/verify', { email: mallory.email, code: realCode })).status(), 'the real code after five wrong guesses').toBe(400);
  // Asking again straight away is refused, and says when to come back.
  const tooSoon = await stranger('/auth/signup/start', { email: mallory.email });
  expect(tooSoon.status()).toBe(429);
  expect(Number(tooSoon.headers()['retry-after'])).toBeGreaterThan(0);
  // The code exists in the database only as a hash.
  const stored = await withE2eDatabase((db) => db.collegeSignup.findFirstOrThrow({ where: { email: mallory.email }, select: { codeHash: true } }));
  expect(stored.codeHash).toMatch(/^[0-9a-f]{64}$/);
  expect(JSON.stringify(stored)).not.toContain(realCode);

  // Without a confirmed code there is no token, and without a token there is no account.
  for (const signupToken of ['x'.repeat(43), `${Buffer.from(mallory.email).toString('base64url')}.${'a'.repeat(64)}`]) {
    const res = await stranger('/auth/signup/complete', { signupToken, username: mallory.username, displayName: mallory.displayName, password: mallory.password, acceptTerms: true });
    expect(res.status()).toBe(400);
  }
  expect(await withE2eDatabase((db) => db.user.count({ where: { OR: [{ email: mallory.email }, { username: mallory.username }] } }))).toBe(0);

  // An address that already has an account gets the same answer as a new one (and no code).
  // (Bob signed up moments ago, so first age his sign-up past the resend cooldown.)
  await withE2eDatabase((db) => db.collegeSignup.updateMany({ where: { email: bob.email }, data: { createdAt: new Date(Date.now() - 2 * 3600_000) } }));
  const again = await stranger('/auth/signup/start', { email: bob.email });
  expect(again.status()).toBe(200);
  expect(Object.keys((await again.json()).data).sort()).toEqual(['expiresInSec', 'resendInSec', 'sent']);
  await waitForMail(anonymous.request, bob.email, 'college-signup-existing');

  // The old open sign-up endpoint is gone.
  const legacy = await stranger('/auth/register', { email: 'anyone@gmail.com', username: 'anyone_at_all', displayName: 'Anyone', password: PASSWORD, acceptTerms: true });
  expect(legacy.status()).toBe(404);

  // A new student cannot place themselves in another college's department or course,
  // promote themselves, or pick a year the course does not have.
  const eve = newAccount('eve');
  const e = await ApiSession.register(page.context().browser()!, eve, { onboard: false });
  const eveMembership = () => withE2eDatabase((db) => db.collegeMembership.findFirstOrThrow({ where: { user: { email: eve.email } }, select: { role: true, collegeId: true, departmentId: true, courseId: true, batchId: true, onboardedAt: true } }));
  const fresh = await eveMembership();
  expect(fresh).toMatchObject({ role: 'STUDENT', collegeId: before.collegeId, departmentId: null, onboardedAt: null });
  const mine = { departmentId: before.departmentId!, courseId: before.courseId! };
  const theirs = { departmentId: other.departments[0]!.id, courseId: other.departments[0]!.courses[0]!.id };
  const attempts: [string, Record<string, unknown>][] = [
    ['department and course of another college', { ...theirs, yearOfStudy: 1 }],
    ['course of another college', { departmentId: mine.departmentId, courseId: theirs.courseId, yearOfStudy: 1 }],
    ['department of another college', { departmentId: theirs.departmentId, courseId: mine.courseId, yearOfStudy: 1 }],
    ['a college id in the body', { ...mine, yearOfStudy: 1, collegeId: other.id }],
    ['a role in the body', { ...mine, yearOfStudy: 1, role: 'COLLEGE_ADMIN' }],
    ['a year the course does not have', { ...mine, yearOfStudy: 7 }],
    ['a year of zero', { ...mine, yearOfStudy: 0 }],
    ['ids that are not ids', { departmentId: 'computer-science', courseId: "' OR 1=1 --", yearOfStudy: 1 }],
  ];
  for (const [what, body] of attempts) {
    const refused = await e.session.attempt('post', '/campus/onboarding', body);
    expect(refused.status, what).toBe(400);
    expect(await eveMembership(), `membership after: ${what}`).toEqual(fresh);
  }
  // The catalogue she is offered contains her own college and nothing of the other one.
  const catalogue = JSON.stringify(await e.session.call('get', '/campus/onboarding'));
  expect(catalogue).toContain('Computer Science');
  expect(catalogue).not.toContain(OTHER_COLLEGE.name);
  expect(catalogue).not.toContain(theirs.departmentId);
  // And an honest choice goes through.
  await e.session.call('post', '/campus/onboarding', { ...mine, yearOfStudy: 1 });
  expect(await eveMembership()).toMatchObject({ role: 'STUDENT', collegeId: before.collegeId, departmentId: mine.departmentId, courseId: mine.courseId });
  await e.context.close();

  // Alice, already onboarded, is refused the same tricks just the same.
  for (const body of [{ ...theirs, yearOfStudy: 1 }, { ...mine, yearOfStudy: 1, role: 'COLLEGE_ADMIN' }]) {
    expect((await post('/campus/onboarding', body)).status()).toBe(400);
  }
  expect(await membership(), 'membership after tampering').toEqual(before);
  expect(before.role).toBe('STUDENT');

  // Her email can only ever be another address of her own college.
  const moved = await context.request.put('/api/v1/auth/email', { data: { email: 'alice.elsewhere@gmail.com' }, headers: { 'X-CSRF-Token': csrf } });
  expect(moved.status()).toBe(400);
  expect((await withE2eDatabase((db) => db.user.findFirstOrThrow({ where: { username: alice.username }, select: { email: true } }))).email).toBe(alice.email);

  // Nothing about students is readable without signing in.
  for (const path of [`/users/${bob.username}`, `/users/${bob.username}/posts`, `/posts/${bobPostId}`, '/explore', '/search?q=bob', '/feed/trending', '/hashtags/trending', '/suggestions/users', '/campus/me', '/campus/onboarding']) {
    const res = await anonymous.request.get(`${WEB_URL}/api/v1${path}`);
    expect(res.status(), path).toBe(401);
  }
  await anonymous.close();
  errors.length = 0;
});

test('24 report a post', async () => {
  await page.goto(`/post/${bobPostId}`);
  const card = postCard(`#${TAG}`);
  await card.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: /Report/ }).click();
  const dialog = page.getByRole('dialog', { name: /Report/ });
  const submit = dialog.getByRole('button', { name: /Report|Submit/ }).last();
  await expect(submit).toBeDisabled();
  await dialog.getByRole('radio', { name: 'Spam' }).check();
  await dialog.getByRole('textbox').fill('Reported by the journey test.');
  await submit.click();
  await expect(toast('Thanks. Our moderators will review this.')).toBeVisible();
});

test('25 block a user', async () => {
  await page.goto(`/profile/${carol.username}`);
  const profile = page.getByRole('region', { name: 'Profile' });
  await profile.getByRole('button', { name: 'Profile actions' }).click();
  await page.getByRole('menuitem', { name: 'Block' }).click();
  // Blocking asks for confirmation first.
  const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog', { name: `Block @${carol.username}?` })).first();
  await expect(confirm.getByText('They are not told that you blocked them.', { exact: false })).toBeVisible();
  await confirm.getByRole('button', { name: 'Block', exact: true }).click();
  await expect(toast(`Blocked @${carol.username}.`)).toBeVisible();
  await expect(profile.getByRole('button', { name: 'Unblock' })).toBeVisible();
  // Enforced by the server: Carol can no longer see Alice at all.
  await expect(carolApi.call('get', `/users/${alice.username}`)).rejects.toThrow(/404/);
  await page.goto('/settings/privacy');
  await expect(page.getByRole('heading', { name: 'People you have limited' })).toBeVisible();
});

test('26 admin moderation', async ({ browser }) => {
  // An ordinary member is refused by the server, not merely shown no link.
  await page.goto('/admin');
  await expect(page.getByText('Staff only')).toBeVisible();
  const refused = await context.request.get('/api/v1/admin/overview');
  expect(refused.status()).toBe(403);
  errors.length = 0; // the refused request is the point of this step

  const staff = await browser.newContext();
  const admin = await staff.newPage();
  await login(admin, ADMIN.email, ADMIN.password);
  await admin.goto('/admin/moderation');
  await expect(admin.getByRole('heading', { name: 'Moderation', level: 1 })).toBeVisible();
  // The report Alice filed is in the queue, against Bob's account.
  const row = admin.getByRole('row').filter({ hasText: `@${bob.username}` });
  await expect(row).toContainText('1 report');
  await row.getByRole('button', { name: 'Review' }).click();
  const panel = admin.getByRole('dialog', { name: 'Moderation case' });
  await expect(panel.getByText('Reported by the journey test.')).toBeVisible();
  await expect(panel.getByRole('region', { name: 'Content at the time it was reported' })).toContainText('Bob says hello from the e2e suite');

  // A decision needs a choice of action and a written reason.
  const record = panel.getByRole('button', { name: 'Record decision' });
  await panel.getByRole('button', { name: 'Take this case' }).click();
  await panel.getByRole('radio', { name: 'Breaks the rules' }).click();
  await expect(record).toBeDisabled();
  await panel.getByRole('checkbox', { name: /Remove content/ }).check();
  await panel.getByRole('checkbox', { name: /Warning/ }).check();
  await panel.getByLabel('Reason').fill('Removed by the end-to-end moderation journey.');
  await record.click();
  await expect(admin.locator('[aria-live="polite"]').getByText('Decision recorded.')).toBeVisible();
  await expect(panel.getByRole('region', { name: 'Outcome' })).toContainText('Decided: breaks the rules');
  await expect(panel.getByRole('region', { name: 'Actions taken' })).toContainText(/Remove content|Content removal/i);

  // The action is on the audit trail…
  await admin.goto('/admin/audit');
  await expect(admin.getByRole('heading', { name: 'Audit logs', level: 1 })).toBeVisible();
  await expect(admin.getByRole('main').getByText(/moderation\.case/).first()).toBeVisible();
  await staff.close();

  // …and the post is gone for members.
  await page.goto(`/post/${bobPostId}`);
  await expect(page.getByText(/This post is unavailable|isn’t available|not available/i).first()).toBeVisible();
  errors.length = 0; // the 404 for a removed post is expected
});

test('27 logout', async () => {
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Log out', exact: true }).click();
  await expect(page).toHaveURL(/\/login/);
  // The session is gone: private pages send you back to log in.
  await page.goto('/home');
  await expect(page).toHaveURL(/\/login\?next=%2Fhome/);
  const me = await context.request.get('/api/v1/auth/me');
  expect(me.status()).toBe(401);
});

test('28 session refresh', async () => {
  await login(page, alice.email, alice.password);
  await expect(page).toHaveURL(/\/home/);
  // Drop the short-lived access token, as if it had expired. The refresh
  // token (HttpOnly, scoped to the auth endpoints) silently renews the session.
  const before = (await context.cookies()).find((c) => c.name === 'real_rt')!.value;
  await context.clearCookies({ name: 'real_at' });
  await page.goto('/notifications');
  await expect(page.getByRole('heading', { name: 'Notifications', level: 1 })).toBeVisible();
  await expect(page).toHaveURL(/\/notifications/);
  const cookies = await context.cookies();
  expect(cookies.find((c) => c.name === 'real_at')).toBeTruthy();
  // Rotation: the refresh token itself was replaced.
  expect(cookies.find((c) => c.name === 'real_rt')!.value).not.toBe(before);
  // Tokens are never readable by page scripts.
  for (const name of ['real_at', 'real_rt']) expect(cookies.find((c) => c.name === name)!.httpOnly).toBe(true);
  expect(await page.evaluate(() => document.cookie)).not.toMatch(/real_at|real_rt/);
  errors.length = 0; // the 401 that triggers the refresh is expected
});

test('29 password reset', async () => {
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Log out', exact: true }).click();
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  await page.getByLabel('Email address').fill(alice.email);
  await page.getByRole('button', { name: /Send|Email/ }).click();
  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();

  const mail = await waitForMail(context.request, alice.email, 'reset-password');
  await page.goto(linkPath(mail));
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  await page.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel('Confirm new password').fill(NEW_PASSWORD);
  await page.getByRole('button', { name: /Change|Save|Set|Reset/ }).click();
  await expect(page).toHaveURL(/\/login/);

  // The old password no longer works; the new one does.
  await page.getByLabel('College email').fill(alice.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /Incorrect sign-in details/ })).toBeVisible();
  await page.getByLabel('Password', { exact: true }).fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/home/);
  // The reset link cannot be replayed.
  await page.goto(linkPath(mail));
  await page.getByLabel('New password', { exact: true }).fill('Yet-another-pass-3!');
  await page.getByLabel('Confirm new password').fill('Yet-another-pass-3!');
  await page.getByRole('button', { name: /Change|Save|Set|Reset/ }).click();
  await expect(page.getByRole('alert').first()).toBeVisible();
  errors.length = 0;
});
