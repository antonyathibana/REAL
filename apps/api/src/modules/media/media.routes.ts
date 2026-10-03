import { uploadRules } from '@app/config';
import { toMediaView, uploadKey } from '@app/storage';
import { uploadRequestSchema, type MediaView, type UploadTicket } from '@app/types';
import { enqueueSafely } from '../../core/audit';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';
import { createModuleRouter, idParams } from '../../core/http';
import { getConfig } from '../../core/runtime-config';
import { assertNotRestricted } from '../../core/users';

/**
 * Media uploads never pass through this server:
 *
 *   client -> POST /media/uploads           (we check type, size, quota)
 *          <- signed PUT URL to the private quarantine bucket
 *   client -> PUT bytes straight to object storage
 *   client -> POST /media/:id/complete      (we confirm the object exists)
 *          -> queue -> worker: sniff type, scan, re-encode, thumbnail
 *          -> processed renditions in the media bucket -> CDN
 *
 * The signed URL binds the content type and exact byte length the client
 * declared, so it cannot be used to upload something else.
 */

const { router, route } = createModuleRouter('media', '/media');

/** Uploads a single account may have awaiting completion at once. */
const MAX_PENDING_UPLOADS = 30;

route({
  method: 'post',
  path: '/uploads',
  summary: 'Request a signed URL to upload a file directly to object storage',
  verified: true,
  rateLimit: 'uploadRequest',
  body: uploadRequestSchema,
  status: 201,
  handler: async ({ userId, body }): Promise<UploadTicket> => {
    await assertNotRestricted(userId, body.purpose === 'MESSAGE' ? 'message' : 'post');
    if (body.kind === 'FILE' && !deps.env.features.fileAttachments) {
      // Documents are stored as uploaded (they cannot be re-encoded like a
      // photo), so they are only accepted when a malware scanner checks them.
      throw Errors.featureDisabled('Document attachments are not available yet.');
    }
    if (body.kind === 'VIDEO' && !(await getConfig('uploads.video.enabled'))) {
      throw Errors.unavailable('Video uploads are temporarily unavailable.');
    }
    const pending = await deps.prisma.mediaAsset.count({ where: { ownerId: userId, status: 'PENDING_UPLOAD' } });
    if (pending >= MAX_PENDING_UPLOADS) throw Errors.conflict('You have too many unfinished uploads. Try again in a few minutes.');

    const asset = await deps.prisma.mediaAsset.create({
      data: {
        ownerId: userId,
        kind: body.kind,
        purpose: body.purpose,
        mimeType: body.mimeType,
        sizeBytes: BigInt(body.sizeBytes),
        originalName: body.fileName?.slice(0, 200) ?? null,
        altText: body.altText ?? null,
        uploadKey: 'pending',
      },
      select: { id: true },
    });
    const key = uploadKey(userId, asset.id, body.mimeType);
    await deps.prisma.mediaAsset.update({ where: { id: asset.id }, data: { uploadKey: key } });

    const signed = await deps.storage.presignPut('uploads', key, {
      contentType: body.mimeType,
      contentLength: body.sizeBytes,
      expiresInSec: 15 * 60,
    });
    return {
      mediaId: asset.id,
      upload: { url: signed.url, method: 'PUT', headers: signed.headers },
      expiresAt: signed.expiresAt.toISOString(),
    };
  },
});

route({
  method: 'post',
  path: '/:id/complete',
  summary: 'Confirm an upload finished and queue it for processing',
  params: idParams,
  handler: async ({ userId, params }): Promise<MediaView> => {
    const asset = await deps.prisma.mediaAsset.findFirst({ where: { id: params.id, ownerId: userId, deletedAt: null } });
    if (!asset) throw Errors.notFound('Upload');

    if (asset.status === 'PENDING_UPLOAD') {
      // Trust the object store, not the client: the object must exist and be
      // no larger than what this media kind allows.
      const head = await deps.storage.head('uploads', asset.uploadKey);
      if (!head) throw Errors.conflict('The file has not been uploaded yet.');
      if (head.sizeBytes > uploadRules[asset.kind].maxBytes || head.sizeBytes === 0) {
        await deps.storage.delete('uploads', asset.uploadKey);
        await deps.prisma.mediaAsset.update({ where: { id: asset.id }, data: { status: 'REJECTED', failureReason: 'SIZE_LIMIT' } });
        throw Errors.badRequest('The uploaded file is empty or too large.');
      }
      // Compare-and-set so a double "complete" queues exactly one job.
      const claimed = await deps.prisma.mediaAsset.updateMany({
        where: { id: asset.id, status: 'PENDING_UPLOAD' },
        data: { status: 'UPLOADED', sizeBytes: BigInt(head.sizeBytes) },
      });
      if (claimed.count === 1) {
        enqueueSafely(deps.jobs.enqueue('media', 'process', { mediaId: asset.id }, { jobId: `media:${asset.id}` }), 'media.process');
      }
    }
    const fresh = await deps.prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } });
    return toMediaView(deps.storage, fresh);
  },
});

route({
  method: 'get',
  path: '/:id',
  summary: 'Processing status of one of your uploads',
  params: idParams,
  handler: async ({ userId, params }): Promise<MediaView> => {
    // Scoped to the owner: media ids of other users are a 404 here. Other
    // people's media is only ever reachable through content they can see.
    const asset = await deps.prisma.mediaAsset.findFirst({ where: { id: params.id, ownerId: userId, deletedAt: null } });
    if (!asset) throw Errors.notFound('Upload');
    return toMediaView(deps.storage, asset);
  },
});

route({
  method: 'delete',
  path: '/:id',
  summary: 'Discard an upload that is not attached to anything',
  params: idParams,
  handler: async ({ userId, params }) => {
    const asset = await deps.prisma.mediaAsset.findFirst({
      where: { id: params.id, ownerId: userId, deletedAt: null },
      select: {
        id: true,
        postMedia: { select: { id: true }, take: 1 },
        storyMedia: { select: { id: true }, take: 1 },
        messageMedia: { select: { id: true }, take: 1 },
        avatarOf: { select: { userId: true } },
        coverOf: { select: { userId: true } },
      },
    });
    if (!asset) throw Errors.notFound('Upload');
    const attached = asset.postMedia.length || asset.storyMedia.length || asset.messageMedia.length || asset.avatarOf || asset.coverOf;
    if (attached) throw Errors.conflict('This file is in use. Delete the post or message that uses it instead.');
    await deps.prisma.mediaAsset.update({ where: { id: asset.id }, data: { deletedAt: new Date() } });
    enqueueSafely(deps.jobs.enqueue('media', 'cleanup', { mediaId: asset.id }), 'media.cleanup');
    return { deleted: true };
  },
});

export const mediaRouter = router;
