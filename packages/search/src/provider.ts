/**
 * Search abstraction.
 *
 * The API depends only on `SearchProvider`. Today it is backed by PostgreSQL
 * full-text search; to move to OpenSearch / Elasticsearch, implement this
 * interface against that engine and register it in `createSearchProvider`.
 * The `index*` / `remove*` hooks are already called by the write path (via
 * the worker's search-indexing queue), so an external index stays in sync
 * without changing any calling code.
 */

export type SearchDocumentKind = 'user' | 'post' | 'hashtag' | 'comment';

export interface SearchRequest {
  /** Raw user query. Providers must treat it as untrusted text. */
  q: string;
  /** Signed-in viewer, used to apply visibility and block rules. */
  viewerId: string | null;
  limit: number;
  offset: number;
}

export interface SearchHit {
  id: string;
  /** Relevance score; higher is better. Only comparable within one result set. */
  rank: number;
}

export interface SearchProvider {
  readonly name: string;

  searchUsers(req: SearchRequest): Promise<SearchHit[]>;
  searchPosts(req: SearchRequest): Promise<SearchHit[]>;
  searchHashtags(req: SearchRequest): Promise<SearchHit[]>;
  searchComments(req: SearchRequest): Promise<SearchHit[]>;

  /** (Re)index one document after it was created or changed. */
  indexDocument(kind: SearchDocumentKind, id: string): Promise<void>;
  /** Remove one document after it was deleted or hidden. */
  removeDocument(kind: SearchDocumentKind, id: string): Promise<void>;

  ping(): Promise<void>;
}

/** Hard ceiling on how deep ranked results can be paged. */
export const MAX_SEARCH_OFFSET = 1000;

const TOKEN = /[\p{L}\p{M}\p{N}_]+/gu;

/** Split a query into safe word tokens (letters, marks, digits, underscore). */
export function tokenizeQuery(q: string, maxTokens = 8): string[] {
  return (q.normalize('NFKC').toLowerCase().match(TOKEN) ?? []).slice(0, maxTokens);
}

/**
 * Build a `to_tsquery` string: every token must match, and the final token
 * is a prefix match so results appear while the user is still typing.
 * Tokens contain only word characters, so the result cannot inject operators.
 */
export function toPrefixTsQuery(q: string): string | null {
  const tokens = tokenizeQuery(q);
  if (tokens.length === 0) return null;
  return tokens.map((t, i) => (i === tokens.length - 1 ? `${t}:*` : t)).join(' & ');
}

/** Escape LIKE wildcards in user input. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}
