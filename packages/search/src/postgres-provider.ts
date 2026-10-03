import { Prisma, notBlockedSql, utcNow, visiblePostSql, type PrismaClient } from '@app/database';
import { normalizeHashtag } from '@app/types';
import {
  MAX_SEARCH_OFFSET,
  escapeLike,
  toPrefixTsQuery,
  type SearchDocumentKind,
  type SearchHit,
  type SearchProvider,
  type SearchRequest,
} from './provider';

type Row = { id: string; rank: number };

const toHits = (rows: Row[]): SearchHit[] => rows.map((r) => ({ id: r.id, rank: Number(r.rank) }));
const clampOffset = (offset: number) => Math.min(Math.max(0, offset), MAX_SEARCH_OFFSET);

/**
 * PostgreSQL-backed search.
 *
 *  - Posts / comments: `tsvector` columns (maintained by triggers, GIN
 *    indexed) queried with the language-neutral `simple` configuration, which
 *    suits India's multilingual content better than English stemming.
 *  - Users / hashtags: pg_trgm trigram indexes for prefix and typo-tolerant
 *    matching on handles and names.
 *
 * Visibility (private accounts, blocks, post audience) is applied inside the
 * SQL so pagination is correct and nothing hidden can leak through search.
 */
export class PostgresSearchProvider implements SearchProvider {
  readonly name = 'postgres-fts';

  constructor(private readonly prisma: PrismaClient) {}

  async searchUsers(req: SearchRequest): Promise<SearchHit[]> {
    const term = req.q.normalize('NFKC').toLowerCase().replace(/^@/, '').trim();
    if (!term) return [];
    const tsq = toPrefixTsQuery(term);
    const prefix = `${escapeLike(term)}%`;
    const contains = `%${escapeLike(term)}%`;
    const rows = await this.prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT u.id,
             (
               GREATEST(similarity(u.username, ${term}), similarity(lower(up.display_name), ${term}))
               + CASE WHEN u.username = ${term} THEN 2.0
                      WHEN u.username LIKE ${prefix} THEN 1.0
                      WHEN lower(up.display_name) LIKE ${prefix} THEN 0.8
                      ELSE 0 END
               + CASE WHEN up.is_identity_verified OR up.is_official THEN 0.15 ELSE 0 END
               + LEAST(0.4, ln(1 + up.followers_count) / 30.0)
             )::float8 AS rank
      FROM users u
      JOIN user_profiles up ON up.user_id = u.id
      JOIN user_privacy upv ON upv.user_id = u.id
      WHERE u.status = 'ACTIVE'
        AND u.deleted_at IS NULL
        AND (upv.search_visible OR u.id = ${req.viewerId ?? '00000000-0000-0000-0000-000000000000'}::uuid)
        AND (
          u.username LIKE ${prefix}
          OR u.username % ${term}
          OR up.display_name ILIKE ${contains}
          ${tsq ? Prisma.sql`OR up.search_vector @@ to_tsquery('simple', ${tsq})` : Prisma.empty}
        )
        AND ${notBlockedSql(req.viewerId, Prisma.sql`u.id`)}
      ORDER BY rank DESC, up.followers_count DESC, u.id
      LIMIT ${req.limit} OFFSET ${clampOffset(req.offset)}
    `);
    return toHits(rows);
  }

  async searchPosts(req: SearchRequest): Promise<SearchHit[]> {
    const tsq = toPrefixTsQuery(req.q);
    if (!tsq) return [];
    const rows = await this.prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT p.id,
             (
               ts_rank_cd(p.search_vector, query)
               + LEAST(0.5, ln(1 + p.like_count + 2 * p.comment_count + 3 * p.repost_count) / 20.0)
               + 0.3 * exp(-extract(epoch FROM (${utcNow} - p.created_at)) / 604800.0)
             )::float8 AS rank
      FROM posts p
      JOIN users au ON au.id = p.author_id
      JOIN user_privacy apv ON apv.user_id = p.author_id
      CROSS JOIN to_tsquery('simple', ${tsq}) AS query
      WHERE p.search_vector @@ query
        AND ${visiblePostSql(req.viewerId)}
      ORDER BY rank DESC, p.created_at DESC, p.id DESC
      LIMIT ${req.limit} OFFSET ${clampOffset(req.offset)}
    `);
    return toHits(rows);
  }

  async searchHashtags(req: SearchRequest): Promise<SearchHit[]> {
    const term = normalizeHashtag(req.q.trim());
    if (!term) return [];
    const prefix = `${escapeLike(term)}%`;
    const rows = await this.prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT h.id,
             (
               CASE WHEN h.tag = ${term} THEN 3.0 WHEN h.tag LIKE ${prefix} THEN 1.5 ELSE similarity(h.tag, ${term}) END
               + LEAST(1.0, ln(1 + h.post_count) / 12.0)
             )::float8 AS rank
      FROM hashtags h
      WHERE NOT h.is_blocked
        AND h.post_count > 0
        AND (h.tag LIKE ${prefix} OR h.tag % ${term})
      ORDER BY rank DESC, h.post_count DESC, h.id
      LIMIT ${req.limit} OFFSET ${clampOffset(req.offset)}
    `);
    return toHits(rows);
  }

  async searchComments(req: SearchRequest): Promise<SearchHit[]> {
    const tsq = toPrefixTsQuery(req.q);
    if (!tsq) return [];
    const rows = await this.prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT c.id,
             (
               ts_rank_cd(c.search_vector, query)
               + LEAST(0.3, ln(1 + c.like_count) / 20.0)
               + 0.2 * exp(-extract(epoch FROM (${utcNow} - c.created_at)) / 604800.0)
             )::float8 AS rank
      FROM comments c
      JOIN users cu ON cu.id = c.author_id
      JOIN posts p ON p.id = c.post_id
      JOIN users au ON au.id = p.author_id
      JOIN user_privacy apv ON apv.user_id = p.author_id
      CROSS JOIN to_tsquery('simple', ${tsq}) AS query
      WHERE c.search_vector @@ query
        AND c.deleted_at IS NULL
        AND c.status = 'ACTIVE'
        AND cu.status = 'ACTIVE'
        AND ${notBlockedSql(req.viewerId, Prisma.sql`c.author_id`)}
        AND NOT EXISTS (
          SELECT 1 FROM restricts rs WHERE rs.restricter_id = p.author_id AND rs.restricted_id = c.author_id
        )
        AND ${visiblePostSql(req.viewerId)}
      ORDER BY rank DESC, c.created_at DESC, c.id DESC
      LIMIT ${req.limit} OFFSET ${clampOffset(req.offset)}
    `);
    return toHits(rows);
  }

  // PostgreSQL keeps its own index current through triggers, so there is
  // nothing to do here. An external engine does its indexing in these hooks.
  async indexDocument(_kind: SearchDocumentKind, _id: string): Promise<void> {}
  async removeDocument(_kind: SearchDocumentKind, _id: string): Promise<void> {}

  async ping(): Promise<void> {
    await this.prisma.$queryRaw`SELECT 1`;
  }
}
