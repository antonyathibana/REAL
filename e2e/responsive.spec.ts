import { expect, test, type Page } from '@playwright/test';
import { ApiSession, login, newAccount, resetSharedState } from './support/helpers';

/**
 * Every main screen at every supported width, from a small phone to a wide
 * desktop: nothing may overflow sideways, no image may be broken, and the
 * console must stay clean.
 */
const WIDTHS = [320, 375, 390, 430, 768, 1024, 1280, 1440];

const member = newAccount('wide');
const friend = newAccount('widefriend');
/** Signed up but not yet onboarded: lands on the onboarding screen. */
const fresher = newAccount('fresher');
let postId: string;
let conversationId: string;

test.beforeAll(async ({ browser }) => {
  await resetSharedState();
  const a = await ApiSession.register(browser, member);
  const b = await ApiSession.register(browser, friend);
  await a.session.call('post', `/users/${b.id}/follow`);
  await b.session.call('post', `/users/${a.id}/follow`);
  // Content chosen to stress the layout: a long unbroken word, a long URL, Indic text, many hashtags.
  const post = await b.session.call<{ id: string }>('post', '/posts', {
    content: `Averyveryveryveryveryveryveryveryveryverylongunbrokenwordthatmustwrap https://example.org/a/very/long/path/that/keeps/going/and/going/and/going?with=query&and=more இன்று மெரினா கடற்கரையில் அருமையான மாலை #responsive #layout #தமிழ் #हिंदी #verylonghashtagthatgoesonandonandon`,
  });
  postId = post.id;
  await b.session.call('post', `/posts/${postId}/comments`, { content: 'Acommentwithaverylongunbrokenwordtoseeifthecommentlayoutcopeswithit and some normal words after it.' });
  await b.session.call('post', '/posts', { content: 'A poll for the layout', poll: { options: ['A fairly long first option to wrap', 'Second'], durationHours: 24 } });
  const conversation = await b.session.call<{ id: string }>('post', '/conversations', { type: 'DIRECT', userIds: [a.id] });
  conversationId = conversation.id;
  await b.session.call('post', `/conversations/${conversationId}/messages`, { content: 'Amessagewithaverylongunbrokenwordtoseeifthebubblewrapscorrectlyonasmallscreen ok?' });
  await a.session.call('post', `/posts/${postId}/bookmark`);
  await a.context.close();
  await b.context.close();
  const f = await ApiSession.register(browser, fresher, { onboard: false });
  await f.context.close();
});

async function check(page: Page, route: string, width: number, problems: string[]): Promise<void> {
  problems.length = 0;
  await page.goto(route, { waitUntil: 'networkidle' });
  const layout = await page.evaluate(() => {
    const viewport = window.innerWidth;
    const offscreen: string[] = [];
    for (const el of document.querySelectorAll('body *')) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.right <= viewport + 1 && rect.left >= -1) continue;
      // Content inside a strip that is MEANT to scroll sideways (tabs, the story
      // tray, wide tables) is fine. A vertical scroller that happens to be wider
      // than its box is not: that is content spilling out.
      let parent = el.parentElement;
      let insideScroller = false;
      while (parent) {
        if (parent.classList.contains('overflow-x-auto') && parent.scrollWidth > parent.clientWidth) {
          insideScroller = true;
          break;
        }
        parent = parent.parentElement;
      }
      if (!insideScroller) offscreen.push(`${el.tagName.toLowerCase()} [${Math.round(rect.left)}..${Math.round(rect.right)}] "${(el.textContent ?? '').trim().slice(0, 40)}"`);
    }
    // Text that is wider than the box it sits in is cut off or spills out,
    // even when the page as a whole does not scroll (e.g. an unbroken word).
    const clipped: string[] = [];
    for (const el of document.querySelectorAll('main p, main span, main a, main li, main h1, main h2')) {
      if (el.children.length > 0 || !(el.textContent ?? '').trim()) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0) continue;
      const box = el.closest('article, li, [role="dialog"], section, main');
      if (!box) continue;
      const outer = box.getBoundingClientRect();
      // Deliberately truncated text, and items in a strip designed to scroll sideways, are exempt.
      if (rect.right > outer.right + 2 && getComputedStyle(el).textOverflow !== 'ellipsis' && !el.closest('.truncate, .line-clamp-2, .line-clamp-6, .sr-only, .overflow-x-auto')) {
        clipped.push(`"${(el.textContent ?? '').trim().slice(0, 40)}" [${Math.round(rect.right)} > ${Math.round(outer.right)}]`);
      }
    }
    return {
      overflow: document.documentElement.scrollWidth - viewport,
      offscreen: [...offscreen, ...clipped].slice(0, 3),
      brokenImages: [...document.images].filter((img) => img.complete && img.naturalWidth === 0 && img.src).map((img) => img.src),
    };
  });
  expect(layout.overflow, `${route} at ${width}px scrolls sideways`).toBeLessThanOrEqual(1);
  expect(layout.offscreen, `${route} at ${width}px has content off screen`).toEqual([]);
  expect(layout.brokenImages, `${route} at ${width}px has broken images`).toEqual([]);
  expect(problems, `${route} at ${width}px logged errors`).toEqual([]);
}

function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) problems.push(`console: ${message.text().slice(0, 200)}`);
  });
  return problems;
}

for (const width of WIDTHS) {
  test(`public screens fit at ${width}px`, async ({ browser }) => {
    const mobile = width < 768;
    const context = await browser.newContext({ viewport: { width, height: mobile ? 780 : 900 }, isMobile: mobile, hasTouch: mobile });
    const page = await context.newPage();
    const problems = watch(page);
    for (const route of ['/', '/login', '/register', '/forgot-password', '/recover', '/privacy', '/terms', '/offline']) {
      await check(page, route, width, problems);
    }
    await context.close();
  });

  test(`onboarding fits at ${width}px`, async ({ browser }) => {
    const mobile = width < 768;
    const context = await browser.newContext({ viewport: { width, height: mobile ? 780 : 900 }, isMobile: mobile, hasTouch: mobile });
    const page = await context.newPage();
    const problems = watch(page);
    await login(page, fresher.email, fresher.password);
    await expect(page).toHaveURL(/\/onboarding/);
    await expect(page.getByLabel('Department')).toBeVisible();
    await check(page, '/onboarding', width, problems);
    await context.close();
  });

  test(`signed-in screens fit at ${width}px`, async ({ browser }) => {
    test.setTimeout(120_000);
    const mobile = width < 768;
    const context = await browser.newContext({ viewport: { width, height: mobile ? 780 : 900 }, isMobile: mobile, hasTouch: mobile });
    const page = await context.newPage();
    const problems = watch(page);
    await login(page, member.email, member.password);
    for (const route of [
      '/home',
      '/explore',
      '/search?q=layout',
      '/notifications',
      '/messages',
      `/messages/${conversationId}`,
      '/bookmarks',
      `/profile/${member.username}`,
      `/profile/${friend.username}`,
      `/post/${postId}`,
      '/settings',
      '/settings/privacy',
      '/settings/security',
      '/hashtag/responsive',
    ]) {
      await check(page, route, width, problems);
    }
    await context.close();
  });
}
