import Link from 'next/link';
import { Fragment } from 'react';
import { tokenize } from '@app/types';
import { hostOf } from '@/lib/format';
import { cn } from '@/lib/cn';

/** Lets a link inside a clickable card be followed without also opening the card. */
const stopPropagation = (event: { stopPropagation(): void }) => event.stopPropagation();

/**
 * Links inside running text must be recognisable without relying on colour
 * alone (WCAG 1.4.1), so they are also set in a heavier weight.
 */
const LINK = 'font-medium text-primary hover:underline';

/**
 * Render user-written text with clickable #hashtags, @mentions and links.
 *
 * The text is tokenised and each token becomes a React node, so user content
 * is always escaped — nothing is ever injected as HTML. Outbound links are
 * http(s) only (enforced by the tokenizer) and marked `nofollow ugc noopener`.
 */
export function RichText({ text, className, clamp }: { text: string; className?: string; clamp?: boolean }) {
  if (!text) return null;
  return (
    <p className={cn('whitespace-pre-wrap [overflow-wrap:anywhere]', clamp && 'line-clamp-6', className)} dir="auto">
      {tokenize(text).map((token, index) => {
        switch (token.kind) {
          case 'hashtag':
            return (
              <Link key={index} href={`/hashtag/${encodeURIComponent(token.tag)}`} className={LINK} onClick={stopPropagation}>
                {token.value}
              </Link>
            );
          case 'mention':
            return (
              <Link key={index} href={`/profile/${token.username}`} className={LINK} onClick={stopPropagation}>
                {token.value}
              </Link>
            );
          case 'url':
            return (
              <a
                key={index}
                href={token.href}
                target="_blank"
                rel="noopener noreferrer nofollow ugc"
                className={LINK}
                onClick={stopPropagation}
              >
                {hostOf(token.href)}
                {new URL(token.href).pathname.length > 1 ? '/…' : ''}
              </a>
            );
          default:
            return <Fragment key={index}>{token.value}</Fragment>;
        }
      })}
    </p>
  );
}
