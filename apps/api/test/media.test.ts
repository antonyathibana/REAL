import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MediaView, NotificationView, Page, PostView, ProfileView } from '@app/types';
import { mediaToolsAvailable } from '@app/worker';
import { anonymous, deps, eventually, mediaSettled, signedIn, startApp, stopApp, storageAvailable, uploadMedia, type TestContext, stranger } from './support/harness';

const run = promisify(execFile);
let ctx: TestContext;
let ffmpeg = false;
let workDir: string;

beforeAll(async () => {
  ctx = await startApp();
  ffmpeg = await mediaToolsAvailable();
  workDir = await mkdtemp(path.join(tmpdir(), 'real-media-test-'));
});
afterAll(async () => {
  await rm(workDir, { recursive: true, force: true });
  await stopApp();
});

/** A real, decodable photo with EXIF metadata attached. */
async function photo(width = 1600, height = 1200): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 30, g: 120, b: 110 } } })
    .withExif({ IFD0: { Copyright: 'SECRET-EXIF-MARKER', Artist: 'Test Camera Owner' } })
    .jpeg({ quality: 85 })
    .toBuffer();
}

/** A short vertical clip with an audio track, made by ffmpeg's test sources. */
async function clip(seconds = 2): Promise<Buffer> {
  const out = path.join(workDir, `clip-${seconds}-${Date.now()}.mp4`);
  await run('ffmpeg', [
    '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `testsrc=duration=${seconds}:size=540x960:rate=24`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', out,
  ]);
  return readFile(out);
}

describe.runIf(storageAvailable())('image pipeline', () => {
  it('uploads directly to storage, then the worker produces optimised, metadata-free variants', async () => {
    const me = await signedIn(ctx);
    const original = await photo();
    const mediaId = await uploadMedia(me, { kind: 'IMAGE', purpose: 'POST', mimeType: 'image/jpeg', bytes: original, fileName: 'holiday.jpg', altText: 'A teal rectangle' });

    const media = await mediaSettled<MediaView>(me, mediaId);
    expect(media).toMatchObject({ status: 'READY', kind: 'IMAGE', width: 1600, height: 1200, altText: 'A teal rectangle' });
    expect(media.variants.map((v) => v.name).sort()).toEqual(['large', 'medium', 'thumb']);
    expect(media.variants.find((v) => v.name === 'thumb')!.width).toBe(320);
    expect(media.variants.find((v) => v.name === 'medium')!.width).toBe(960);
    // Never upscaled beyond the original.
    expect(media.variants.find((v) => v.name === 'large')!.width).toBe(1600);

    // The published rendition is a re-encoded WebP served from the public bucket…
    const response = await fetch(media.url!);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/webp');
    expect(response.headers.get('cache-control')).toContain('immutable');
    const published = Buffer.from(await response.arrayBuffer());
    expect(published.length).toBeLessThan(original.length);
    // …with the EXIF block (camera owner, location, …) stripped.
    expect(original.includes('SECRET-EXIF-MARKER')).toBe(true);
    expect(published.includes('SECRET-EXIF-MARKER')).toBe(false);
    expect((await sharp(published).metadata()).exif).toBeUndefined();

    // The raw upload is gone from quarantine and was never publicly addressable.
    const row = await deps.prisma.mediaAsset.findUniqueOrThrow({ where: { id: mediaId } });
    expect(await deps.storage.head('uploads', row.uploadKey)).toBeNull();
    expect((await fetch(deps.storage.publicUrl(row.uploadKey))).status).toBeGreaterThanOrEqual(400);
  });

  it('publishes a post only once its media is ready', async () => {
    const me = await signedIn(ctx);
    const mediaId = await uploadMedia(me, { kind: 'IMAGE', purpose: 'POST', mimeType: 'image/jpeg', bytes: await photo(800, 600) });
    const created = (await me.post<PostView>('/posts', { content: 'look at this #photo', mediaIds: [mediaId] })).data;
    expect(created.type).toBe('IMAGE');
    expect(['PROCESSING', 'ACTIVE']).toContain(created.status);

    const published = await eventually(async () => {
      const p = (await (await stranger(ctx)).get<PostView>(`/posts/${created.id}`)).data;
      return p?.status === 'ACTIVE' ? p : null;
    }, 'post to publish');
    expect(published.media).toHaveLength(1);
    expect(published.media[0]).toMatchObject({ status: 'READY', id: mediaId });
    expect(published.media[0]!.url).toMatch(/^http/);
    const tab = (await (await stranger(ctx)).get<Page<PostView>>(`/users/${me.user.username}/posts?tab=media`)).data;
    expect(tab.items.map((p) => p.id)).toEqual([created.id]);

    // Media that is part of a post cannot be discarded from under it.
    expect((await me.delete(`/media/${mediaId}`)).status).toBe(409);
  });

  it('sets an avatar and a cover from uploads made for that purpose', async () => {
    const me = await signedIn(ctx);
    const avatar = await uploadMedia(me, { kind: 'IMAGE', purpose: 'AVATAR', mimeType: 'image/jpeg', bytes: await photo(900, 600) });
    const cover = await uploadMedia(me, { kind: 'IMAGE', purpose: 'COVER', mimeType: 'image/jpeg', bytes: await photo(1500, 500) });
    const avatarMedia = await mediaSettled<MediaView>(me, avatar);
    await mediaSettled(me, cover);
    // Avatars are cropped square.
    for (const v of avatarMedia.variants) expect(v.width).toBe(v.height);

    const profile = (await me.patch<ProfileView>('/users/me/profile', { avatarMediaId: avatar, coverMediaId: cover })).data;
    expect(profile.avatarUrl).toMatch(/^http/);
    expect(profile.coverUrl).toMatch(/^http/);
    expect((await fetch(profile.avatarUrl!)).status).toBe(200);

    // A post image cannot be used as an avatar, nor someone else's upload.
    const postImage = await uploadMedia(me, { kind: 'IMAGE', purpose: 'POST', mimeType: 'image/jpeg', bytes: await photo(400, 400) });
    expect((await me.patch('/users/me/profile', { avatarMediaId: postImage })).status).toBe(400);
    const other = await signedIn(ctx);
    expect((await other.patch('/users/me/profile', { avatarMediaId: avatar })).status).toBe(400);

    expect((await me.patch<ProfileView>('/users/me/profile', { avatarMediaId: null })).data.avatarUrl).toBeNull();
  });

  it('rejects a file whose bytes are not what it claims to be, and never marks it ready', async () => {
    const me = await signedIn(ctx);
    const fake = Buffer.from('<html><script>alert(1)</script></html>'.repeat(40));
    const mediaId = await uploadMedia(me, { kind: 'IMAGE', purpose: 'POST', mimeType: 'image/png', bytes: fake });
    // Posting it races the worker: either the post is refused outright (the
    // file was already rejected) or it is accepted as pending and withdrawn.
    const attempt = await me.post<PostView>('/posts', { mediaIds: [mediaId] });
    expect([201, 400]).toContain(attempt.status);

    const media = await mediaSettled<MediaView>(me, mediaId);
    expect(media.status).toBe('REJECTED');
    expect(media.url).toBeNull();
    expect(media.variants).toEqual([]);

    // Either way no post survives, the counter is right, and the uploader is told why.
    if (attempt.status === 201) {
      await eventually(async () => (await me.get(`/posts/${attempt.data.id}`)).status === 404, 'post to be withdrawn');
    }
    expect((await me.get<Page<PostView>>(`/users/${me.user.username}/posts`)).data.items).toEqual([]);
    await eventually(async () => (await me.get<ProfileView>(`/users/${me.user.username}`)).data.postCount === 0, 'post count to settle');
    expect((await me.post('/posts', { mediaIds: [mediaId] })).status).toBe(400);
    const notice = await eventually(async () => {
      const list = (await me.get<Page<NotificationView>>('/notifications')).data;
      return list.items.find((n) => n.type === 'SYSTEM');
    }, 'failure notification');
    expect(String(notice.data.message)).toMatch(/could not process/i);
  });

  it('rejects a corrupt image', async () => {
    const me = await signedIn(ctx);
    const real = await photo(600, 400);
    const corrupt = Buffer.concat([real.subarray(0, 300), Buffer.alloc(2000, 0x41)]);
    const mediaId = await uploadMedia(me, { kind: 'IMAGE', purpose: 'POST', mimeType: 'image/jpeg', bytes: corrupt });
    expect((await mediaSettled<MediaView>(me, mediaId)).status).not.toBe('READY');
  });

  it('validates type, size and ownership before issuing an upload URL', async () => {
    const me = await signedIn(ctx);
    const base = { kind: 'IMAGE', purpose: 'POST', mimeType: 'image/jpeg', sizeBytes: 1000 };
    expect((await me.post('/media/uploads', { ...base, mimeType: 'image/svg+xml' })).status).toBe(400);
    expect((await me.post('/media/uploads', { ...base, mimeType: 'application/x-msdownload' })).status).toBe(400);
    expect((await me.post('/media/uploads', { ...base, sizeBytes: 16 * 1024 * 1024 })).status).toBe(400);
    expect((await me.post('/media/uploads', { ...base, sizeBytes: 0 })).status).toBe(400);
    expect((await me.post('/media/uploads', { ...base, kind: 'VIDEO', purpose: 'AVATAR', mimeType: 'video/mp4' })).status).toBe(400);
    expect((await me.post('/media/uploads', { ...base, kind: 'FILE', mimeType: 'application/pdf' })).status).toBe(400);
    expect((await anonymous(ctx).post('/media/uploads', base)).status).toBe(401);
    expect((await (await signedIn(ctx, { verified: false })).post('/media/uploads', base)).status).toBe(403);

    // "Complete" before the bytes exist is refused; the signed URL binds the declared size.
    const ticket = (await me.post('/media/uploads', base)).data as { mediaId: string; upload: { url: string; headers: Record<string, string> } };
    expect((await me.post(`/media/${ticket.mediaId}/complete`)).status).toBe(409);
    const tooBig = await fetch(ticket.upload.url, { method: 'PUT', headers: ticket.upload.headers, body: new Uint8Array(5000) });
    expect(tooBig.ok).toBe(false);

    // Another account cannot see, complete, attach or delete this upload.
    const other = await signedIn(ctx);
    expect((await other.get(`/media/${ticket.mediaId}`)).status).toBe(404);
    expect((await other.post(`/media/${ticket.mediaId}/complete`)).status).toBe(404);
    expect((await other.delete(`/media/${ticket.mediaId}`)).status).toBe(404);
    expect((await other.post('/posts', { content: 'stolen', mediaIds: [ticket.mediaId] })).status).toBe(400);

    // The owner can discard it.
    expect((await me.delete(`/media/${ticket.mediaId}`)).data).toEqual({ deleted: true });
    expect((await me.get(`/media/${ticket.mediaId}`)).status).toBe(404);
  });

  it('stores message attachments privately, behind short-lived signed links', async () => {
    const me = await signedIn(ctx);
    const mediaId = await uploadMedia(me, { kind: 'IMAGE', purpose: 'MESSAGE', mimeType: 'image/jpeg', bytes: await photo(640, 480) });
    const media = await mediaSettled<MediaView>(me, mediaId);
    expect(media.status).toBe('READY');
    expect(media.url).toContain('X-Amz-Signature');
    expect((await fetch(media.url!)).status).toBe(200);
    // Without the signature the object is not readable.
    expect((await fetch(media.url!.split('?')[0]!)).status).toBe(403);

    const document = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');
    const fileId = await uploadMedia(me, { kind: 'FILE', purpose: 'MESSAGE', mimeType: 'application/pdf', bytes: document, fileName: 'notes.pdf' });
    const file = await mediaSettled<MediaView>(me, fileId);
    expect(file).toMatchObject({ status: 'READY', originalName: 'notes.pdf' });
    const download = await fetch(file.url!);
    expect(download.headers.get('content-disposition')).toMatch(/attachment/);
  });
});

describe.runIf(storageAvailable())('video pipeline', () => {
  it('transcodes a video, extracts a poster and publishes it as a reel', async (test) => {
    if (!ffmpeg) return test.skip();
    const me = await signedIn(ctx);
    const mediaId = await uploadMedia(me, { kind: 'VIDEO', purpose: 'POST', mimeType: 'video/mp4', bytes: await clip(2) });
    const created = (await me.post<PostView>('/posts', { content: 'first reel #reels', mediaIds: [mediaId], asReel: true, audioTitle: 'Original audio' })).data;
    expect(created.type).toBe('REEL');
    expect(created.status).toBe('PROCESSING');
    // While processing, nobody else can see it and it is not in the reels feed.
    expect((await (await stranger(ctx)).get(`/posts/${created.id}`)).status).toBe(404);

    const media = await mediaSettled<MediaView>(me, mediaId, 120_000);
    expect(media.status).toBe('READY');
    expect(media).toMatchObject({ kind: 'VIDEO', width: 540, height: 960 });
    expect(media.durationMs).toBeGreaterThan(1500);
    expect(media.variants.map((v) => v.name)).toContain('480p');
    expect(media.posterUrl).toMatch(/poster\.webp$/);
    expect((await fetch(media.posterUrl!)).headers.get('content-type')).toBe('image/webp');

    // Streaming-friendly delivery: H.264 MP4 that supports range requests.
    const range = await fetch(media.url!, { headers: { Range: 'bytes=0-1023' } });
    expect(range.status).toBe(206);
    expect(range.headers.get('content-type')).toBe('video/mp4');
    const head = Buffer.from(await (await fetch(media.url!)).arrayBuffer());
    // "moov" before "mdat" = faststart, so playback can begin before the download ends.
    expect(head.indexOf('moov')).toBeGreaterThan(0);
    expect(head.indexOf('moov')).toBeLessThan(head.indexOf('mdat'));

    const published = await eventually(async () => {
      const p = (await (await stranger(ctx)).get<PostView>(`/posts/${created.id}`)).data;
      return p?.status === 'ACTIVE' ? p : null;
    }, 'reel to publish');
    expect(published).toMatchObject({ type: 'REEL', audioTitle: 'Original audio' });

    await deps.redis.del('feed:global:reels', 'feed:global:videos');
    const reels = (await (await stranger(ctx)).get<Page<PostView>>('/reels/feed')).data;
    expect(reels.items.map((p) => p.id)).toContain(created.id);
    expect(reels.items.every((p) => p.type === 'REEL')).toBe(true);
    const explore = (await (await stranger(ctx)).get('/explore')).data as { popularVideos: PostView[] };
    expect(explore.popularVideos.map((p) => p.id)).toContain(created.id);
  }, 180_000);

  it('rejects a video that is too long for a story', async (test) => {
    if (!ffmpeg) return test.skip();
    const me = await signedIn(ctx);
    const out = path.join(workDir, 'long.mp4');
    // 65 s of a tiny, nearly static frame: quick to make, over the 60 s story limit.
    await run('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=teal:s=160x284:r=2:d=65', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out]);
    const mediaId = await uploadMedia(me, { kind: 'VIDEO', purpose: 'STORY', mimeType: 'video/mp4', bytes: await readFile(out) });
    const media = await mediaSettled<MediaView>(me, mediaId, 120_000);
    expect(media.status).toBe('REJECTED');
    const row = await deps.prisma.mediaAsset.findUniqueOrThrow({ where: { id: mediaId } });
    expect(row.failureReason).toBe('DURATION_LIMIT');
  }, 180_000);

  it('can be switched off by staff to shed load', async () => {
    const me = await signedIn(ctx);
    await deps.prisma.systemConfig.create({ data: { key: 'uploads.video.enabled', value: false, description: '' } });
    await deps.redis.del('runtime-config');
    try {
      const res = await me.post('/media/uploads', { kind: 'VIDEO', purpose: 'POST', mimeType: 'video/mp4', sizeBytes: 5000 });
      expect(res.status).toBe(503);
    } finally {
      await deps.prisma.systemConfig.delete({ where: { key: 'uploads.video.enabled' } });
      await deps.redis.del('runtime-config');
    }
  });
});
