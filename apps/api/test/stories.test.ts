import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { limits } from '@app/config';
import type { ConversationView, MediaView, MessageView, NotificationView, Page, ProfileView, StoryItemView, StoryTrayEntry, StoryViewerView } from '@app/types';
import { anonymous, deps, eventually, follow, mediaSettled, signedIn, startApp, stopApp, storageAvailable, uploadMedia, type Client, type TestContext } from './support/harness';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await startApp();
});
afterAll(stopApp);

const textStory = (client: Client, text: string, extra: Record<string, unknown> = {}) =>
  client.must<StoryItemView>('post', '/stories', { type: 'TEXT', text, background: 'peacock', visibility: 'FOLLOWERS', ...extra });
const tray = async (client: Client) => (await client.get<StoryTrayEntry[]>('/stories/feed')).data;

describe('stories', () => {
  it('creates a text story that expires after 24 hours and shows in followers’ trays', async () => {
    const author = await signedIn(ctx);
    const follower = await signedIn(ctx);
    const stranger = await signedIn(ctx);
    await follow(follower, author.user);

    const story = await textStory(author, 'Good morning, Kochi ☀️');
    expect(story).toMatchObject({ type: 'TEXT', text: 'Good morning, Kochi ☀️', background: 'peacock', seen: true, viewCount: 0 });
    const lifetime = new Date(story.expiresAt).getTime() - new Date(story.createdAt).getTime();
    expect(Math.round(lifetime / 3600_000)).toBe(limits.story.ttlHours);

    // Author's own tray entry comes first; the follower sees it as unseen; a stranger does not see it.
    expect((await tray(author))[0]).toMatchObject({ author: { id: author.user.id } });
    const followerTray = await tray(follower);
    expect(followerTray).toHaveLength(1);
    expect(followerTray[0]).toMatchObject({ author: { id: author.user.id }, hasUnseen: true });
    expect(followerTray[0]!.stories.map((s) => s.id)).toEqual([story.id]);
    // View counts are for the author only.
    expect(followerTray[0]!.stories[0]!.viewCount).toBeNull();
    expect(await tray(stranger)).toEqual([]);
    expect((await follower.get<ProfileView>(`/users/${author.user.username}`)).data.hasActiveStory).toBe(true);
    expect((await anonymous(ctx).get('/stories/feed')).status).toBe(401);
  });

  it('tracks views once per viewer, with reactions, visible only to the author', async () => {
    const author = await signedIn(ctx);
    const viewer = await signedIn(ctx);
    await follow(viewer, author.user);
    const story = await textStory(author, 'who is watching?');

    expect((await viewer.post(`/stories/${story.id}/view`)).data).toEqual({ seen: true });
    await viewer.post(`/stories/${story.id}/view`);
    await author.post(`/stories/${story.id}/view`); // own views do not count
    expect((await tray(viewer))[0]).toMatchObject({ hasUnseen: false });
    expect((await tray(viewer))[0]!.stories[0]!.seen).toBe(true);

    expect((await viewer.put(`/stories/${story.id}/reaction`, { emoji: '🔥' })).data).toEqual({ emoji: '🔥' });
    expect((await viewer.put(`/stories/${story.id}/reaction`, { emoji: '💩' })).status).toBe(400);
    expect((await tray(viewer))[0]!.stories[0]!.myReaction).toBe('🔥');

    const viewers = (await author.get<Page<StoryViewerView>>(`/stories/${story.id}/viewers`)).data;
    expect(viewers.items).toHaveLength(1);
    expect(viewers.items[0]).toMatchObject({ user: { id: viewer.user.id }, reaction: '🔥' });
    expect((await tray(author))[0]!.stories[0]!.viewCount).toBe(1);
    expect((await viewer.get(`/stories/${story.id}/viewers`)).status).toBe(404);

    const notification = await eventually(async () => {
      const list = (await author.get<Page<NotificationView>>('/notifications')).data;
      return list.items.find((n) => n.type === 'STORY_REACTION' && n.actor?.id === viewer.user.id);
    }, 'story reaction notification');
    expect(notification.data).toMatchObject({ emoji: '🔥' });
  });

  it('delivers a story reply as a direct message linked to the story', async () => {
    const author = await signedIn(ctx);
    const viewer = await signedIn(ctx);
    await follow(viewer, author.user);
    await follow(author, viewer.user);
    const story = await textStory(author, 'reply to me');

    const reply = (await viewer.post(`/stories/${story.id}/reply`, { content: 'love this!' })).data as { conversationId: string; message: MessageView };
    expect(reply.message).toMatchObject({ type: 'STORY_REPLY', content: 'love this!', storyId: story.id });
    const inbox = (await author.get<Page<ConversationView>>('/conversations')).data;
    expect(inbox.items.map((c) => c.id)).toContain(reply.conversationId);
    expect((await author.post(`/stories/${story.id}/reply`, { content: 'talking to myself' })).status).toBe(400);
  });

  it('respects audience: followers-only, public, hidden-from lists, mutes and blocks', async () => {
    const author = await signedIn(ctx);
    const follower = await signedIn(ctx);
    const hiddenFollower = await signedIn(ctx);
    const stranger = await signedIn(ctx);
    await follow(follower, author.user);
    await follow(hiddenFollower, author.user);

    const followersOnly = await textStory(author, 'for followers');
    const everyone = await textStory(author, 'for everyone', { visibility: 'PUBLIC' });

    const idsFor = async (client: Client) => {
      const entry = (await client.get<StoryTrayEntry | null>(`/stories/user/${author.user.username}`)).data;
      return entry ? entry.stories.map((s) => s.id) : [];
    };
    expect(await idsFor(follower)).toEqual([followersOnly.id, everyone.id]);
    expect(await idsFor(stranger)).toEqual([everyone.id]);
    expect((await stranger.post(`/stories/${followersOnly.id}/view`)).status).toBe(404);
    expect((await stranger.post(`/stories/${everyone.id}/view`)).status).toBe(200);

    // Hide stories from one follower.
    expect((await author.put('/stories/hidden-users', { userIds: [hiddenFollower.user.id, author.user.id] })).data).toEqual({ count: 1 });
    expect((await author.get('/stories/hidden-users')).data.map((u: { id: string }) => u.id)).toEqual([hiddenFollower.user.id]);
    expect(await idsFor(hiddenFollower)).toEqual([]);
    expect(await tray(hiddenFollower)).toEqual([]);
    expect((await hiddenFollower.post(`/stories/${everyone.id}/view`)).status).toBe(404);
    await author.put('/stories/hidden-users', { userIds: [] });
    expect(await idsFor(hiddenFollower)).toHaveLength(2);

    // A muted author's stories leave the tray; a blocked viewer cannot open anything.
    await follower.must('post', `/users/${author.user.id}/mute`);
    expect(await tray(follower)).toEqual([]);
    await author.must('post', `/users/${stranger.user.id}/block`);
    expect((await stranger.get(`/stories/user/${author.user.username}`)).status).toBe(404);
    expect((await stranger.post(`/stories/${everyone.id}/view`)).status).toBe(404);
  });

  it('private accounts share stories with approved followers only', async () => {
    const author = await signedIn(ctx, { isPrivate: true });
    const stranger = await signedIn(ctx);
    const story = await textStory(author, 'private public story', { visibility: 'PUBLIC' });
    expect((await stranger.get<StoryTrayEntry | null>(`/stories/user/${author.user.username}`)).data).toBeNull();
    expect((await stranger.post(`/stories/${story.id}/view`)).status).toBe(404);
    expect((await stranger.get<ProfileView>(`/users/${author.user.username}`)).data.hasActiveStory).toBe(false);
  });

  it('expired and deleted stories disappear, and only the author can delete', async () => {
    const author = await signedIn(ctx);
    const follower = await signedIn(ctx);
    await follow(follower, author.user);
    const expiring = await textStory(author, 'about to expire');
    const deleting = await textStory(author, 'about to be deleted');

    expect((await follower.delete(`/stories/${deleting.id}`)).status).toBe(404);
    expect((await author.delete(`/stories/${deleting.id}`)).data).toEqual({ deleted: true });

    await deps.prisma.story.update({ where: { id: expiring.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await tray(follower)).toEqual([]);
    expect((await follower.post(`/stories/${expiring.id}/view`)).status).toBe(404);

    // A day after expiry the maintenance job erases the story for good.
    await deps.prisma.story.update({ where: { id: expiring.id }, data: { expiresAt: new Date(Date.now() - 2 * 86_400_000) } });
    await deps.jobs.enqueue('maintenance', 'expire-stories', {});
    await eventually(async () => (await deps.prisma.story.findUnique({ where: { id: expiring.id } })) === null, 'expired story clean-up');
  });

  it('validates story input', async () => {
    const author = await signedIn(ctx);
    expect((await author.post('/stories', { type: 'TEXT' })).status).toBe(400);
    expect((await author.post('/stories', { type: 'TEXT', text: 'x'.repeat(limits.story.textMaxLength + 1) })).status).toBe(400);
    expect((await author.post('/stories', { type: 'IMAGE' })).status).toBe(400);
    expect((await author.post('/stories', { type: 'TEXT', text: 'hi', background: 'neon' })).status).toBe(400);
    expect((await author.post('/stories', { type: 'TEXT', text: 'hi', visibility: 'ONLY_ME' })).status).toBe(400);
    expect((await author.post('/stories', { type: 'IMAGE', mediaId: '00000000-0000-7000-8000-000000000000' })).status).toBe(400);
  });

  it.runIf(storageAvailable())('publishes an image story once its media is processed', async () => {
    const author = await signedIn(ctx);
    const follower = await signedIn(ctx);
    await follow(follower, author.user);
    const bytes = await sharp({ create: { width: 720, height: 1280, channels: 3, background: { r: 226, g: 87, b: 15 } } }).jpeg().toBuffer();
    const mediaId = await uploadMedia(author, { kind: 'IMAGE', purpose: 'STORY', mimeType: 'image/jpeg', bytes });
    const story = await author.must<StoryItemView>('post', '/stories', { type: 'IMAGE', mediaId, visibility: 'FOLLOWERS' });
    expect(story.type).toBe('IMAGE');
    expect((await mediaSettled<MediaView>(author, mediaId)).status).toBe('READY');

    const entry = await eventually(async () => (await tray(follower))[0], 'image story in the follower tray');
    expect(entry.stories[0]!.media).toMatchObject({ status: 'READY', width: 720, height: 1280 });
    expect((await fetch(entry.stories[0]!.media!.url!)).status).toBe(200);

    // Post media cannot be reused as a story, nor can another person's upload.
    const postMedia = await uploadMedia(author, { kind: 'IMAGE', purpose: 'POST', mimeType: 'image/jpeg', bytes });
    expect((await author.post('/stories', { type: 'IMAGE', mediaId: postMedia })).status).toBe(400);
    expect((await follower.post('/stories', { type: 'IMAGE', mediaId })).status).toBe(400);
  });
});
