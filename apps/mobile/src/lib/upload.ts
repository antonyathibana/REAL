import * as ImagePicker from 'expo-image-picker';
import { uploadRules } from '@app/config/limits';
import type { MediaView, UploadTicket } from '@app/types';
import { ApiError, api } from './api';
import { mediaUrl } from './config';

/**
 * Photos and videos for a post, mirroring apps/web/src/lib/upload.ts:
 *
 *   POST /media/uploads        -> a signed PUT URL (type and size are signed)
 *   PUT  bytes to storage      (in development through Metro's /__storage proxy)
 *   POST /media/:id/complete   -> the worker scans and re-encodes it
 *
 * The server checks the real file again; the checks here only give a clear
 * message before anything is sent.
 */

export interface PickedMedia {
  /** Local key for lists; the picker's uri is unique per selection. */
  key: string;
  uri: string;
  kind: 'IMAGE' | 'VIDEO';
  mimeType: string;
  fileName: string | null;
  width: number;
  height: number;
  durationMs: number | null;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
};

function mimeFor(asset: ImagePicker.ImagePickerAsset): string | null {
  if (asset.mimeType) return asset.mimeType.toLowerCase();
  const ext = (asset.fileName ?? asset.uri).split('?')[0]?.split('.').pop()?.toLowerCase() ?? '';
  return MIME_BY_EXTENSION[ext] ?? null;
}

export class PickError extends Error {}

/** Open the photo library. Returns nothing when the student cancels. */
export async function pickMedia(max: number): Promise<PickedMedia[]> {
  if (max <= 0) return [];
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images', 'videos'],
    allowsMultipleSelection: max > 1,
    selectionLimit: max,
    // Below 1 the picker re-encodes, which also turns iPhone HEIC photos into JPEG.
    quality: 0.85,
    videoMaxDuration: Math.floor(uploadRules.VIDEO.maxSeconds),
  });
  if (result.canceled) return [];

  const picked: PickedMedia[] = [];
  for (const asset of result.assets.slice(0, max)) {
    const kind = asset.type === 'video' ? 'VIDEO' : 'IMAGE';
    const mimeType = mimeFor(asset);
    const allowed = uploadRules[kind].mime as readonly string[];
    if (!mimeType || !allowed.includes(mimeType)) {
      throw new PickError(kind === 'VIDEO' ? 'Use an MP4, MOV or WebM video.' : 'Use a JPEG, PNG or WebP photo.');
    }
    if (asset.fileSize && asset.fileSize > uploadRules[kind].maxBytes) {
      throw new PickError(`That ${kind === 'VIDEO' ? 'video' : 'photo'} is larger than ${Math.round(uploadRules[kind].maxBytes / (1024 * 1024))} MB.`);
    }
    picked.push({
      key: asset.assetId ?? asset.uri,
      uri: asset.uri,
      kind,
      mimeType,
      fileName: asset.fileName ?? null,
      width: asset.width,
      height: asset.height,
      durationMs: asset.duration ?? null,
    });
  }
  return picked;
}

function put(url: string, headers: Record<string, string>, body: Blob, onProgress?: (fraction: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) onProgress(event.loaded / event.total);
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new ApiError(xhr.status, 'UPLOAD_FAILED', 'The upload did not finish. Try again.'));
    xhr.onerror = () => reject(new ApiError(0, 'NETWORK_ERROR', 'The upload was interrupted. Check your connection and try again.'));
    xhr.send(body);
  });
}

/** Upload one picked file and return its media id, ready to attach to a post. */
export async function uploadMedia(item: PickedMedia, onProgress?: (fraction: number) => void): Promise<string> {
  // The signed URL binds the exact byte length, so measure the file itself.
  const blob = await (await fetch(item.uri)).blob();
  const ticket = await api.post<UploadTicket>('/media/uploads', {
    kind: item.kind,
    purpose: 'POST',
    mimeType: item.mimeType,
    sizeBytes: blob.size,
    ...(item.fileName ? { fileName: item.fileName } : {}),
  });
  await put(mediaUrl(ticket.upload.url) ?? ticket.upload.url, ticket.upload.headers, blob, onProgress);
  await api.post<MediaView>(`/media/${ticket.mediaId}/complete`);
  return ticket.mediaId;
}
