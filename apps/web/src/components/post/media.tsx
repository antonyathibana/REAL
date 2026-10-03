'use client';

import { EyeOff, FileText, Loader2, Play, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { MediaView } from '@app/types';
import { formatBytes, formatDuration } from '@/lib/format';
import { cn } from '../ui';

function Placeholder({ media, className }: { media: MediaView; className?: string }) {
  const failed = media.status === 'FAILED' || media.status === 'REJECTED';
  return (
    <div className={cn('flex min-h-40 flex-col items-center justify-center gap-2 bg-muted text-sm text-fg-muted', className)}>
      {failed ? (
        <span>This file could not be processed.</span>
      ) : (
        <>
          <Loader2 className="size-5 animate-spin" aria-hidden />
          <span>Processing {media.kind === 'VIDEO' ? 'video' : 'media'}…</span>
        </>
      )}
    </div>
  );
}

/**
 * Video that only loads when it is about to be seen (`preload="none"` plus a
 * poster), and plays muted while on screen if autoplay is enabled.
 */
export function VideoPlayer({
  media,
  autoPlay = false,
  className,
  fit = 'contain',
  loop,
}: {
  media: MediaView;
  autoPlay?: boolean;
  className?: string;
  fit?: 'contain' | 'cover';
  loop?: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [muted, setMuted] = useState(true);
  const [started, setStarted] = useState(false);

  useEffect(() => {
    const video = ref.current;
    if (!video || !autoPlay) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
          video.play().then(
            () => setStarted(true),
            () => undefined, // autoplay was blocked: the play button remains
          );
        } else {
          video.pause();
        }
      },
      { threshold: [0, 0.6, 1] },
    );
    observer.observe(video);
    return () => observer.disconnect();
  }, [autoPlay]);

  if (!media.url) return <Placeholder media={media} className={className} />;
  // Smallest rendition first. It is restricted to small screens only when a
  // larger one exists to fall through to; a lone rendition serves everyone.
  const sources = [...media.variants].sort((a, b) => (a.height ?? 0) - (b.height ?? 0));
  const hasLarger = sources.length > 1;

  return (
    <div className={cn('group relative bg-black', className)} onClick={(e) => e.stopPropagation()}>
      <video
        ref={ref}
        poster={media.posterUrl ?? undefined}
        preload="none"
        playsInline
        muted={muted}
        loop={loop}
        controls={!autoPlay || started}
        onPlay={() => setStarted(true)}
        className={cn('size-full', fit === 'cover' ? 'object-cover' : 'object-contain')}
        aria-label={media.altText ?? 'Video'}
      >
        {sources.map((s, index) => (
          <source key={s.name} src={s.url} type="video/mp4" media={hasLarger && index === 0 ? '(max-width: 640px)' : undefined} />
        ))}
      </video>
      {!started && (
        <button
          type="button"
          aria-label="Play video"
          onClick={() => void ref.current?.play()}
          className="absolute inset-0 flex items-center justify-center bg-black/10"
        >
          <span className="inline-flex size-14 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur">
            <Play className="size-6 translate-x-0.5 fill-current" aria-hidden />
          </span>
        </button>
      )}
      {autoPlay && started && (
        <button
          type="button"
          aria-label={muted ? 'Unmute' : 'Mute'}
          onClick={() => setMuted((m) => !m)}
          className="absolute bottom-12 right-3 inline-flex size-9 items-center justify-center rounded-full bg-black/60 text-white"
        >
          {muted ? <VolumeX className="size-4" aria-hidden /> : <Volume2 className="size-4" aria-hidden />}
        </button>
      )}
      {!started && media.durationMs && (
        <span className="pointer-events-none absolute bottom-2 right-2 rounded bg-black/70 px-1.5 py-0.5 text-xs font-medium text-white">
          {formatDuration(media.durationMs)}
        </span>
      )}
    </div>
  );
}

export function MediaImage({ media, className, sizes }: { media: MediaView; className?: string; sizes?: string }) {
  if (!media.url) return <Placeholder media={media} className={className} />;
  const srcSet = media.variants
    .filter((v) => v.width)
    .map((v) => `${v.url} ${v.width}w`)
    .join(', ');
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={media.url}
      srcSet={srcSet || undefined}
      sizes={sizes ?? '(max-width: 640px) 100vw, 600px'}
      alt={media.altText ?? ''}
      width={media.width ?? undefined}
      height={media.height ?? undefined}
      loading="lazy"
      decoding="async"
      className={cn('size-full object-cover', className)}
    />
  );
}

/** One to four tiles; more than four shows a "+N" overlay on the last tile. */
export function MediaGrid({ media, sensitive, autoPlay }: { media: MediaView[]; sensitive?: boolean; autoPlay?: boolean }) {
  const [revealed, setRevealed] = useState(!sensitive);
  if (media.length === 0) return null;

  const shown = media.slice(0, 4);
  const extra = media.length - shown.length;
  const single = shown.length === 1;
  const first = shown[0]!;
  // Clamp to between 4:5 and 1.91:1; taller or wider media is cropped to fit.
  const aspect = single && first.width && first.height ? Math.min(Math.max(first.width / first.height, 0.8), 1.91) : 16 / 10;

  return (
    <div className="relative mt-3 overflow-hidden rounded-2xl border border-border">
      <div
        className={cn('grid gap-0.5', shown.length === 1 ? 'grid-cols-1' : 'grid-cols-2', !revealed && 'pointer-events-none blur-2xl')}
        style={{ aspectRatio: single ? aspect : shown.length === 2 ? 2 : 16 / 10 }}
        aria-hidden={!revealed}
      >
        {shown.map((item, index) => (
          <div key={item.id} className={cn('relative min-h-0 overflow-hidden bg-muted', shown.length === 3 && index === 0 && 'row-span-2')}>
            {item.kind === 'VIDEO' ? (
              <VideoPlayer media={item} autoPlay={autoPlay && single} className="size-full" />
            ) : (
              <MediaImage media={item} />
            )}
            {extra > 0 && index === shown.length - 1 && (
              <span className="absolute inset-0 flex items-center justify-center bg-black/55 text-2xl font-semibold text-white">+{extra}</span>
            )}
          </div>
        ))}
      </div>
      {!revealed && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/40 p-4 text-center text-white">
          <EyeOff className="size-6" aria-hidden />
          <p className="text-sm font-medium">The author marked this as sensitive.</p>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setRevealed(true);
            }}
            className="rounded-full bg-white/95 px-4 py-1.5 text-sm font-semibold text-black"
          >
            Show
          </button>
        </div>
      )}
    </div>
  );
}

/** Attachment chip for documents and voice notes in messages. */
export function FileAttachment({ media }: { media: MediaView }) {
  if (media.kind === 'AUDIO') {
    return media.url ? (
      // eslint-disable-next-line jsx-a11y/media-has-caption
      <audio controls preload="none" src={media.url} className="h-10 w-60 max-w-full" />
    ) : (
      <span className="text-sm text-fg-muted">Processing voice message…</span>
    );
  }
  return (
    <a
      href={media.url ?? undefined}
      aria-disabled={!media.url}
      target="_blank"
      rel="noopener noreferrer"
      className="flex items-center gap-3 rounded-xl border border-border bg-surface px-3 py-2 text-sm text-fg hover:bg-muted"
    >
      <FileText className="size-5 shrink-0 text-fg-muted" aria-hidden />
      <span className="min-w-0">
        <span className="block truncate font-medium">{media.originalName ?? 'File'}</span>
        <span className="text-xs text-fg-muted">{media.url ? formatBytes(media.sizeBytes) : 'Processing…'}</span>
      </span>
    </a>
  );
}
