import { uploadRules, type UploadKind } from '@app/config/limits';
import type { MediaPurpose, MediaView, UploadTicket } from '@app/types';
import { ApiError, api } from './api';

/**
 * Direct-to-storage upload.
 *
 *   1. ask the API for a signed URL (it checks type, size and quota);
 *   2. PUT the bytes straight to object storage — never through our servers;
 *   3. tell the API the upload finished, which queues processing;
 *   4. wait until the worker has produced the renditions.
 */

export function kindOf(file: File): UploadKind | null {
  for (const kind of ['IMAGE', 'GIF', 'VIDEO', 'AUDIO', 'FILE'] as const) {
    if ((uploadRules[kind].mime as readonly string[]).includes(file.type)) return kind;
  }
  return null;
}

/** Client-side pre-check so people get an instant, specific message. */
export function validateFile(file: File, allowed: UploadKind[]): { kind: UploadKind } | { error: string } {
  const kind = kindOf(file);
  if (!kind || !allowed.includes(kind)) return { error: `"${file.name}" is not a supported file type.` };
  const max = uploadRules[kind].maxBytes;
  if (file.size > max) return { error: `"${file.name}" is too large (max ${Math.round(max / (1024 * 1024))} MB).` };
  if (file.size === 0) return { error: `"${file.name}" is empty.` };
  return { kind };
}

function putWithProgress(
  ticket: UploadTicket,
  file: File,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(ticket.upload.method, ticket.upload.url);
    for (const [name, value] of Object.entries(ticket.upload.headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(event.loaded / event.total);
    };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new ApiError(xhr.status, 'INTERNAL_ERROR', 'Upload failed. Please try again.')));
    xhr.onerror = () => reject(new ApiError(0, 'NETWORK_ERROR', 'Upload failed. Check your connection and try again.'));
    xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'));
    signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(file);
  });
}

export interface UploadOptions {
  purpose: MediaPurpose;
  kind: UploadKind;
  altText?: string;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

/** Upload a file and return the media record once the upload is confirmed. */
export async function uploadFile(file: File, options: UploadOptions): Promise<MediaView> {
  const ticket = await api.post<UploadTicket>('/media/uploads', {
    kind: options.kind,
    purpose: options.purpose,
    mimeType: file.type,
    sizeBytes: file.size,
    fileName: file.name,
    altText: options.altText,
  });
  await putWithProgress(ticket, file, options.onProgress, options.signal);
  return api.post<MediaView>(`/media/${ticket.mediaId}/complete`);
}

const TERMINAL = new Set(['READY', 'FAILED', 'REJECTED']);

/** Poll until processing finishes (the socket usually gets there first). */
export async function waitForMedia(mediaId: string, timeoutMs = 10 * 60_000, signal?: AbortSignal): Promise<MediaView> {
  const started = Date.now();
  let delay = 700;
  for (;;) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    const media = await api.get<MediaView>(`/media/${mediaId}`);
    if (TERMINAL.has(media.status)) return media;
    if (Date.now() - started > timeoutMs) return media;
    await new Promise((r) => setTimeout(r, delay));
    delay = Math.min(delay * 1.4, 5000);
  }
}
