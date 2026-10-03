import { z } from 'zod';
import { limits } from '@app/config';
import { isUniqueViolation } from '@app/database';
import { bookmarkSchema, collectionSchema, cursorQuery, idSchema, type BookmarkCollectionView } from '@app/types';
import { track } from '../../core/audit';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';
import { createModuleRouter, idParams } from '../../core/http';
import { decodeKeyset, encodeKeyset, toPage } from '../../core/pagination';
import { hydrateOrdered } from '../posts/post.view';
import { requireVisiblePost } from '../posts/posts.service';

const { router, route } = createModuleRouter('bookmarks');

/** A collection id is only valid if it belongs to the caller. */
async function requireOwnCollection(userId: string, collectionId: string): Promise<void> {
  const found = await deps.prisma.bookmarkCollection.findFirst({ where: { id: collectionId, userId }, select: { id: true } });
  if (!found) throw Errors.notFound('Collection');
}

/**
 * "Recipes" and "recipes" are the same collection to a person. The database
 * constraint is exact-match, so the case-insensitive rule is enforced here.
 */
async function assertNameFree(userId: string, name: string, exceptId?: string): Promise<void> {
  const clash = await deps.prisma.bookmarkCollection.findFirst({
    where: { userId, name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (clash) throw Errors.conflict('You already have a collection with that name.', { name: ['Already used.'] });
}

route({
  method: 'get',
  path: '/bookmarks',
  summary: 'Your saved posts, newest first (optionally one collection)',
  query: cursorQuery.extend({ collectionId: idSchema.optional() }),
  handler: async ({ userId, query }) => {
    if (query.collectionId) await requireOwnCollection(userId, query.collectionId);
    const cursor = decodeKeyset(query.cursor);
    const rows = await deps.prisma.bookmark.findMany({
      where: {
        userId,
        ...(query.collectionId ? { collectionId: query.collectionId } : {}),
        ...(cursor ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      select: { id: true, createdAt: true, postId: true },
    });
    const page = toPage(rows, query.limit, encodeKeyset, (r) => r.postId);
    // Posts that were deleted or are no longer visible to you drop out here.
    return { items: await hydrateOrdered(page.items, userId), nextCursor: page.nextCursor };
  },
});

route({
  method: 'post',
  path: '/posts/:id/bookmark',
  summary: 'Save a post, optionally into a collection',
  params: idParams,
  body: bookmarkSchema,
  handler: async ({ userId, params, body }) => {
    await requireVisiblePost(params.id, userId);
    const collectionId = body.collectionId ?? null;
    if (collectionId) await requireOwnCollection(userId, collectionId);
    const created = await deps.prisma.$transaction(async (tx) => {
      const existing = await tx.bookmark.findUnique({
        where: { userId_postId: { userId, postId: params.id } },
        select: { id: true },
      });
      if (existing) {
        // Saving again just moves it to the chosen collection.
        if (body.collectionId !== undefined) await tx.bookmark.update({ where: { id: existing.id }, data: { collectionId } });
        return false;
      }
      await tx.bookmark.create({ data: { userId, postId: params.id, collectionId } });
      await tx.post.update({ where: { id: params.id }, data: { bookmarkCount: { increment: 1 } } });
      return true;
    });
    if (created) track('bookmark', userId, { postId: params.id });
    return { bookmarked: true, collectionId };
  },
});

route({
  method: 'delete',
  path: '/posts/:id/bookmark',
  summary: 'Remove a saved post',
  params: idParams,
  handler: async ({ userId, params }) => {
    await deps.prisma.$transaction(async (tx) => {
      const removed = await tx.bookmark.deleteMany({ where: { userId, postId: params.id } });
      if (removed.count === 1) {
        await tx.post.updateMany({ where: { id: params.id, bookmarkCount: { gt: 0 } }, data: { bookmarkCount: { decrement: 1 } } });
      }
    });
    return { bookmarked: false };
  },
});

route({
  method: 'get',
  path: '/bookmarks/collections',
  summary: 'Your bookmark collections',
  handler: async ({ userId }): Promise<BookmarkCollectionView[]> => {
    const rows = await deps.prisma.bookmarkCollection.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true, createdAt: true, _count: { select: { bookmarks: true } } },
    });
    return rows.map((r) => ({ id: r.id, name: r.name, count: r._count.bookmarks, createdAt: r.createdAt.toISOString() }));
  },
});

route({
  method: 'post',
  path: '/bookmarks/collections',
  summary: 'Create a bookmark collection',
  body: collectionSchema,
  status: 201,
  handler: async ({ userId, body }): Promise<BookmarkCollectionView> => {
    const count = await deps.prisma.bookmarkCollection.count({ where: { userId } });
    if (count >= limits.bookmarkCollections.max) {
      throw Errors.conflict(`You can have at most ${limits.bookmarkCollections.max} collections.`);
    }
    await assertNameFree(userId, body.name);
    try {
      const created = await deps.prisma.bookmarkCollection.create({
        data: { userId, name: body.name },
        select: { id: true, name: true, createdAt: true },
      });
      return { id: created.id, name: created.name, count: 0, createdAt: created.createdAt.toISOString() };
    } catch (err) {
      if (isUniqueViolation(err)) throw Errors.conflict('You already have a collection with that name.', { name: ['Already used.'] });
      throw err;
    }
  },
});

route({
  method: 'patch',
  path: '/bookmarks/collections/:id',
  summary: 'Rename a bookmark collection',
  params: idParams,
  body: collectionSchema,
  handler: async ({ userId, params, body }) => {
    await requireOwnCollection(userId, params.id);
    await assertNameFree(userId, body.name, params.id);
    try {
      await deps.prisma.bookmarkCollection.update({ where: { id: params.id }, data: { name: body.name } });
    } catch (err) {
      if (isUniqueViolation(err)) throw Errors.conflict('You already have a collection with that name.', { name: ['Already used.'] });
      throw err;
    }
    return { id: params.id, name: body.name };
  },
});

route({
  method: 'delete',
  path: '/bookmarks/collections/:id',
  summary: 'Delete a collection (its posts stay bookmarked)',
  params: z.object({ id: idSchema }),
  handler: async ({ userId, params }) => {
    await requireOwnCollection(userId, params.id);
    await deps.prisma.bookmarkCollection.delete({ where: { id: params.id } });
    return { deleted: true };
  },
});

export const bookmarksRouter = router;
