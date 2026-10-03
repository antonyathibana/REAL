import { expect, test, type Page } from '@playwright/test';

/**
 * What a visitor who is not signed in can see: the entry page, sign-in,
 * sign-up and the legal pages — and nothing about students.
 */

const PUBLIC_ROUTES = ['/', '/login', '/register', '/forgot-password', '/recover', '/verify', '/privacy', '/terms'];
const MEMBER_ROUTES = [
  '/home',
  '/explore',
  '/search',
  '/profile/someone',
  '/post/0199a1b2-0000-7000-8000-000000000001',
  '/hashtag/campus',
  '/messages',
  '/notifications',
  '/bookmarks',
  '/settings',
  '/settings/privacy',
  '/settings/security',
  '/onboarding',
  '/admin',
];

/** The wordmark image that is actually painted (the other theme's variant is `display: none`). */
async function visibleWordmark(page: Page): Promise<{ src: string; width: number; height: number; loaded: boolean }[]> {
  return page.getByAltText('REAL', { exact: true }).evaluateAll((images) =>
    (images as HTMLImageElement[])
      .filter((img) => img.offsetParent !== null)
      .map((img) => ({ src: decodeURIComponent(img.currentSrc), width: img.getBoundingClientRect().width, height: img.getBoundingClientRect().height, loaded: img.complete && img.naturalWidth > 0 })),
  );
}

test('public pages render and missing routes use the 404 page', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  for (const route of PUBLIC_ROUTES) {
    const response = await page.goto(route, { waitUntil: 'domcontentloaded' });
    expect(response?.status(), route).toBe(200);
  }

  const missing = await page.goto('/missing-e2e-route');
  expect(missing?.status()).toBe(404);
  await expect(page.getByText('404')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'This page isn’t here' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Back to REAL' })).toHaveAttribute('href', '/');
  expect(pageErrors).toEqual([]);
});

test('the entry page is the wordmark, one line, two ways in and the legal links — nothing else', async ({ page }) => {
  const problems: string[] = [];
  const apiCalls: string[] = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console: ${message.text()}`);
  });
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/')) apiCalls.push(request.url());
  });

  const response = await page.goto('/', { waitUntil: 'networkidle' });
  expect(response?.status()).toBe(200);
  await expect(page).toHaveTitle(/REAL/);

  const main = page.getByRole('main');
  await expect(main.getByRole('heading')).toHaveCount(1);
  await expect(main.getByRole('heading', { level: 1 })).toHaveText(/Your campus\.\s*Your people\./);
  // The two lines are two lines.
  expect(await main.getByRole('heading', { level: 1 }).evaluate((h) => h.querySelectorAll('br').length)).toBe(1);
  await expect(main.getByRole('link')).toHaveText(['Log in', 'Sign up']);
  await expect(main.getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '/login');
  await expect(main.getByRole('link', { name: 'Sign up' })).toHaveAttribute('href', '/register');
  await expect(main.getByText('Verified college students')).toBeVisible();
  // Reading order: wordmark, line, the two actions, then the reassurance.
  expect((await main.locator('h1, a, p').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim())).toEqual([
    'Your campus. Your people.',
    'Log in',
    'Sign up',
    'Verified college students',
  ]);
  await expect(page.getByRole('navigation', { name: 'Legal' }).getByRole('link')).toHaveText(['Privacy', 'Terms', 'Contact']);
  await expect(page.getByRole('link', { name: 'Contact' })).toHaveAttribute('href', /^mailto:/);

  // Nothing else on the page: no feature lists, previews, statistics or extra navigation.
  expect(await page.locator('section, article, ul, ol, table, video, iframe, form, input').count()).toBe(0);
  // Two actions and three legal links (plus the skip link every page starts with).
  await expect(page.getByRole('link')).toHaveText(['Skip to content', 'Log in', 'Sign up', 'Privacy', 'Terms', 'Contact']);
  expect(await page.getByRole('button').count()).toBe(0);

  // A signed-out visitor costs the API nothing: the page needs no data at all.
  expect(apiCalls).toEqual([]);
  // The server sent the finished page; it does not depend on JavaScript.
  expect(await response!.text()).toContain('Verified college students');
  expect(problems).toEqual([]);
});

test('the entry page still renders, complete, with JavaScript switched off', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  const response = await page.goto('/');
  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Your campus\.\s*Your people\./);
  await expect(page.getByRole('link', { name: 'Log in' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign up' })).toBeVisible();
  await context.close();
});

test('everything about students is behind sign-in', async ({ page }) => {
  for (const route of MEMBER_ROUTES) {
    await page.goto(route);
    await expect(page, route).toHaveURL(/\/login\?next=/);
  }
  // Nothing private is offered to crawlers either.
  const robots = await (await page.request.get('/robots.txt')).text();
  expect(robots).toMatch(/Disallow: \/\n/);
  expect(robots).not.toMatch(/Allow: \/(profile|post|explore|hashtag)/);
  const sitemap = await (await page.request.get('/sitemap.xml')).text();
  expect(sitemap).not.toMatch(/profile|post\/|hashtag|explore/);
});

for (const theme of ['light', 'dark'] as const) {
  test(`the official wordmark is used in the ${theme} theme: ${theme === 'light' ? 'black' : 'white'}`, async ({ page }) => {
    const requested: string[] = [];
    page.on('request', (request) => requested.push(decodeURIComponent(request.url())));
    await page.addInitScript((t) => localStorage.setItem('theme', t), theme);

    for (const route of ['/', '/login', '/register', '/privacy', '/missing-e2e-route']) {
      await page.goto(route, { waitUntil: 'networkidle' });
      expect(await page.locator('html').getAttribute('data-theme'), route).toBe(theme);
      const painted = await visibleWordmark(page);
      // Exactly one wordmark is painted, and it is the right file for the theme.
      expect(painted, route).toHaveLength(1);
      expect(painted[0]!.src, route).toMatch(theme === 'light' ? /\/brand\/real-black-wordmark-\d+\.png$/ : /\/brand\/real-white-wordmark-\d+\.png$/);
      expect(painted[0]!.loaded, `${route}: wordmark image failed to load`).toBe(true);
      // Never stretched or cropped: the supplied artwork is 3:1.
      expect(painted[0]!.width / painted[0]!.height, route).toBeCloseTo(3, 1);
    }

    // Only the variant for this theme is downloaded.
    expect(requested.filter((url) => url.includes(theme === 'light' ? 'real-white-wordmark' : 'real-black-wordmark'))).toEqual([]);
    // The icon file is not part of the product, and no plain-text or drawn logo stands in for the wordmark.
    expect(requested.filter((url) => /real-logo|icon\.svg/.test(url))).toEqual([]);
    await page.goto('/');
    expect(await page.locator('svg').count()).toBe(0);
    await expect(page.getByRole('main').getByText('REAL', { exact: true })).toHaveCount(0);
  });
}

test('the theme follows the device setting, with no flash and no hydration error', async ({ browser }) => {
  for (const scheme of ['light', 'dark'] as const) {
    const context = await browser.newContext({ colorScheme: scheme });
    const page = await context.newPage();
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' || /hydrat/i.test(message.text())) problems.push(message.text());
    });
    await page.goto('/', { waitUntil: 'networkidle' });
    expect(await page.locator('html').getAttribute('data-theme')).toBe(scheme);
    const painted = await visibleWordmark(page);
    expect(painted).toHaveLength(1);
    expect(painted[0]!.src).toContain(scheme === 'light' ? 'real-black-wordmark' : 'real-white-wordmark');
    expect(problems, `${scheme} scheme`).toEqual([]);
    await context.close();
  }
});

test('password visibility and both color themes work', async ({ page }) => {
  await page.goto('/login');
  const password = page.getByLabel('Password', { exact: true });
  await password.fill('example-password');
  await expect(password).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'Show password' }).click();
  await expect(password).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Hide password' }).click();
  await expect(password).toHaveAttribute('type', 'password');

  await page.locator('html').evaluate((html) => { html.dataset.theme = 'dark'; });
  await expect.poll(() => page.locator('body').evaluate((body) => getComputedStyle(body).backgroundColor)).toBe('rgb(17, 16, 14)');
  await page.locator('html').evaluate((html) => { html.dataset.theme = 'light'; });
  await expect.poll(() => page.locator('body').evaluate((body) => getComputedStyle(body).backgroundColor)).toBe('rgb(251, 250, 248)');
});

test('entry, log-in and sign-up fit every supported width', async ({ page }) => {
  for (const width of [320, 375, 390, 430, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const route of ['/', '/login', '/register']) {
      await page.goto(route);
      const dimensions = await page.evaluate(() => ({ viewport: window.innerWidth, content: document.documentElement.scrollWidth }));
      expect(dimensions.content, `${route} at ${width}px`).toBeLessThanOrEqual(dimensions.viewport);
    }
  }
});

test('the entry page is light', async ({ page }) => {
  let bytes = 0;
  const images: string[] = [];
  page.on('response', async (response) => {
    const url = new URL(response.url());
    if (response.request().resourceType() === 'image') images.push(decodeURIComponent(url.href));
    const length = Number(response.headers()['content-length'] ?? 0);
    if (response.request().resourceType() === 'image') bytes += length;
  });
  await page.goto('/', { waitUntil: 'networkidle' });
  // One image: the wordmark, as a small static file. Not the 2172-pixel original
  // (185 KB / 394 KB), and not through the image optimiser.
  expect(images.filter((url) => !url.includes('/icons/'))).toEqual([expect.stringMatching(/\/brand\/real-black-wordmark-480\.png$/)]);
  expect(bytes).toBeLessThan(20_000);
});
