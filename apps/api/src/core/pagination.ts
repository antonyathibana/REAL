import type { Page } from '@app/types';
import { Errors } from './errors';

/**
 * Cursor pagination.
 *
 * Cursors are opaque base64url JSON. Two shapes are used:
 *   - keyset `{ t, id }` for chronological lists: stable under concurrent
 *     inserts, and O(log n) at any depth (no OFFSET scans);
 *   - snapshot `{ s, o }` for ranked feeds: an offset into a ranked list that
 *     was computed once and cached, so pages never overlap or reshuffle.
 */

export function encodeCursor(value: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export function decodeCursor<T extends Record<string, unknown>>(cursor: string | undefined): T | null {
  if (!cursor) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as T;
  } catch {
    // fall through
  }
  throw Errors.badRequest('Invalid pagination cursor.');
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Keyset {
  createdAt: Date;
  id: string;
}

export function decodeKeyset(cursor: string | undefined): Keyset | null {
  const raw = decodeCursor<{ t?: unknown; id?: unknown }>(cursor);
  if (!raw) return null;
  const createdAt = typeof raw.t === 'string' ? new Date(raw.t) : null;
  if (!createdAt || Number.isNaN(createdAt.getTime()) || typeof raw.id !== 'string' || !UUID.test(raw.id)) {
    throw Errors.badRequest('Invalid pagination cursor.');
  }
  return { createdAt, id: raw.id };
}

export function encodeKeyset(row: Keyset): string {
  return encodeCursor({ t: row.createdAt.toISOString(), id: row.id });
}

/**
 * Prisma `where` for "rows strictly after the cursor" in (createdAt DESC,
 * id DESC) order. Pair with `orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]`.
 */
export function keysetWhere(cursor: Keyset | null, field = 'createdAt'): Record<string, unknown> {
  if (!cursor) return {};
  return {
    OR: [{ [field]: { lt: cursor.createdAt } }, { [field]: cursor.createdAt, id: { lt: cursor.id } }],
  };
}

export const keysetOrder = [{ createdAt: 'desc' as const }, { id: 'desc' as const }];

/**
 * Build a page from `limit + 1` fetched rows: the extra row only tells us
 * whether another page exists.
 */
export function toPage<Row, Item>(
  rows: Row[],
  limit: number,
  cursorOf: (row: Row) => string,
  map: (row: Row) => Item,
): Page<Item> {
  const hasMore = rows.length > limit;
  const slice = hasMore ? rows.slice(0, limit) : rows;
  return {
    items: slice.map(map),
    nextCursor: hasMore && slice.length > 0 ? cursorOf(slice[slice.length - 1]!) : null,
  };
}

/** Offset cursor for ranked result sets (search). */
export function decodeOffset(cursor: string | undefined, max = 1000): number {
  const raw = decodeCursor<{ o?: unknown }>(cursor);
  if (!raw) return 0;
  if (typeof raw.o !== 'number' || !Number.isInteger(raw.o) || raw.o < 0 || raw.o > max) {
    throw Errors.badRequest('Invalid pagination cursor.');
  }
  return raw.o;
}

export function offsetPage<Item>(items: Item[], offset: number, limit: number, fetched: number): Page<Item> {
  return { items, nextCursor: fetched > limit ? encodeCursor({ o: offset + limit }) : null };
}
