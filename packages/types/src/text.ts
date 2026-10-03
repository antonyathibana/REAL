/**
 * Text parsing shared by the API (extraction, storage) and the web composer
 * (live highlighting), so both always agree on what counts as a hashtag,
 * mention or link.
 *
 * Hashtags are Unicode-aware: `\p{L}` covers every script (Devanagari, Tamil,
 * Bengali, …) and `\p{M}` keeps combining marks, which Indic scripts rely on,
 * inside the tag.
 */

const HASHTAG_RE = /(^|[^\p{L}\p{M}\p{N}_&/])#([\p{L}\p{M}\p{N}_]{1,50})/gu;
const MENTION_RE = /(^|[^a-zA-Z0-9_@.])@([a-zA-Z0-9_]{3,24})(?![a-zA-Z0-9_])/g;
const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+[^\s<>"'`.,;:!?)\]]/gi;
const HAS_LETTER = /\p{L}/u;

/** Canonical form of a hashtag: NFKC-normalised, lower-cased, no leading '#'. */
export function normalizeHashtag(raw: string): string {
  return raw.replace(/^#/, '').normalize('NFKC').toLowerCase();
}

/** Unique hashtags in order of first appearance. Purely numeric tags are ignored. */
export function extractHashtags(text: string, max = 50): string[] {
  const seen = new Set<string>();
  for (const match of text.matchAll(HASHTAG_RE)) {
    const tag = normalizeHashtag(match[2]!);
    if (!HAS_LETTER.test(tag)) continue;
    seen.add(tag);
    if (seen.size >= max) break;
  }
  return [...seen];
}

/** Unique lower-cased usernames mentioned in `text`. */
export function extractMentions(text: string, max = 50): string[] {
  const seen = new Set<string>();
  for (const match of text.matchAll(MENTION_RE)) {
    seen.add(match[2]!.toLowerCase());
    if (seen.size >= max) break;
  }
  return [...seen];
}

export function extractUrls(text: string, max = 20): string[] {
  const seen = new Set<string>();
  for (const match of text.matchAll(URL_RE)) {
    seen.add(match[0]);
    if (seen.size >= max) break;
  }
  return [...seen];
}

export type TextToken =
  | { kind: 'text'; value: string }
  | { kind: 'hashtag'; value: string; tag: string }
  | { kind: 'mention'; value: string; username: string }
  | { kind: 'url'; value: string; href: string };

/**
 * Split text into renderable tokens. The UI maps tokens to React nodes, so
 * user content is never injected as HTML.
 */
export function tokenize(text: string): TextToken[] {
  type Span = { start: number; end: number; token: TextToken };
  const spans: Span[] = [];

  for (const m of text.matchAll(URL_RE)) {
    spans.push({ start: m.index, end: m.index + m[0].length, token: { kind: 'url', value: m[0], href: m[0] } });
  }
  for (const m of text.matchAll(HASHTAG_RE)) {
    const tag = normalizeHashtag(m[2]!);
    if (!HAS_LETTER.test(tag)) continue;
    const start = m.index + m[1]!.length;
    spans.push({ start, end: start + 1 + m[2]!.length, token: { kind: 'hashtag', value: `#${m[2]}`, tag } });
  }
  for (const m of text.matchAll(MENTION_RE)) {
    const start = m.index + m[1]!.length;
    spans.push({
      start,
      end: start + 1 + m[2]!.length,
      token: { kind: 'mention', value: `@${m[2]}`, username: m[2]!.toLowerCase() },
    });
  }

  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const tokens: TextToken[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor) continue; // overlaps an earlier span (e.g. '#' inside a URL)
    if (span.start > cursor) tokens.push({ kind: 'text', value: text.slice(cursor, span.start) });
    tokens.push(span.token);
    cursor = span.end;
  }
  if (cursor < text.length) tokens.push({ kind: 'text', value: text.slice(cursor) });
  return tokens;
}

/**
 * Normalise user-supplied plain text before storage: strip control characters
 * (which enable log / rendering tricks), unify newlines, and collapse runs of
 * blank lines. Output is still plain text and must be escaped by the renderer,
 * which React does by default.
 */
export function sanitizeText(input: string): string {
  return (
    input
      .normalize('NFC')
      .replace(/\r\n?/g, '\n')
      // C0/C1 control characters except tab and newline, plus bidi overrides.
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F‪-‮⁦-⁩]/g, '')
      .replace(/\n{4,}/g, '\n\n\n')
      .trim()
  );
}

/** Collapse to a single line; used for names, titles and other short fields. */
export function sanitizeLine(input: string): string {
  return sanitizeText(input).replace(/\s+/g, ' ');
}

const INDIAN_MOBILE = /^[6-9]\d{9}$/;
const E164 = /^\+[1-9]\d{7,14}$/;

/**
 * Normalise a phone number to E.164. A bare 10-digit Indian mobile number is
 * assumed to be +91. Returns null when the input is not a plausible number.
 */
export function normalizePhone(input: string): string | null {
  const compact = input.replace(/[\s\-().]/g, '');
  if (E164.test(compact)) return compact;
  if (INDIAN_MOBILE.test(compact)) return `+91${compact}`;
  if (/^0[6-9]\d{9}$/.test(compact)) return `+91${compact.slice(1)}`;
  if (/^91[6-9]\d{9}$/.test(compact)) return `+${compact}`;
  return null;
}

/** Only http(s) links are ever stored or rendered as links. */
export function safeHttpUrl(input: string): string | null {
  try {
    const candidate = /^[a-z][a-z0-9+.-]*:/i.test(input) ? input : `https://${input}`;
    const url = new URL(candidate);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.hostname.includes('.')) return null;
    return url.toString();
  } catch {
    return null;
  }
}
