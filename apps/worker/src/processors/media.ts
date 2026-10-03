import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, open, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { UnrecoverableError, type Job } from 'bullmq';
import { fileTypeFromFile } from 'file-type';
import sharp from 'sharp';
import { limits, mediaVariants, uploadRules } from '@app/config';
import type { MediaAsset, Prisma } from '@app/database';
import type { JobData } from '@app/jobs';
import { mediaPrefix, variantKey, extensionForMime, type BucketRole, type StoredVariants } from '@app/storage';
import type { WorkerContext } from '../context';
import { scanFile } from '../lib/clamav';
import { MediaToolError, extractPoster, probe, transcode } from '../lib/ffmpeg';

/**
 * Media pipeline: upload -> queue -> validate -> scan -> transcode ->
 * thumbnails -> store optimised renditions -> CDN.
 *
 * Runs here in the worker, never inside an API request. The raw upload sits
 * in a private quarantine bucket; only re-encoded output is ever published,
 * which also strips EXIF / container metadata such as GPS coordinates.
 */

/** A problem with the file itself. Retrying will not help. */
class MediaRejected extends UnrecoverableError {
  constructor(
    public readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = 'MediaRejected';
  }
}

interface Output {
  variants: StoredVariants;
  posterKey: string | null;
  width: number | null;
  height: number | null;
  durationMs: number | null;
}

const targetBucket = (asset: MediaAsset): BucketRole => (asset.purpose === 'MESSAGE' ? 'private' : 'media');

/** Read enough of a file to decide whether it is plausible plain text. */
async function looksLikeText(file: string): Promise<boolean> {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(8192);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const sample = buffer.subarray(0, bytesRead);
    if (sample.includes(0)) return false;
    return !sample.toString('utf8').includes('�');
  } finally {
    await handle.close();
  }
}

/**
 * Identify the file from its bytes and check it against the allow-list for
 * the declared kind. The client's Content-Type is never trusted.
 */
async function sniffMime(file: string, asset: MediaAsset): Promise<string> {
  const allowed = uploadRules[asset.kind].mime as readonly string[];
  const detected = await fileTypeFromFile(file);
  let mime = detected?.mime as string | undefined;

  // Containers that several logical types share.
  if (mime === 'video/webm' && asset.kind === 'AUDIO') mime = 'audio/webm';
  if (mime === 'video/mp4' && asset.kind === 'AUDIO') mime = 'audio/mp4';
  if (mime === 'audio/x-m4a') mime = 'audio/mp4';
  if (mime === 'video/ogg' || mime === 'audio/opus') mime = asset.kind === 'AUDIO' ? 'audio/ogg' : mime;
  if (!mime && asset.kind === 'FILE' && asset.mimeType === 'text/plain' && (await looksLikeText(file))) mime = 'text/plain';
  // Office documents are zip archives; accept them when declared as such.
  if (mime === 'application/zip' && asset.kind === 'FILE' && allowed.includes(asset.mimeType)) mime = asset.mimeType;

  if (!mime || !allowed.includes(mime)) {
    throw new MediaRejected('UNSUPPORTED_TYPE', `file content is ${mime ?? 'unrecognised'}, not an allowed ${asset.kind.toLowerCase()} type`);
  }
  return mime;
}

async function processImage(ctx: WorkerContext, asset: MediaAsset, file: string): Promise<Output> {
  const animated = asset.kind === 'GIF';
  let meta;
  try {
    meta = await sharp(file, { animated, limitInputPixels: 100_000_000 }).metadata();
  } catch (err) {
    throw new MediaRejected('CORRUPT_IMAGE', `image could not be decoded: ${(err as Error).message}`);
  }
  if (!meta.width || !meta.height) throw new MediaRejected('CORRUPT_IMAGE', 'image has no dimensions');

  // EXIF orientations 5–8 mean the stored pixels are rotated 90°.
  const rotated = (meta.orientation ?? 1) >= 5;
  const frameHeight = meta.pageHeight ?? meta.height;
  const width = rotated ? frameHeight : meta.width;
  const height = rotated ? meta.width : frameHeight;

  const presets =
    asset.purpose === 'AVATAR'
      ? mediaVariants.avatar
      : animated
        ? [{ name: 'medium', width: 480 }]
        : mediaVariants.image;
  const bucket = targetBucket(asset);
  const variants: StoredVariants = {};

  let widest = 0;
  for (const preset of presets) {
    // Never upscale. A preset larger than the original is still produced (at
    // the original's width) when that keeps detail the previous rendition
    // lost; it is skipped only when it would duplicate the previous one.
    const targetWidth = Math.min(preset.width, width);
    if (targetWidth <= widest) continue;
    widest = targetWidth;
    // `.rotate()` applies the EXIF orientation; sharp then drops all metadata.
    let image = sharp(file, { animated, limitInputPixels: 100_000_000 }).rotate();
    image =
      asset.purpose === 'AVATAR'
        ? image.resize(targetWidth, targetWidth, { fit: 'cover', position: 'attention' })
        : image.resize({ width: targetWidth, withoutEnlargement: true });
    const { data, info } = await image.webp({ quality: 82, effort: 4 }).toBuffer({ resolveWithObject: true });
    const key = variantKey(asset.ownerId, asset.id, preset.name, 'webp');
    await ctx.storage.put(bucket, key, data, { contentType: 'image/webp', immutable: true });
    variants[preset.name] = {
      key,
      width: info.width,
      height: info.pageHeight ?? info.height,
      mimeType: 'image/webp',
      bytes: data.length,
    };
  }

  if (animated) {
    // A still first frame for places that should not autoplay.
    const { data, info } = await sharp(file, { pages: 1 }).resize({ width: 320, withoutEnlargement: true }).webp({ quality: 80 }).toBuffer({ resolveWithObject: true });
    const key = variantKey(asset.ownerId, asset.id, 'thumb', 'webp');
    await ctx.storage.put(bucket, key, data, { contentType: 'image/webp', immutable: true });
    variants.thumb = { key, width: info.width, height: info.height, mimeType: 'image/webp', bytes: data.length };
  }
  return { variants, posterKey: null, width, height, durationMs: null };
}

/** The duration ceiling depends on where the video is used. */
async function maxVideoSeconds(ctx: WorkerContext, asset: MediaAsset): Promise<number> {
  if (asset.purpose === 'STORY') return limits.story.maxVideoSeconds;
  return uploadRules.VIDEO.maxSeconds;
}

async function processVideo(ctx: WorkerContext, asset: MediaAsset, file: string, workDir: string): Promise<Output> {
  let info;
  try {
    info = await probe(file);
  } catch (err) {
    if (err instanceof MediaToolError && err.missingBinary) throw err;
    throw new MediaRejected('CORRUPT_VIDEO', `video could not be read: ${(err as Error).message}`);
  }
  if (!info.hasVideo || !info.width || !info.height || !info.durationMs) {
    throw new MediaRejected('CORRUPT_VIDEO', 'file has no playable video stream');
  }
  const maxSeconds = await maxVideoSeconds(ctx, asset);
  if (info.durationMs > maxSeconds * 1000) {
    throw new MediaRejected('DURATION_LIMIT', `video is ${Math.round(info.durationMs / 1000)}s; the limit is ${maxSeconds}s`);
  }

  const bucket = targetBucket(asset);
  const variants: StoredVariants = {};
  const shortSide = Math.min(info.width, info.height);

  for (const rendition of mediaVariants.video) {
    // Never upscale; always produce the smallest rendition.
    if (rendition.height > shortSide && Object.keys(variants).length > 0) continue;
    const output = path.join(workDir, `${rendition.name}.mp4`);
    await transcode(file, output, { shortSide: rendition.height, videoBitrateK: rendition.videoBitrateK, hasAudio: info.hasAudio });
    const [meta, size] = await Promise.all([probe(output), stat(output)]);
    const key = variantKey(asset.ownerId, asset.id, rendition.name, 'mp4');
    await ctx.storage.put(bucket, key, createReadStream(output), { contentType: 'video/mp4', immutable: true, contentLength: size.size });
    variants[rendition.name] = { key, width: meta.width, height: meta.height, mimeType: 'video/mp4', bytes: size.size };
  }

  const posterJpeg = path.join(workDir, 'poster.jpg');
  await extractPoster(file, posterJpeg, Math.min(1, info.durationMs / 2000));
  const poster = await sharp(posterJpeg).resize({ width: 720, withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
  const posterKey = variantKey(asset.ownerId, asset.id, 'poster', 'webp');
  await ctx.storage.put(bucket, posterKey, poster, { contentType: 'image/webp', immutable: true });

  return { variants, posterKey, width: info.width, height: info.height, durationMs: info.durationMs };
}

/** Voice notes and documents are stored as-is, privately, after validation and scanning. */
async function storeOriginal(ctx: WorkerContext, asset: MediaAsset, file: string, mime: string): Promise<Output> {
  const size = await stat(file);
  const key = variantKey(asset.ownerId, asset.id, 'original', extensionForMime(mime));
  await ctx.storage.put('private', key, createReadStream(file), {
    contentType: mime,
    contentLength: size.size,
    // Never let a browser render an uploaded document inline on our origin.
    contentDisposition: asset.kind === 'FILE' ? 'attachment' : undefined,
  });
  let durationMs: number | null = null;
  if (asset.kind === 'AUDIO') {
    try {
      durationMs = (await probe(file)).durationMs;
    } catch {
      durationMs = null;
    }
  }
  return {
    variants: { original: { key, width: null, height: null, mimeType: mime, bytes: size.size } },
    posterKey: null,
    width: null,
    height: null,
    durationMs,
  };
}

/**
 * Once an asset is ready, publish anything that was waiting on it: posts and
 * stories created while their media was still processing.
 */
async function publishDependents(ctx: WorkerContext, mediaId: string): Promise<void> {
  const { prisma } = ctx;

  const posts = await prisma.post.findMany({
    where: { status: 'PROCESSING', deletedAt: null, media: { some: { mediaId } } },
    select: {
      id: true,
      authorId: true,
      type: true,
      content: true,
      quotedPost: { select: { authorId: true } },
      media: { select: { media: { select: { status: true, durationMs: true } } } },
      mentions: { select: { userId: true } },
    },
  });
  for (const post of posts) {
    if (!post.media.every((m) => m.media.status === 'READY')) continue;
    // A "reel" that turned out to be long-form is published as a normal video.
    const tooLongForReel = post.type === 'REEL' && (post.media[0]?.media.durationMs ?? 0) > limits.reel.maxSeconds * 1000;
    const published = await prisma.post.updateMany({
      where: { id: post.id, status: 'PROCESSING' },
      data: { status: 'ACTIVE', ...(tooLongForReel ? { type: 'VIDEO', audioTitle: null } : {}) },
    });
    if (published.count !== 1) continue;

    // Notifications that were deferred until the post became visible. The
    // mention list was already filtered for permissions when the post was made.
    const excerpt = post.content.replace(/\s+/g, ' ').trim().slice(0, 120);
    const recipients: { userId: string; type: 'MENTION' | 'QUOTE'; key: string }[] = post.mentions.map((m) => ({
      userId: m.userId,
      type: 'MENTION',
      key: `mention:${post.id}:${m.userId}`,
    }));
    if (post.quotedPost && post.quotedPost.authorId !== post.authorId) {
      recipients.push({ userId: post.quotedPost.authorId, type: 'QUOTE', key: `quote:${post.id}` });
    }
    for (const r of recipients) {
      await prisma.notification.upsert({
        where: { dedupeKey: r.key },
        create: { recipientId: r.userId, actorId: post.authorId, type: r.type, entityType: 'POST', entityId: post.id, data: { excerpt }, dedupeKey: r.key },
        update: {},
      });
      await ctx.redis.del(`notif:unread:${r.userId}`);
      const unreadCount = await prisma.notification.count({ where: { recipientId: r.userId, readAt: null } });
      ctx.emit(r.userId, 'notification:count', { unreadCount });
    }
    ctx.emit(post.authorId, 'post:published', { postId: post.id });
  }

  await prisma.story.updateMany({
    where: { status: 'PROCESSING', deletedAt: null, media: { mediaId, media: { status: 'READY' } } },
    data: { status: 'ACTIVE' },
  });
}

/** A post whose only content was media that failed can never be published. */
async function abandonDependents(ctx: WorkerContext, asset: MediaAsset, reason: string): Promise<void> {
  const { prisma } = ctx;
  const posts = await prisma.post.findMany({
    where: { status: 'PROCESSING', deletedAt: null, media: { some: { mediaId: asset.id } } },
    select: { id: true, authorId: true, content: true, _count: { select: { media: true } } },
  });
  for (const post of posts) {
    await prisma.postMedia.deleteMany({ where: { postId: post.id, mediaId: asset.id } });
    if (post._count.media <= 1 && post.content.trim() === '') {
      await prisma.post.update({ where: { id: post.id }, data: { deletedAt: new Date() } });
      await prisma.userProfile.updateMany({ where: { userId: post.authorId, postCount: { gt: 0 } }, data: { postCount: { decrement: 1 } } });
    } else {
      // The rest of the post can still go out.
      const remaining = await prisma.postMedia.findMany({ where: { postId: post.id }, select: { media: { select: { status: true } } } });
      if (remaining.every((m) => m.media.status === 'READY')) {
        await prisma.post.updateMany({ where: { id: post.id, status: 'PROCESSING' }, data: { status: 'ACTIVE' } });
      }
    }
  }
  await prisma.story.updateMany({ where: { status: 'PROCESSING', media: { mediaId: asset.id } }, data: { deletedAt: new Date() } });
  await prisma.notification.create({
    data: {
      recipientId: asset.ownerId,
      type: 'SYSTEM',
      data: { message: `We could not process a file you uploaded (${reason.toLowerCase().replace(/_/g, ' ')}). Please try a different file.` },
    },
  });
  await ctx.redis.del(`notif:unread:${asset.ownerId}`);
}

async function fail(ctx: WorkerContext, asset: MediaAsset, status: 'FAILED' | 'REJECTED', reason: string): Promise<void> {
  await ctx.prisma.mediaAsset.update({ where: { id: asset.id }, data: { status, failureReason: reason.slice(0, 200) } });
  await ctx.storage.delete('uploads', asset.uploadKey).catch(() => undefined);
  await ctx.storage.deletePrefix(targetBucket(asset), mediaPrefix(asset.ownerId, asset.id)).catch(() => undefined);
  await abandonDependents(ctx, asset, reason);
  ctx.emit(asset.ownerId, 'media:status', { mediaId: asset.id, status });
}

export async function processMedia(ctx: WorkerContext, job: Job<JobData<'media', 'process'>>): Promise<void> {
  const { prisma, storage, logger, env } = ctx;
  const asset = await prisma.mediaAsset.findUnique({ where: { id: job.data.mediaId } });
  if (!asset || asset.deletedAt) return;
  if (asset.status !== 'UPLOADED' && asset.status !== 'PROCESSING') return; // already done

  await prisma.mediaAsset.update({ where: { id: asset.id }, data: { status: 'PROCESSING' } });
  ctx.emit(asset.ownerId, 'media:status', { mediaId: asset.id, status: 'PROCESSING' });

  const workDir = await mkdtemp(path.join(tmpdir(), 'media-'));
  const input = path.join(workDir, 'input');
  try {
    await pipeline(await storage.getStream('uploads', asset.uploadKey), createWriteStream(input));
    const size = (await stat(input)).size;
    if (size === 0 || size > uploadRules[asset.kind].maxBytes) throw new MediaRejected('SIZE_LIMIT', 'file is empty or exceeds the size limit');

    const mime = await sniffMime(input, asset);

    let scanStatus: 'CLEAN' | 'SKIPPED' = 'SKIPPED';
    if (env.CLAMAV_HOST) {
      const verdict = await scanFile(input, { host: env.CLAMAV_HOST, port: env.CLAMAV_PORT });
      if (verdict.status === 'INFECTED') {
        await prisma.mediaAsset.update({ where: { id: asset.id }, data: { scanStatus: 'INFECTED' } });
        logger.warn({ mediaId: asset.id, signature: verdict.signature }, 'malware detected in upload');
        throw new MediaRejected('MALWARE', `malware detected (${verdict.signature})`);
      }
      scanStatus = 'CLEAN';
    }

    let output: Output;
    if (asset.kind === 'IMAGE' || asset.kind === 'GIF') output = await processImage(ctx, asset, input);
    else if (asset.kind === 'VIDEO') output = await processVideo(ctx, asset, input, workDir);
    else output = await storeOriginal(ctx, asset, input, mime);

    await prisma.mediaAsset.update({
      where: { id: asset.id },
      data: {
        status: 'READY',
        scanStatus,
        mimeType: mime,
        sizeBytes: BigInt(size),
        bucket: storage.bucketName(targetBucket(asset)),
        variants: output.variants as unknown as Prisma.InputJsonValue,
        posterKey: output.posterKey,
        width: output.width,
        height: output.height,
        durationMs: output.durationMs,
        failureReason: null,
      },
    });
    // The raw upload has served its purpose; only processed output is kept.
    await storage.delete('uploads', asset.uploadKey).catch(() => undefined);
    ctx.emit(asset.ownerId, 'media:status', { mediaId: asset.id, status: 'READY' });
    await publishDependents(ctx, asset.id);
    logger.info({ mediaId: asset.id, kind: asset.kind, variants: Object.keys(output.variants) }, 'media processed');
  } catch (err) {
    if (err instanceof MediaRejected) {
      logger.info({ mediaId: asset.id, reason: err.reason }, 'media rejected');
      await fail(ctx, asset, 'REJECTED', err.reason);
      throw err;
    }
    const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    if (lastAttempt) await fail(ctx, asset, 'FAILED', err instanceof MediaToolError && err.missingBinary ? 'PROCESSOR_UNAVAILABLE' : 'PROCESSING_ERROR');
    throw err;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

/** Remove every stored object for a media asset that was deleted. */
export async function cleanupMedia(ctx: WorkerContext, job: Job<JobData<'media', 'cleanup'>>): Promise<void> {
  const asset = await ctx.prisma.mediaAsset.findUnique({ where: { id: job.data.mediaId } });
  if (!asset || !asset.deletedAt) return;
  await ctx.storage.delete('uploads', asset.uploadKey).catch(() => undefined);
  const prefix = mediaPrefix(asset.ownerId, asset.id);
  await ctx.storage.deletePrefix('media', prefix);
  await ctx.storage.deletePrefix('private', prefix);
  await ctx.prisma.mediaAsset.delete({ where: { id: asset.id } });
}
