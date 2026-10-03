import type { MediaKind, MediaStatus, MediaVariantView, MediaView } from '@app/types';
import type { ObjectStorage } from './storage';

/** Shape of `media_assets.variants` as written by the worker. */
export interface StoredVariant {
  key: string;
  width: number | null;
  height: number | null;
  mimeType: string;
  bytes: number;
}
export type StoredVariants = Record<string, StoredVariant>;

/** The subset of a media_assets row needed to build a MediaView. */
export interface MediaRow {
  id: string;
  kind: MediaKind;
  status: MediaStatus;
  mimeType: string;
  bucket: string | null;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  altText: string | null;
  originalName: string | null;
  sizeBytes: bigint | number;
  variants: unknown;
  posterKey: string | null;
}

/** Preferred rendition for general display, then for thumbnails. */
const PRIMARY_ORDER = ['medium', '720p', 'large', '480p', 'original', 'thumb'];
const THUMB_ORDER = ['thumb', 'medium', 'large'];

function pick(variants: StoredVariants, order: string[]): StoredVariant | null {
  for (const name of order) if (variants[name]) return variants[name];
  return null;
}

/**
 * Turn a media row into the public view, resolving object keys to URLs:
 * CDN URLs for the public media bucket, short-lived signed URLs for the
 * private bucket. Unprocessed media yields null URLs — raw uploads are never
 * addressable.
 */
export async function toMediaView(storage: ObjectStorage, row: MediaRow): Promise<MediaView> {
  const variants = (row.variants ?? {}) as StoredVariants;
  const isPrivate = row.bucket !== null && row.bucket === storage.bucketName('private');
  const ready = row.status === 'READY';

  const resolve = async (key: string | null | undefined): Promise<string | null> => {
    if (!key || !ready) return null;
    if (isPrivate) {
      return storage.presignGet('private', key, {
        expiresInSec: 15 * 60,
        downloadName: row.kind === 'FILE' ? (row.originalName ?? undefined) : undefined,
      });
    }
    return storage.publicUrl(key);
  };

  const variantViews: MediaVariantView[] = [];
  for (const [name, v] of Object.entries(variants)) {
    const url = await resolve(v.key);
    if (url) variantViews.push({ name, url, width: v.width, height: v.height });
  }

  const primary = pick(variants, PRIMARY_ORDER);
  const thumb = pick(variants, THUMB_ORDER);
  const posterUrl = await resolve(row.posterKey);

  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    mimeType: row.mimeType,
    url: await resolve(primary?.key),
    thumbUrl: row.kind === 'VIDEO' ? posterUrl : await resolve(thumb?.key),
    posterUrl,
    width: row.width,
    height: row.height,
    durationMs: row.durationMs,
    altText: row.altText,
    originalName: row.originalName,
    sizeBytes: Number(row.sizeBytes),
    variants: variantViews,
  };
}

/** Synchronous public URL for avatar-style media (always in the media bucket). */
export function publicVariantUrl(
  storage: ObjectStorage,
  row: Pick<MediaRow, 'status' | 'variants'> | null | undefined,
  prefer: string[] = ['medium', 'thumb', 'large'],
): string | null {
  if (!row || row.status !== 'READY') return null;
  const variant = pick((row.variants ?? {}) as StoredVariants, prefer);
  return variant ? storage.publicUrl(variant.key) : null;
}
