/**
 * Object key layout.
 *
 * Keys embed the owner and the media id, are never derived from user-supplied
 * file names, and never change once written — so every public object can be
 * cached by the CDN forever (`Cache-Control: immutable`).
 */

const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'audio/webm': 'weba',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'application/zip': 'zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
};

export function extensionForMime(mime: string): string {
  return EXT_BY_MIME[mime] ?? 'bin';
}

/** Key of a raw upload in the quarantine bucket. */
export function uploadKey(ownerId: string, mediaId: string, mime: string): string {
  return `raw/${ownerId}/${mediaId}.${extensionForMime(mime)}`;
}

/** Prefix under which all renditions of one media asset live. */
export function mediaPrefix(ownerId: string, mediaId: string): string {
  return `m/${ownerId}/${mediaId}/`;
}

/** Key of one processed rendition. */
export function variantKey(ownerId: string, mediaId: string, variant: string, ext: string): string {
  return `${mediaPrefix(ownerId, mediaId)}${variant}.${ext}`;
}

/** Key of a user's data-export archive in the private bucket. */
export function exportKey(userId: string, exportId: string): string {
  return `exports/${userId}/${exportId}.json.gz`;
}
