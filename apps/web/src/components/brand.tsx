import Link from 'next/link';
import { brand } from '@app/config/brand';
import { cn } from '@/lib/cn';

const { wordmark } = brand;

/**
 * The REAL wordmark — the only logo the product has.
 *
 * Two official files exist, a black one for light surfaces and a white one for
 * dark surfaces. Both are rendered and CSS shows the one that matches the
 * theme, so the choice needs no JavaScript: it is correct in the server's HTML
 * and cannot cause a hydration mismatch. The theme itself is set on <html>
 * before first paint (see app/layout.tsx).
 *
 * The artwork is used exactly as supplied: scaled in proportion (3:1), never
 * cropped, stretched or recoloured. `width` is the rendered width in CSS
 * pixels; the height always follows from it.
 *
 * These are plain <img> elements pointing at static files, on purpose. The
 * wordmark is on every page, so it must not depend on the image optimiser: an
 * optimised image is produced on first request, and a first request that is
 * cancelled (someone navigating away) can leave that size unavailable to
 * everyone after them. A static file has no such failure.
 */
export function RealWordmark({
  width = 132,
  href = '/',
  priority = false,
  className,
}: {
  /** Rendered width in CSS pixels. */
  width?: number;
  /** Where the wordmark links to. `null` renders it without a link. */
  href?: string | null;
  /** Fetch ahead of other images: only for a page where the wordmark is the main content. */
  priority?: boolean;
  className?: string;
}) {
  const shared = {
    width,
    height: Math.round((width * wordmark.height) / wordmark.width),
    // The variant for the other theme is `display: none`, so the name is announced once.
    alt: brand.name,
    decoding: 'async',
    // Lazy on purpose, even at the top of a page: a lazy image that is
    // `display: none` is never fetched, so only the variant for the current
    // theme is downloaded. One that is on screen still loads straight away.
    loading: 'lazy',
    fetchPriority: priority ? 'high' : 'auto',
    draggable: false,
  } as const;

  const images = (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element -- static file, deliberately not optimised (see above) */}
      <img {...shared} src={wordmark.onLight} className="block h-auto max-w-none dark:hidden" />
      {/* eslint-disable-next-line @next/next/no-img-element -- static file, deliberately not optimised (see above) */}
      <img {...shared} src={wordmark.onDark} className="hidden h-auto max-w-none dark:block" />
    </>
  );

  if (href === null) return <span className={cn('inline-flex shrink-0', className)}>{images}</span>;
  return (
    <Link href={href} aria-label={`${brand.name} home`} className={cn('inline-flex shrink-0 rounded-lg', className)}>
      {images}
    </Link>
  );
}
