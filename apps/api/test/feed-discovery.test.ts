import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { feedConfig } from '@app/config';
import type { ExploreView, HashtagView, Page, PostView, SearchResults, UserListItem } from '@app/types';
import { anonymous, deps, eventually, follow, signedIn, startApp, stopApp, type Client, type TestContext, stranger } from './support/harness';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await startApp();
});
afterAll(stopApp);

const post = (client: Client, body: Record<string, unknown>) => client.must<PostView>('post', '/posts', body);
const ids = (page: Page<PostView>) => page.items.map((p) => p.id);

async function collect(client: Client, path: string, limit = 5, maxPages = 20): Promise<PostView[]> {
  const out: PostView[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < maxPages; i += 1) {
    const sep = path.includes('?') ? '&' : '?';
    const page: Page<PostView> = await client.must('get', `${path}${sep}limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    expect(page.items.length).toBeLessThanOrEqual(limit);
    out.push(...page.items);
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  return out;
}

describe('Following feed', () => {
  it('shows posts and reposts from followed accounts, newest first, with stable cursor pagination', async () => {
    const me = await signedIn(ctx);
    const friend = await signedIn(ctx);
    const reposter = await signedIn(ctx);
    const outsider = await signedIn(ctx);
    await follow(me, friend.user);
    await follow(me, reposter.user);

    const created: string[] = [];
    for (let i = 0; i < 7; i += 1) created.push((await post(friend, { content: `friend post ${i}` })).id);
    const outside = await post(outsider, { content: 'from outside the network' });
    const hidden = await post(friend, { content: 'friend only-me', visibility: 'ONLY_ME' });
    await reposter.must('post', `/posts/${outside.id}/repost`);

    const all = await collect(me, '/feed/following', 3);
    const feedIds = all.map((p) => p.id);
    expect(new Set(feedIds).size).toBe(feedIds.length);
    for (const id of created) expect(feedIds).toContain(id);
    expect(feedIds).not.toContain(hidden.id);

    // The outside post appears only because someone I follow reposted it.
    const viaRepost = all.find((p) => p.id === outside.id);
    expect(viaRepost?.repostedBy?.id).toBe(reposter.user.id);

    // Newest first among the friend's own posts.
    const order = feedIds.filter((id) => created.includes(id));
    expect(order).toEqual([...created].reverse());

    // Unfollowing removes them.
    await me.must('delete', `/users/${friend.user.id}/follow`);
    const after = (await me.get<Page<PostView>>('/feed/following')).data;
    expect(ids(after).some((id) => created.includes(id))).toBe(false);
  });

  it('is empty (not an error) for someone who follows nobody', async () => {
    const lonely = await signedIn(ctx);
    expect((await lonely.get<Page<PostView>>('/feed/following')).data).toEqual({ items: [], nextCursor: null });
    expect((await anonymous(ctx).get('/feed/following')).status).toBe(401);
  });

  it('never returns an unbounded page', async () => {
    const me = await signedIn(ctx);
    expect((await me.get('/feed/following?limit=51')).status).toBe(400);
    expect((await me.get('/feed/following?limit=0')).status).toBe(400);
    expect((await me.get('/feed/following?cursor=not-a-real-cursor')).status).toBeLessThan(500);
  });
});

describe('For You feed', () => {
  it('ranks real posts, excludes what the viewer must not see, and limits one author’s share', async () => {
    const me = await signedIn(ctx);
    const prolific = await signedIn(ctx);
    const friend = await signedIn(ctx);
    const blocked = await signedIn(ctx);
    const muted = await signedIn(ctx);
    const privateAuthor = await signedIn(ctx, { isPrivate: true });
    await follow(me, prolific.user);
    await follow(me, friend.user);
    await follow(me, muted.user);

    const prolificIds: string[] = [];
    for (let i = 0; i < 12; i += 1) prolificIds.push((await post(prolific, { content: `prolific ${i} #chai` })).id);
    const friendIds: string[] = [];
    for (let i = 0; i < 4; i += 1) friendIds.push((await post(friend, { content: `friend ${i} #cricket` })).id);
    const blockedPost = await post(blocked, { content: 'from a blocked account' });
    const mutedPost = await post(muted, { content: 'from a muted account' });
    const privatePost = await post(privateAuthor, { content: 'from a private stranger' });
    const hiddenPost = await post(friend, { content: 'a post I will hide' });
    const myOwn = await post(me, { content: 'my own post' });

    await me.must('post', `/users/${blocked.user.id}/block`);
    await me.must('post', `/users/${muted.user.id}/mute`);
    await me.must('post', `/posts/${hiddenPost.id}/hide`);

    // One ranked snapshot (a single scroll before the feed is exhausted).
    const all = (await me.get<Page<PostView>>('/feed/for-you?limit=50')).data.items;
    const feedIds = all.map((p) => p.id);
    expect(feedIds.length).toBeGreaterThan(0);
    expect(new Set(feedIds).size).toBe(feedIds.length);
    for (const forbidden of [blockedPost.id, mutedPost.id, privatePost.id, hiddenPost.id]) expect(feedIds).not.toContain(forbidden);
    expect(feedIds).not.toContain(myOwn.id);
    for (const id of friendIds) expect(feedIds).toContain(id);

    // Scrolling on never repeats a post and never surfaces a forbidden one;
    // once the diverse snapshot is exhausted the rest of the backlog follows.
    const everything = await collect(me, '/feed/for-you', 10);
    const everyId = everything.map((p) => p.id);
    expect(new Set(everyId).size).toBe(everyId.length);
    for (const forbidden of [blockedPost.id, mutedPost.id, privatePost.id, hiddenPost.id, myOwn.id]) expect(everyId).not.toContain(forbidden);
    for (const id of prolificIds) expect(everyId).toContain(id);

    // Every item is a real, existing post (nothing synthesised).
    const rows = await deps.prisma.post.findMany({ where: { id: { in: feedIds } }, select: { id: true } });
    expect(rows).toHaveLength(feedIds.length);

    // Diversity: one prolific account cannot take over a ranked snapshot, and
    // other authors are interleaved with it rather than pushed to the bottom.
    // (Exact spacing rules are covered by the unit tests in packages/feed.)
    const prolificPositions = all.flatMap((p, i) => (p.author.id === prolific.user.id ? [i] : []));
    expect(prolificPositions.length).toBeLessThanOrEqual(feedConfig.maxPerAuthorPerSnapshot);
    expect(prolificPositions.length).toBeLessThan(prolificIds.length);
    const lastFriend = Math.max(...all.flatMap((p, i) => (p.author.id === friend.user.id ? [i] : [])));
    expect(lastFriend).toBeLessThan(prolificPositions[prolificPositions.length - 1]!);
    for (let i = 1; i < Math.min(all.length, 8); i += 1) {
      expect(all[i]!.author.id === prolific.user.id && all[i - 1]!.author.id === prolific.user.id).toBe(false);
    }
  });

  it('is deterministic for a given state (no random shuffling)', async () => {
    const me = await signedIn(ctx);
    const friend = await signedIn(ctx);
    await follow(me, friend.user);
    for (let i = 0; i < 5; i += 1) await post(friend, { content: `stable ${i}` });
    const a = ids((await me.get<Page<PostView>>('/feed/for-you?limit=20')).data);
    const b = ids((await me.get<Page<PostView>>('/feed/for-you?limit=20')).data);
    expect(a).toEqual(b);
  });

  it('falls back to the Following feed when staff switch ranking off', async () => {
    const me = await signedIn(ctx);
    const friend = await signedIn(ctx);
    await follow(me, friend.user);
    const p = await post(friend, { content: 'kill switch check' });
    await deps.prisma.systemConfig.create({ data: { key: 'feed.forYou.enabled', value: false, description: '' } });
    await deps.redis.del('runtime-config');
    try {
      expect(ids((await me.get<Page<PostView>>('/feed/for-you')).data)).toContain(p.id);
    } finally {
      await deps.prisma.systemConfig.delete({ where: { key: 'feed.forYou.enabled' } });
      await deps.redis.del('runtime-config');
    }
  });
});

describe('Trending and Explore', () => {
  it('ranks public posts by real engagement and is readable signed out', async () => {
    const author = await signedIn(ctx);
    const quiet = await post(author, { content: 'quiet trending candidate' });
    const loud = await post(author, { content: 'loud trending candidate' });
    const followersOnly = await post(author, { content: 'followers-only is never trending', visibility: 'FOLLOWERS' });
    for (let i = 0; i < 4; i += 1) {
      const fan = await signedIn(ctx);
      await fan.must('post', `/posts/${loud.id}/like`);
      await fan.must('post', `/posts/${loud.id}/comments`, { content: `comment ${i}` });
    }
    await deps.jobs.enqueue('feed', 'refresh-trending', {});

    const feed = await eventually(async () => {
      const page = (await (await stranger(ctx)).get<Page<PostView>>('/feed/trending?limit=50')).data;
      return ids(page).includes(loud.id) ? page : null;
    }, 'trending feed to include the engaged post');
    const feedIds = ids(feed);
    expect(feedIds).not.toContain(followersOnly.id);
    if (feedIds.includes(quiet.id)) expect(feedIds.indexOf(loud.id)).toBeLessThan(feedIds.indexOf(quiet.id));
    // Reported counts are the real ones.
    const shown = feed.items.find((p) => p.id === loud.id)!;
    expect(shown.counts).toMatchObject({ likes: 4, comments: 4 });
  });

  it('builds Explore from backend data only', async () => {
    const explore = (await (await stranger(ctx)).get<ExploreView>('/explore')).data;
    expect(Object.keys(explore).sort()).toEqual(['popularVideos', 'suggestedCreators', 'suggestedUsers', 'topics', 'trendingHashtags', 'trendingPosts']);
    for (const tag of explore.trendingHashtags) {
      const row = await deps.prisma.hashtag.findUnique({ where: { tag: tag.tag } });
      expect(row, tag.tag).not.toBeNull();
      expect(tag.postCount).toBe(row!.postCount);
    }
    for (const user of [...explore.suggestedUsers, ...explore.suggestedCreators]) {
      const row = await deps.prisma.userProfile.findUniqueOrThrow({ where: { userId: user.id } });
      expect(user.followersCount).toBe(row.followersCount);
    }
    const me = await signedIn(ctx);
    expect((await me.get('/explore/recommended')).status).toBe(200);
    expect((await (await stranger(ctx)).get('/explore/recommended')).status).toBe(200);
  });
});

describe('hashtags', () => {
  it('normalises, lists posts, can be followed and trends on distinct authors', async () => {
    const a = await signedIn(ctx);
    const b = await signedIn(ctx);
    const first = await post(a, { content: 'Loving the #MonsoonMagic today' });
    const second = await post(b, { content: 'more #monsoonmagic and #MONSOONMAGIC' });

    const tag = (await a.get<HashtagView>('/hashtags/MonsoonMagic')).data;
    expect(tag).toMatchObject({ tag: 'monsoonmagic', postCount: 2, following: false });
    expect(ids((await (await stranger(ctx)).get<Page<PostView>>('/hashtags/monsoonmagic/posts?sort=recent')).data)).toEqual([second.id, first.id]);
    expect((await (await stranger(ctx)).get<Page<PostView>>('/hashtags/%23monsoonmagic/posts')).data.items).toHaveLength(2);

    expect((await a.post('/hashtags/monsoonmagic/follow')).status).toBe(200);
    expect((await a.get<HashtagView>('/hashtags/monsoonmagic')).data.following).toBe(true);
    expect((await a.delete('/hashtags/monsoonmagic/follow')).status).toBe(200);
    expect((await a.get<HashtagView>('/hashtags/monsoonmagic')).data.following).toBe(false);

    // The trending list is cached for a short while; look at a fresh computation.
    await deps.redis.del('hashtags:trending');
    const trending = (await (await stranger(ctx)).get<HashtagView[]>('/hashtags/trending?limit=30')).data;
    const entry = trending.find((t) => t.tag === 'monsoonmagic');
    expect(entry).toMatchObject({ postCount: 2, recentCount: 2 });

    // Deleting a post takes it out of the hashtag.
    await a.must('delete', `/posts/${first.id}`);
    expect((await a.get<HashtagView>('/hashtags/monsoonmagic')).data.postCount).toBe(1);
  });

  it('supports hashtags in Indian scripts', async () => {
    const a = await signedIn(ctx);
    const tags = ['தமிழ்', 'हिंदी', 'తెలుగు', 'ಕನ್ನಡ', 'മലയാളം', 'বাংলা', 'मराठी', 'ગુજરાતી', 'ਪੰਜਾਬੀ', 'ଓଡ଼ିଆ'];
    const created = await post(a, { content: tags.map((t) => `#${t}`).join(' ') });
    expect([...created.hashtags].sort()).toEqual(tags.map((t) => t.normalize('NFC')).sort());
    for (const t of tags) {
      const page = (await (await stranger(ctx)).get<Page<PostView>>(`/hashtags/${encodeURIComponent(t)}/posts`)).data;
      expect(ids(page), t).toContain(created.id);
    }
  });

  it('bounds malformed and excessive hashtag input', async () => {
    const a = await signedIn(ctx);
    const many = Array.from({ length: 40 }, (_, i) => `#tag${i}`).join(' ');
    const res = await a.post<PostView>('/posts', { content: many });
    // Either rejected outright or capped — never 40 hashtags on one post.
    if (res.status === 201) expect(res.data.hashtags.length).toBeLessThanOrEqual(15);
    else expect(res.status).toBeGreaterThanOrEqual(400);

    const long = await post(a, { content: `#${'x'.repeat(200)} and #ok_tag and # and #!!!` });
    expect(long.hashtags.every((t) => t.length <= 60)).toBe(true);
    expect(long.hashtags).toContain('ok_tag');
    expect((await (await stranger(ctx)).get(`/hashtags/${'y'.repeat(300)}`)).status).toBeGreaterThanOrEqual(400);
    expect((await (await stranger(ctx)).get('/hashtags/no_such_tag_anywhere')).status).toBe(404);
  });

  it('a blocked hashtag never trends or appears in search', async () => {
    const a = await signedIn(ctx);
    await post(a, { content: 'spammy #blockedtagtest' });
    await deps.prisma.hashtag.update({ where: { tag: 'blockedtagtest' }, data: { isBlocked: true } });
    await deps.redis.del('hashtags:trending');
    const trending = (await (await stranger(ctx)).get<HashtagView[]>('/hashtags/trending?limit=30')).data;
    expect(trending.map((t) => t.tag)).not.toContain('blockedtagtest');
    const results = (await (await stranger(ctx)).get<SearchResults>('/search?q=blockedtagtest&type=hashtags')).data;
    expect(results.hashtags.items).toEqual([]);
  });
});

describe('search', () => {
  it('finds users by handle, name prefix and with small typos', async () => {
    const target = await signedIn(ctx, { username: 'kavya_writes', displayName: 'Kavya Nair' });
    const me = await signedIn(ctx);
    for (const q of ['kavya_writes', '@kavya_writes', 'kavya', 'Kavya Nair', 'nair', 'kavya_wrtes']) {
      const res = (await me.get<SearchResults>(`/search?q=${encodeURIComponent(q)}&type=users`)).data;
      expect(res.users.items.map((u: UserListItem) => u.id), q).toContain(target.user.id);
    }
    // Search results never carry private contact details.
    const res = await me.get(`/search?q=kavya&type=users`);
    expect(JSON.stringify(res.data)).not.toContain(target.user.email);
  });

  const SAMPLES: [string, string, string][] = [
    ['Tamil', 'இன்று மெரினா கடற்கரையில் அருமையான மாலை', 'கடற்கரையில்'],
    ['Hindi', 'आज का दिन बहुत अच्छा रहा सबको नमस्ते', 'नमस्ते'],
    ['Telugu', 'ఈ రోజు వాతావరణం చాలా బాగుంది', 'వాతావరణం'],
    ['Kannada', 'ಬೆಂಗಳೂರಿನಲ್ಲಿ ಇಂದು ಮಳೆ ಬರುತ್ತಿದೆ', 'ಮಳೆ'],
    ['Malayalam', 'ഇന്ന് കൊച്ചിയിൽ നല്ല മഴയാണ്', 'കൊച്ചിയിൽ'],
    ['Bengali', 'আজ কলকাতায় খুব সুন্দর আবহাওয়া', 'কলকাতায়'],
    ['Marathi', 'आज पुण्यात खूप छान पाऊस पडला', 'पुण्यात'],
    ['Gujarati', 'આજે અમદાવાદમાં સરસ વાતાવરણ છે', 'અમદાવાદમાં'],
    ['Punjabi', 'ਅੱਜ ਅੰਮ੍ਰਿਤਸਰ ਵਿੱਚ ਬਹੁਤ ਵਧੀਆ ਮੌਸਮ ਹੈ', 'ਅੰਮ੍ਰਿਤਸਰ'],
    ['Odia', 'ଆଜି ଭୁବନେଶ୍ୱରରେ ଖୁବ୍ ଭଲ ପାଗ', 'ଭୁବନେଶ୍ୱରରେ'],
    ['English', 'Filter coffee before every meeting is non-negotiable', 'coffee'],
  ];

  it.each(SAMPLES)('finds %s posts and comments by a word in that script', async (_language, text, word) => {
    const author = await signedIn(ctx);
    const created = await post(author, { content: text });
    const host = await post(author, { content: 'comment host' });
    const comment = await author.must('post', `/posts/${host.id}/comments`, { content: text });

    const posts = (await (await stranger(ctx)).get<SearchResults>(`/search?q=${encodeURIComponent(word)}&type=posts`)).data;
    expect(ids(posts.posts)).toContain(created.id);
    const comments = (await (await stranger(ctx)).get<SearchResults>(`/search?q=${encodeURIComponent(word)}&type=comments`)).data;
    expect(comments.comments.items.map((c) => c.id)).toContain(comment.id);
    // Decomposed (NFD) input finds the same content.
    const nfd = (await (await stranger(ctx)).get<SearchResults>(`/search?q=${encodeURIComponent(word.normalize('NFD'))}&type=posts`)).data;
    expect(ids(nfd.posts)).toContain(created.id);
  });

  it('finds users whose display name is in an Indian script', async () => {
    const target = await signedIn(ctx, { displayName: 'மீரா ராவ்' });
    const res = (await (await stranger(ctx)).get<SearchResults>(`/search?q=${encodeURIComponent('மீரா')}&type=users`)).data;
    expect(res.users.items.map((u) => u.id)).toContain(target.user.id);
  });

  it('returns a mixed preview for type=all and paginates a single type', async () => {
    const author = await signedIn(ctx, { username: 'paginate_me' });
    for (let i = 0; i < 7; i += 1) await post(author, { content: `paginationword entry ${i} #paginationword` });
    const all = (await (await stranger(ctx)).get<SearchResults>('/search?q=paginationword')).data;
    expect(all.posts.items.length).toBeGreaterThan(0);
    expect(all.hashtags.items.map((h) => h.tag)).toContain('paginationword');

    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const page: SearchResults = (
        await (await stranger(ctx)).get<SearchResults>(`/search?q=paginationword&type=posts&limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
      ).data;
      for (const p of page.posts.items) {
        expect(seen.has(p.id)).toBe(false);
        seen.add(p.id);
      }
      cursor = page.posts.nextCursor;
    } while (cursor);
    expect(seen.size).toBe(7);
  });

  it('handles hostile input safely', async () => {
    const anon = await stranger(ctx);
    for (const q of ["'; DROP TABLE users; --", '%_%', 'a & b | !c', '((((', '<script>', '\\', ':*', '🙂🙂']) {
      const res = await anon.get(`/search?q=${encodeURIComponent(q)}`);
      expect(res.status, q).toBe(200);
    }
    expect((await anon.get('/search?q=')).status).toBe(400);
    expect((await anon.get(`/search?q=${'x'.repeat(101)}`)).status).toBe(400);
    expect(await deps.prisma.user.count()).toBeGreaterThan(0);
  });

  it('leaves out accounts that opted out of discovery and private content', async () => {
    const hidden = await signedIn(ctx, { username: 'hidden_from_search' });
    await hidden.patch('/users/me/privacy', { searchVisible: false });
    const secret = await signedIn(ctx, { isPrivate: true });
    const secretPost = await post(secret, { content: 'privateaccountword only for followers' });
    const anon = await stranger(ctx);
    expect((await anon.get<SearchResults>('/search?q=hidden_from_search&type=users')).data.users.items).toEqual([]);
    expect(ids((await anon.get<SearchResults>('/search?q=privateaccountword&type=posts')).data.posts)).not.toContain(secretPost.id);
    // The owner still finds their own content.
    expect(ids((await secret.get<SearchResults>('/search?q=privateaccountword&type=posts')).data.posts)).toContain(secretPost.id);
  });
});
