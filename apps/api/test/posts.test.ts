import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { limits } from '@app/config';
import type { BookmarkCollectionView, CommentView, NotificationView, Page, PostView, UserListItem } from '@app/types';
import { anonymous, deps, eventually, follow, signedIn, startApp, stopApp, type Client, type TestContext, stranger } from './support/harness';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await startApp();
});
afterAll(stopApp);

const post = async (client: Client, body: Record<string, unknown>) => client.must<PostView>('post', '/posts', body);

async function notificationOf(client: Client, type: string, actorId: string): Promise<NotificationView> {
  return eventually(async () => {
    const list = (await client.get<Page<NotificationView>>('/notifications')).data;
    return list.items.find((n) => n.type === type && n.actor?.id === actorId);
  }, `${type} notification`);
}

describe('creating posts', () => {
  it('creates a text post, extracts hashtags and sanitises the text', async () => {
    const me = await signedIn(ctx);
    const created = await post(me, { content: '  Monsoon in #Kochi and #चाय time!\u0000  <script>alert(1)</script>  #Kochi  ' });
    expect(created).toMatchObject({ type: 'TEXT', visibility: 'PUBLIC', status: 'ACTIVE', editedAt: null });
    expect(created.author.id).toBe(me.user.id);
    expect(created.hashtags.sort()).toEqual(['kochi', 'चाय'].sort());
    expect(created.content).not.toContain('\u0000');
    // Text is stored as text; the client renders it as text, never as HTML.
    expect(created.content).toContain('<script>');
    expect(created.counts).toMatchObject({ likes: 0, comments: 0, reposts: 0, quotes: 0, bookmarks: 0 });
    expect(created.viewer).toMatchObject({ liked: false, reposted: false, bookmarked: false, isAuthor: true });

    const fetched = (await (await stranger(ctx)).get<PostView>(`/posts/${created.id}`)).data;
    expect(fetched.id).toBe(created.id);
    expect(fetched.viewer.isAuthor).toBe(false);
    expect((await me.get(`/users/${me.user.username}`)).data.postCount).toBe(1);
  });

  it('rejects empty, oversized and unauthenticated posts', async () => {
    const me = await signedIn(ctx);
    expect((await me.post('/posts', { content: '   ' })).status).toBe(400);
    expect((await me.post('/posts', { content: 'x'.repeat(limits.post.maxLength + 1) })).status).toBe(400);
    expect((await me.post('/posts', { content: 'hi', visibility: 'SECRET' })).status).toBe(400);
    expect((await me.post('/posts', { content: 'hi', mediaIds: ['00000000-0000-7000-8000-000000000000'] })).status).toBe(400);
    expect((await anonymous(ctx).post('/posts', { content: 'hello' })).status).toBe(401);
  });

  it('enforces Public / Followers / Only me visibility', async () => {
    const author = await signedIn(ctx);
    const follower = await signedIn(ctx);
    const stranger = await signedIn(ctx);
    await follow(follower, author.user);
    const pub = await post(author, { content: 'for everyone' });
    const fol = await post(author, { content: 'for followers', visibility: 'FOLLOWERS' });
    const own = await post(author, { content: 'for me', visibility: 'ONLY_ME' });

    const seenBy = async (client: Client) => {
      const out: number[] = [];
      for (const p of [pub, fol, own]) out.push((await client.get(`/posts/${p.id}`)).status);
      return out;
    };
    expect(await seenBy(author)).toEqual([200, 200, 200]);
    expect(await seenBy(follower)).toEqual([200, 200, 404]);
    expect(await seenBy(stranger)).toEqual([200, 404, 404]);
    // Signed out, nothing is readable at all: not even the public post.
    expect(await seenBy(anonymous(ctx))).toEqual([401, 401, 401]);

    const profileIds = async (client: Client) => (await client.get<Page<PostView>>(`/users/${author.user.username}/posts`)).data.items.map((p) => p.id);
    expect((await profileIds(author)).sort()).toEqual([pub.id, fol.id, own.id].sort());
    expect((await profileIds(follower)).sort()).toEqual([pub.id, fol.id].sort());
    expect(await profileIds(stranger)).toEqual([pub.id]);

    // Non-public posts cannot be reposted, and stay out of search.
    expect((await follower.post(`/posts/${fol.id}/repost`)).status).toBeGreaterThanOrEqual(400);
    const found = (await stranger.get('/search?q=followers&type=posts')).data as { posts: Page<PostView> };
    expect(found.posts.items.map((p) => p.id)).not.toContain(fol.id);
  });

  it('creates a poll and counts one vote per person', async () => {
    const author = await signedIn(ctx);
    const voter = await signedIn(ctx);
    const created = await post(author, { content: 'Chai or coffee?', poll: { options: ['Chai', 'Coffee'], durationHours: 24 } });
    expect(created.type).toBe('POLL');
    expect(created.poll!.options.map((o) => o.text)).toEqual(['Chai', 'Coffee']);
    const [chai, coffee] = created.poll!.options;

    const voted = (await voter.post<PostView>(`/posts/${created.id}/poll/vote`, { optionId: chai!.id })).data;
    expect(voted.poll).toMatchObject({ totalVotes: 1, votedOptionId: chai!.id });
    expect((await voter.post(`/posts/${created.id}/poll/vote`, { optionId: coffee!.id })).status).toBe(409);
    expect((await voter.post(`/posts/${created.id}/poll/vote`, { optionId: created.id })).status).toBeGreaterThanOrEqual(400);
    expect((await author.post('/posts', { content: 'Bad poll', poll: { options: ['Same', 'same'] } })).status).toBe(400);
  });

  it('quotes a post and shows the quoted post as unavailable once it is deleted', async () => {
    const original = await signedIn(ctx);
    const quoter = await signedIn(ctx);
    const base = await post(original, { content: 'the original thought' });
    const quote = await post(quoter, { content: 'adding my view', quotedPostId: base.id });
    expect(quote.quoted).toMatchObject({ unavailable: false });
    expect((await (await stranger(ctx)).get<PostView>(`/posts/${base.id}`)).data.counts.quotes).toBe(1);
    expect((await (await stranger(ctx)).get<Page<PostView>>(`/posts/${base.id}/quotes`)).data.items.map((p) => p.id)).toEqual([quote.id]);
    await notificationOf(original, 'QUOTE', quoter.user.id);

    await original.must('delete', `/posts/${base.id}`);
    expect((await (await stranger(ctx)).get<PostView>(`/posts/${quote.id}`)).data.quoted).toEqual({ unavailable: true });
  });
});

describe('editing and deleting posts', () => {
  it('lets only the author edit, and marks the post as edited', async () => {
    const author = await signedIn(ctx);
    const other = await signedIn(ctx);
    const created = await post(author, { content: 'first draft #one' });
    expect((await other.patch(`/posts/${created.id}`, { content: 'hijacked' })).status).toBe(404);

    const edited = (await author.patch<PostView>(`/posts/${created.id}`, { content: 'second draft #two', visibility: 'FOLLOWERS' })).data;
    expect(edited).toMatchObject({ content: 'second draft #two', visibility: 'FOLLOWERS', hashtags: ['two'] });
    expect(edited.editedAt).not.toBeNull();
    expect((await other.get(`/posts/${created.id}`)).status).toBe(404);
  });

  it('closes the text edit window but still allows audience changes', async () => {
    const author = await signedIn(ctx);
    const created = await post(author, { content: 'an older post' });
    await deps.prisma.post.update({
      where: { id: created.id },
      data: { createdAt: new Date(Date.now() - (limits.post.editWindowMinutes + 5) * 60_000) },
    });
    expect((await author.patch(`/posts/${created.id}`, { content: 'too late' })).status).toBeGreaterThanOrEqual(400);
    expect((await author.patch<PostView>(`/posts/${created.id}`, { commentsDisabled: true })).data.commentsDisabled).toBe(true);
  });

  it('soft-deletes a post so it disappears everywhere and the counter drops', async () => {
    const author = await signedIn(ctx);
    const other = await signedIn(ctx);
    const created = await post(author, { content: 'short-lived #ephemeral' });
    expect((await other.delete(`/posts/${created.id}`)).status).toBe(404);
    expect((await author.delete(`/posts/${created.id}`)).data).toEqual({ deleted: true });
    expect((await author.get(`/posts/${created.id}`)).status).toBe(404);
    expect((await author.get<Page<PostView>>(`/users/${author.user.username}/posts`)).data.items).toEqual([]);
    expect((await author.get(`/users/${author.user.username}`)).data.postCount).toBe(0);
    // Soft delete: the row is retained for the retention window.
    expect((await deps.prisma.post.findUniqueOrThrow({ where: { id: created.id } })).deletedAt).not.toBeNull();
    expect((await author.delete(`/posts/${created.id}`)).status).toBe(404);
  });
});

describe('engagement', () => {
  it('likes are idempotent, counted exactly once, and notify the author', async () => {
    const author = await signedIn(ctx);
    const fan = await signedIn(ctx);
    const created = await post(author, { content: 'like me' });

    expect((await fan.post(`/posts/${created.id}/like`)).data).toEqual({ liked: true, likeCount: 1 });
    expect((await fan.get<PostView>(`/posts/${created.id}`)).data.viewer.liked).toBe(true);
    await Promise.all([fan.post(`/posts/${created.id}/like`), fan.post(`/posts/${created.id}/like`)]);
    expect((await fan.get<PostView>(`/posts/${created.id}`)).data.counts.likes).toBe(1);
    expect((await deps.prisma.post.findUniqueOrThrow({ where: { id: created.id } })).likeCount).toBe(1);

    await notificationOf(author, 'LIKE', fan.user.id);
    const likers = (await (await stranger(ctx)).get<Page<UserListItem>>(`/posts/${created.id}/likes`)).data;
    expect(likers.items.map((u) => u.id)).toEqual([fan.user.id]);

    expect((await fan.delete(`/posts/${created.id}/like`)).data).toEqual({ liked: false, likeCount: 0 });
    expect((await fan.get<PostView>(`/posts/${created.id}`)).data.viewer.liked).toBe(false);
    await fan.delete(`/posts/${created.id}/like`);
    expect((await deps.prisma.post.findUniqueOrThrow({ where: { id: created.id } })).likeCount).toBe(0);

    // Liking your own post does not notify you.
    await author.post(`/posts/${created.id}/like`);
    const mine = (await author.get<Page<NotificationView>>('/notifications')).data.items;
    expect(mine.filter((n) => n.actor?.id === author.user.id)).toEqual([]);
  });

  it('does not create a second notification when a like is repeated', async () => {
    const author = await signedIn(ctx);
    const fan = await signedIn(ctx);
    const created = await post(author, { content: 'like, unlike, like' });
    await fan.post(`/posts/${created.id}/like`);
    await notificationOf(author, 'LIKE', fan.user.id);
    await fan.delete(`/posts/${created.id}/like`);
    await fan.post(`/posts/${created.id}/like`);
    await new Promise((r) => setTimeout(r, 300));
    const likes = (await author.get<Page<NotificationView>>('/notifications')).data.items.filter((n) => n.type === 'LIKE');
    expect(likes).toHaveLength(1);
  });

  it('hides like counts from others when the author asks for it', async () => {
    const author = await signedIn(ctx);
    const fan = await signedIn(ctx);
    const created = await post(author, { content: 'modest post' });
    await fan.post(`/posts/${created.id}/like`);
    await author.patch('/users/me/privacy', { hideLikes: true });
    expect((await fan.get<PostView>(`/posts/${created.id}`)).data.counts.likes).toBeNull();
    expect((await author.get<PostView>(`/posts/${created.id}`)).data.counts.likes).toBe(1);
    expect((await fan.get(`/posts/${created.id}/likes`)).status).toBe(403);
  });

  it('sets, replaces and removes a reaction', async () => {
    const author = await signedIn(ctx);
    const fan = await signedIn(ctx);
    const created = await post(author, { content: 'react to me' });
    expect((await fan.put(`/posts/${created.id}/reaction`, { type: 'CLAP' })).data).toEqual({ reaction: 'CLAP', reactionCount: 1 });
    expect((await fan.put(`/posts/${created.id}/reaction`, { type: 'WOW' })).data).toEqual({ reaction: 'WOW', reactionCount: 1 });
    const replaced = (await fan.get<PostView>(`/posts/${created.id}`)).data;
    expect(replaced.viewer.reaction).toBe('WOW');
    expect(replaced.counts.reactions).toBe(1);
    expect((await fan.put(`/posts/${created.id}/reaction`, { type: 'RAGE' })).status).toBe(400);
    expect((await fan.delete(`/posts/${created.id}/reaction`)).data).toEqual({ reaction: null, reactionCount: 0 });
  });

  it('reposts once, shows up on the reposter’s profile and can be undone', async () => {
    const author = await signedIn(ctx);
    const fan = await signedIn(ctx);
    const created = await post(author, { content: 'worth sharing' });
    expect((await fan.post(`/posts/${created.id}/repost`)).data).toEqual({ reposted: true, repostCount: 1 });
    expect((await fan.get<PostView>(`/posts/${created.id}`)).data.viewer.reposted).toBe(true);
    await fan.post(`/posts/${created.id}/repost`);
    expect((await fan.get<PostView>(`/posts/${created.id}`)).data.counts.reposts).toBe(1);
    await notificationOf(author, 'REPOST', fan.user.id);

    const tab = (await (await stranger(ctx)).get<Page<PostView>>(`/users/${fan.user.username}/posts?tab=reposts`)).data;
    expect(tab.items.map((p) => p.id)).toEqual([created.id]);

    expect((await fan.delete(`/posts/${created.id}/repost`)).data).toEqual({ reposted: false, repostCount: 0 });
    expect((await (await stranger(ctx)).get<Page<PostView>>(`/users/${fan.user.username}/posts?tab=reposts`)).data.items).toEqual([]);
  });

  it('records a share and returns the canonical link', async () => {
    const author = await signedIn(ctx);
    const created = await post(author, { content: 'share me' });
    const shared = (await (await stranger(ctx)).post(`/posts/${created.id}/share`)).data as { url: string };
    expect(shared.url).toBe(`http://localhost:3000/post/${created.id}`);
  });

  it('hides a post from the viewer’s feeds as negative feedback', async () => {
    const author = await signedIn(ctx);
    const viewer = await signedIn(ctx);
    await follow(viewer, author.user);
    const created = await post(author, { content: 'not for this viewer' });
    expect((await viewer.get<Page<PostView>>('/feed/following')).data.items.map((p) => p.id)).toContain(created.id);
    expect((await viewer.post(`/posts/${created.id}/hide`, { reason: 'NOT_INTERESTED' })).data).toEqual({ hidden: true });
    expect((await viewer.get<Page<PostView>>('/feed/following')).data.items.map((p) => p.id)).not.toContain(created.id);
    await viewer.delete(`/posts/${created.id}/hide`);
    expect((await viewer.get<Page<PostView>>('/feed/following')).data.items.map((p) => p.id)).toContain(created.id);
  });
});

describe('mentions', () => {
  it('notifies real mentioned accounts and ignores unknown handles', async () => {
    const author = await signedIn(ctx);
    const friend = await signedIn(ctx);
    await post(author, { content: `chai with @${friend.user.username} and @nobody_real_here today` });
    const n = await notificationOf(friend, 'MENTION', author.user.id);
    expect(n.entityType).toBe('POST');
    const mentions = await deps.prisma.postMention.findMany({ where: { post: { authorId: author.user.id } } });
    expect(mentions.map((m) => m.userId)).toEqual([friend.user.id]);
  });

  it('respects the mention privacy setting and blocks', async () => {
    const author = await signedIn(ctx);
    const quiet = await signedIn(ctx);
    const blocker = await signedIn(ctx);
    await quiet.patch('/users/me/privacy', { mentionPermission: 'NOBODY' });
    await blocker.post(`/users/${author.user.id}/block`);
    await post(author, { content: `hello @${quiet.user.username} and @${blocker.user.username}` });
    await new Promise((r) => setTimeout(r, 400));
    for (const target of [quiet, blocker]) {
      const items = (await target.get<Page<NotificationView>>('/notifications')).data.items;
      expect(items.filter((n) => n.type === 'MENTION')).toEqual([]);
    }
  });
});

describe('comments and replies', () => {
  it('comments, replies one level deep, edits, likes and deletes', async () => {
    const author = await signedIn(ctx);
    const reader = await signedIn(ctx);
    const created = await post(author, { content: 'discuss' });

    const comment = (await reader.post<CommentView>(`/posts/${created.id}/comments`, { content: `nice one @${author.user.username}` })).data;
    expect(comment).toMatchObject({ postId: created.id, parentId: null, replyCount: 0, likeCount: 0 });
    expect(comment.viewer).toMatchObject({ isAuthor: true, canDelete: true });
    await notificationOf(author, 'COMMENT', reader.user.id);

    const reply = (await author.post<CommentView>(`/posts/${created.id}/comments`, { content: 'thank you', parentId: comment.id })).data;
    expect(reply.parentId).toBe(comment.id);
    await notificationOf(reader, 'REPLY', author.user.id);

    // A reply to a reply is flattened onto the top-level comment (max depth 1).
    const nested = (await reader.post<CommentView>(`/posts/${created.id}/comments`, { content: 'and again', parentId: reply.id })).data;
    expect(nested.parentId).toBe(comment.id);

    const top = (await (await stranger(ctx)).get<Page<CommentView>>(`/posts/${created.id}/comments`)).data;
    expect(top.items.map((c) => c.id)).toEqual([comment.id]);
    expect(top.items[0]!.replyCount).toBe(2);
    const replies = (await (await stranger(ctx)).get<Page<CommentView>>(`/comments/${comment.id}/replies`)).data;
    expect(replies.items.map((c) => c.id)).toEqual([reply.id, nested.id]);
    expect((await (await stranger(ctx)).get<PostView>(`/posts/${created.id}`)).data.counts.comments).toBe(3);

    // Edit: author only.
    expect((await author.patch(`/comments/${comment.id}`, { content: 'not mine' })).status).toBe(404);
    const edited = (await reader.patch<CommentView>(`/comments/${comment.id}`, { content: 'nice one, edited' })).data;
    expect(edited.content).toBe('nice one, edited');
    expect(edited.editedAt).not.toBeNull();

    // Like.
    expect((await author.post<CommentView>(`/comments/${comment.id}/like`)).data.likeCount).toBe(1);
    await author.post(`/comments/${comment.id}/like`);
    expect((await author.delete<CommentView>(`/comments/${comment.id}/like`)).data.likeCount).toBe(0);

    // Delete: the comment's author or the post's author; not a third party.
    const third = await signedIn(ctx);
    expect((await third.delete(`/comments/${reply.id}`)).status).toBe(404);
    expect((await author.delete(`/comments/${nested.id}`)).status).toBe(200);
    expect((await (await stranger(ctx)).get<PostView>(`/posts/${created.id}`)).data.counts.comments).toBe(2);
  });

  it('paginates large threads with a cursor', async () => {
    const author = await signedIn(ctx);
    const created = await post(author, { content: 'busy thread' });
    for (let i = 0; i < 7; i += 1) await author.must('post', `/posts/${created.id}/comments`, { content: `comment ${i}` });
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Page<CommentView> = (await (await stranger(ctx)).get<Page<CommentView>>(`/posts/${created.id}/comments?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)).data;
      expect(page.items.length).toBeLessThanOrEqual(3);
      seen.push(...page.items.map((c) => c.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
  });

  it('enforces comment restrictions set by the author', async () => {
    const author = await signedIn(ctx);
    const follower = await signedIn(ctx);
    const stranger = await signedIn(ctx);
    await follow(follower, author.user);

    const closed = await post(author, { content: 'no comments please', commentsDisabled: true });
    expect((await stranger.post(`/posts/${closed.id}/comments`, { content: 'hello?' })).status).toBe(403);

    await author.patch('/users/me/privacy', { commentPermission: 'FOLLOWERS' });
    const open = await post(author, { content: 'followers may comment' });
    expect((await stranger.post(`/posts/${open.id}/comments`, { content: 'let me in' })).status).toBe(403);
    expect((await follower.post(`/posts/${open.id}/comments`, { content: 'hello' })).status).toBe(201);
    expect((await author.post(`/posts/${open.id}/comments`, { content: 'my own post' })).status).toBe(201);
  });

  it('rejects empty and oversized comments', async () => {
    const author = await signedIn(ctx);
    const created = await post(author, { content: 'validation' });
    expect((await author.post(`/posts/${created.id}/comments`, { content: '  ' })).status).toBe(400);
    expect((await author.post(`/posts/${created.id}/comments`, { content: 'x'.repeat(limits.comment.maxLength + 1) })).status).toBe(400);
    expect((await author.post('/posts/00000000-0000-7000-8000-000000000000/comments', { content: 'ghost' })).status).toBe(404);
  });
});

describe('bookmarks', () => {
  it('saves, lists, organises into collections and removes', async () => {
    const author = await signedIn(ctx);
    const reader = await signedIn(ctx);
    const one = await post(author, { content: 'save one' });
    const two = await post(author, { content: 'save two' });

    expect((await reader.get<Page<PostView>>('/bookmarks')).data.items).toEqual([]);
    expect((await reader.post(`/posts/${one.id}/bookmark`)).data).toMatchObject({ bookmarked: true });
    expect((await reader.get<PostView>(`/posts/${one.id}`)).data.viewer.bookmarked).toBe(true);
    await reader.post(`/posts/${one.id}/bookmark`);

    const collection = (await reader.post<BookmarkCollectionView>('/bookmarks/collections', { name: 'Recipes' })).data;
    expect((await reader.post('/bookmarks/collections', { name: 'recipes' })).status).toBe(409);
    await reader.must('post', `/posts/${two.id}/bookmark`, { collectionId: collection.id });

    expect((await reader.get<Page<PostView>>('/bookmarks')).data.items.map((p) => p.id)).toEqual([two.id, one.id]);
    expect((await reader.get<Page<PostView>>(`/bookmarks?collectionId=${collection.id}`)).data.items.map((p) => p.id)).toEqual([two.id]);
    expect((await reader.get<BookmarkCollectionView[]>('/bookmarks/collections')).data[0]).toMatchObject({ name: 'Recipes', count: 1 });

    // Bookmarks are private: the author is not told, and nobody else can use the collection.
    expect((await author.get<Page<NotificationView>>('/notifications')).data.items).toEqual([]);
    expect((await author.post(`/posts/${one.id}/bookmark`, { collectionId: collection.id })).status).toBeGreaterThanOrEqual(400);
    expect((await author.delete(`/bookmarks/collections/${collection.id}`)).status).toBe(404);

    expect((await reader.patch<BookmarkCollectionView>(`/bookmarks/collections/${collection.id}`, { name: 'Food' })).data.name).toBe('Food');
    await reader.must('delete', `/bookmarks/collections/${collection.id}`);
    // Deleting a collection keeps its posts saved.
    expect((await reader.get<Page<PostView>>('/bookmarks')).data.items).toHaveLength(2);

    expect((await reader.delete(`/posts/${one.id}/bookmark`)).data).toEqual({ bookmarked: false });
    expect((await reader.get<PostView>(`/posts/${one.id}`)).data.viewer.bookmarked).toBe(false);
    expect((await reader.get<Page<PostView>>('/bookmarks')).data.items.map((p) => p.id)).toEqual([two.id]);

    // A saved post that is later deleted simply drops out of the list.
    await author.must('delete', `/posts/${two.id}`);
    expect((await reader.get<Page<PostView>>('/bookmarks')).data.items).toEqual([]);
  });
});

describe('views', () => {
  it('counts batched impressions through the worker', async () => {
    const author = await signedIn(ctx);
    const viewer = await signedIn(ctx);
    const created = await post(author, { content: 'seen' });
    expect((await viewer.post('/posts/views', { postIds: [created.id] })).data).toEqual({ recorded: true });
    await deps.jobs.enqueue('feed', 'flush-views', {});
    await eventually(async () => (await deps.prisma.post.findUniqueOrThrow({ where: { id: created.id } })).viewCount >= 1, 'view count flush');
  });
});
