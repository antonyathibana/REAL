'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Eye, ImagePlus, Plus, Send, Trash2, Type, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { limits } from '@app/config/limits';
import { QUICK_EMOJI, STORY_BACKGROUNDS, type Page, type StoryBackground, type StoryItemView, type StoryTrayEntry, type StoryViewerView } from '@app/types';
import { api, errorMessage } from '@/lib/api';
import { timeAgo } from '@/lib/format';
import { qk, useMe } from '@/lib/queries';
import { uploadFile, validateFile, waitForMedia } from '@/lib/upload';
import { confirmDialog, toast } from '@/stores/ui';
import { Avatar, Button, Dialog, Skeleton, Spinner, UserName, cn } from './ui';

const BACKGROUNDS: Record<StoryBackground, string> = {
  marigold: 'linear-gradient(135deg,#f6a623,#e2570f)',
  peacock: 'linear-gradient(135deg,#0b7a75,#1565c0)',
  dusk: 'linear-gradient(135deg,#c2185b,#5e35b1)',
  monsoon: 'linear-gradient(135deg,#37474f,#0b7a75)',
  charcoal: 'linear-gradient(135deg,#2a2826,#11100e)',
};

const IMAGE_DURATION_MS = 5500;

// ------------------------------------------------------------------ composer --

function StoryComposer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<'text' | 'media'>('text');
  const [text, setText] = useState('');
  const [background, setBackground] = useState<StoryBackground>('marigold');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [visibility, setVisibility] = useState<'FOLLOWERS' | 'PUBLIC'>('FOLLOWERS');
  const [progress, setProgress] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview],
  );

  const reset = () => {
    setText('');
    setFile(null);
    setPreview(null);
    setProgress(null);
    setMode('text');
    onClose();
  };

  const choose = (chosen: File | undefined) => {
    if (!chosen) return;
    const check = validateFile(chosen, ['IMAGE', 'VIDEO']);
    if ('error' in check) return toast.error(check.error);
    setFile(chosen);
    setPreview(URL.createObjectURL(chosen));
    setMode('media');
  };

  const share = async () => {
    setBusy(true);
    try {
      if (mode === 'text') {
        await api.post('/stories', { type: 'TEXT', text: text.trim(), background, visibility });
      } else if (file) {
        const kind = file.type.startsWith('video/') ? 'VIDEO' : 'IMAGE';
        const media = await uploadFile(file, { purpose: 'STORY', kind, onProgress: setProgress });
        setProgress(null);
        // Stories are short; wait for processing so it appears straight away.
        const ready = await waitForMedia(media.id, 120_000);
        if (ready.status === 'FAILED' || ready.status === 'REJECTED') throw new Error('That file could not be processed. Try another one.');
        await api.post('/stories', { type: kind, mediaId: media.id, text: text.trim() || undefined, visibility });
      }
      toast.success('Your story is live for 24 hours.');
      await qc.invalidateQueries({ queryKey: qk.stories });
      reset();
    } catch (err) {
      toast.error(err instanceof Error && !('status' in err) ? err.message : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const canShare = mode === 'text' ? text.trim().length > 0 : file !== null;

  return (
    <Dialog
      open={open}
      onClose={reset}
      title="Add to your story"
      footer={
        <>
          <label className="mr-auto flex items-center gap-2 text-sm text-fg-muted">
            Visible to
            <select value={visibility} onChange={(e) => setVisibility(e.target.value as 'FOLLOWERS' | 'PUBLIC')} className="h-8 rounded-lg border border-border bg-surface px-2 text-fg">
              <option value="FOLLOWERS">Followers</option>
              <option value="PUBLIC">Everyone</option>
            </select>
          </label>
          <Button onClick={() => void share()} disabled={!canShare} loading={busy}>
            {progress !== null ? `Uploading ${Math.round(progress * 100)}%` : 'Share story'}
          </Button>
        </>
      }
    >
      <div className="mb-3 flex gap-2">
        <Button variant={mode === 'text' ? 'secondary' : 'outline'} size="sm" icon={Type} onClick={() => setMode('text')}>
          Text
        </Button>
        <Button variant={mode === 'media' ? 'secondary' : 'outline'} size="sm" icon={ImagePlus} onClick={() => fileRef.current?.click()}>
          Photo or video
        </Button>
        <input ref={fileRef} type="file" hidden accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm" onChange={(e) => choose(e.target.files?.[0])} />
      </div>

      <div className="relative mx-auto flex aspect-[9/16] max-h-[52dvh] w-full max-w-[280px] items-center justify-center overflow-hidden rounded-2xl" style={{ background: mode === 'text' ? BACKGROUNDS[background] : '#000' }}>
        {mode === 'media' && preview ? (
          file?.type.startsWith('video/') ? (
            // eslint-disable-next-line jsx-a11y/media-has-caption
            <video src={preview} className="size-full object-contain" muted autoPlay loop playsInline />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={preview} alt="Story preview" className="size-full object-contain" />
          )
        ) : (
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={limits.story.textMaxLength}
            placeholder="Type something…"
            aria-label="Story text"
            dir="auto"
            className="size-full resize-none bg-transparent p-6 text-center font-display text-2xl font-semibold leading-snug text-white placeholder:text-white/60 focus:outline-none"
          />
        )}
      </div>

      {mode === 'text' ? (
        <div role="radiogroup" aria-label="Background" className="mt-4 flex justify-center gap-2.5">
          {STORY_BACKGROUNDS.map((name) => (
            <button
              key={name}
              type="button"
              role="radio"
              aria-checked={background === name}
              aria-label={name}
              onClick={() => setBackground(name)}
              className={cn('size-8 rounded-full ring-offset-2 ring-offset-surface', background === name && 'ring-2 ring-primary')}
              style={{ background: BACKGROUNDS[name] }}
            />
          ))}
        </div>
      ) : (
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={limits.story.textMaxLength}
          placeholder="Add a caption (optional)"
          aria-label="Caption"
          className="mt-4 h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm focus:border-primary focus:outline-none"
        />
      )}
    </Dialog>
  );
}

// -------------------------------------------------------------------- viewer --

function ViewersList({ storyId }: { storyId: string }) {
  const viewers = useQuery({ queryKey: ['story-viewers', storyId], queryFn: () => api.get<Page<StoryViewerView>>(`/stories/${storyId}/viewers`, { limit: 50 }) });
  if (viewers.isLoading) return <Spinner className="w-full py-6" />;
  const items = viewers.data?.items ?? [];
  if (items.length === 0) return <p className="py-6 text-center text-sm text-fg-muted">No views yet.</p>;
  return (
    <ul className="divide-y divide-border">
      {items.map((v) => (
        <li key={v.user.id} className="flex items-center gap-3 py-2.5">
          <Avatar user={v.user} size={36} />
          <div className="min-w-0 flex-1">
            <UserName user={v.user} className="text-sm" />
            <p className="text-xs text-fg-muted">{timeAgo(v.viewedAt)}</p>
          </div>
          {v.reaction && <span className="text-xl">{v.reaction}</span>}
        </li>
      ))}
    </ul>
  );
}

function StoryViewer({ tray, startIndex, onClose }: { tray: StoryTrayEntry[]; startIndex: number; onClose: () => void }) {
  const me = useMe().data;
  const qc = useQueryClient();
  const [authorIndex, setAuthorIndex] = useState(startIndex);
  const entry = tray[authorIndex];
  const firstUnseen = entry ? Math.max(0, entry.stories.findIndex((s) => !s.seen)) : 0;
  const [storyIndex, setStoryIndex] = useState(firstUnseen);
  const [paused, setPaused] = useState(false);
  const [progress, setProgress] = useState(0);
  const [reply, setReply] = useState('');
  const [showViewers, setShowViewers] = useState(false);
  const [myReaction, setMyReaction] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const story: StoryItemView | undefined = entry?.stories[storyIndex];
  const isMine = entry?.author.id === me?.id;

  const goNext = useCallback(() => {
    if (!entry) return;
    if (storyIndex < entry.stories.length - 1) setStoryIndex((i) => i + 1);
    else if (authorIndex < tray.length - 1) {
      setAuthorIndex((i) => i + 1);
      setStoryIndex(0);
    } else onClose();
  }, [entry, storyIndex, authorIndex, tray.length, onClose]);

  const goPrevious = useCallback(() => {
    if (storyIndex > 0) setStoryIndex((i) => i - 1);
    else if (authorIndex > 0) {
      setAuthorIndex((i) => i - 1);
      setStoryIndex(0);
    }
  }, [storyIndex, authorIndex]);

  // Mark as seen, and reset per-story state.
  useEffect(() => {
    if (!story) return;
    setProgress(0);
    setMyReaction(story.myReaction);
    setShowViewers(false);
    if (!story.seen && !isMine) api.post(`/stories/${story.id}/view`).catch(() => undefined);
  }, [story?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-advance timer for images and text; videos advance when they end.
  const isTyping = reply.length > 0;
  useEffect(() => {
    if (!story || story.type === 'VIDEO' || paused || isTyping || showViewers) return;
    const started = performance.now() - progress * IMAGE_DURATION_MS;
    let frame = requestAnimationFrame(function tick(now) {
      const fraction = Math.min(1, (now - started) / IMAGE_DURATION_MS);
      setProgress(fraction);
      if (fraction >= 1) goNext();
      else frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [story?.id, paused, isTyping, showViewers, goNext]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (paused || isTyping || showViewers) video.pause();
    else void video.play().catch(() => undefined);
  }, [paused, isTyping, showViewers, story?.id]);

  if (!entry || !story) return null;

  const react = async (emoji: string) => {
    setMyReaction(emoji);
    try {
      await api.put(`/stories/${story.id}/reaction`, { emoji });
    } catch (err) {
      setMyReaction(story.myReaction);
      toast.error(errorMessage(err));
    }
  };

  const sendReply = async (event: React.FormEvent) => {
    event.preventDefault();
    const content = reply.trim();
    if (!content) return;
    setReply('');
    try {
      await api.post(`/stories/${story.id}/reply`, { content });
      toast.success('Reply sent.');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const remove = async () => {
    setPaused(true);
    const confirmed = await confirmDialog({ title: 'Delete this story?', confirmLabel: 'Delete', destructive: true });
    setPaused(false);
    if (!confirmed) return;
    try {
      await api.delete(`/stories/${story.id}`);
      await qc.invalidateQueries({ queryKey: qk.stories });
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Story by ${entry.author.displayName}`}
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/95"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
        if ((e.target as HTMLElement).tagName === 'INPUT') return;
        if (e.key === 'ArrowRight') goNext();
        if (e.key === 'ArrowLeft') goPrevious();
        if (e.key === ' ') {
          e.preventDefault();
          setPaused((p) => !p);
        }
      }}
    >
      <button type="button" aria-label="Previous story" onClick={goPrevious} className="absolute left-3 hidden size-11 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 sm:inline-flex">
        <ChevronLeft className="size-6" aria-hidden />
      </button>

      <div className="relative flex h-full w-full max-w-[440px] flex-col sm:h-[min(92dvh,820px)] sm:overflow-hidden sm:rounded-3xl">
        {/* progress bars */}
        <div className="absolute inset-x-0 top-0 z-20 flex gap-1 p-3" aria-hidden>
          {entry.stories.map((s, i) => (
            <span key={s.id} className="h-[3px] flex-1 overflow-hidden rounded-full bg-white/35">
              <span className="block h-full bg-white" style={{ width: `${i < storyIndex ? 100 : i === storyIndex ? progress * 100 : 0}%` }} />
            </span>
          ))}
        </div>

        <header className="absolute inset-x-0 top-4 z-20 flex items-center gap-2.5 px-3 pt-2 text-white">
          <Avatar user={entry.author} size={36} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold">{entry.author.displayName}</p>
            <p className="text-xs opacity-75">{timeAgo(story.createdAt)}</p>
          </div>
          {isMine && (
            <button type="button" aria-label="Delete story" onClick={() => void remove()} className="inline-flex size-9 items-center justify-center rounded-full hover:bg-white/15">
              <Trash2 className="size-5" aria-hidden />
            </button>
          )}
          {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
          <button type="button" autoFocus aria-label="Close stories" onClick={onClose} className="inline-flex size-9 items-center justify-center rounded-full hover:bg-white/15">
            <X className="size-5" aria-hidden />
          </button>
        </header>

        {/* tap zones: left third = back, right two thirds = forward, hold = pause */}
        <div
          className="relative flex min-h-0 flex-1 items-center justify-center"
          style={{ background: story.type === 'TEXT' ? BACKGROUNDS[(story.background as StoryBackground) ?? 'marigold'] : '#000' }}
          onPointerDown={() => setPaused(true)}
          onPointerUp={() => setPaused(false)}
          onPointerLeave={() => setPaused(false)}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            if (e.clientX - rect.left < rect.width / 3) goPrevious();
            else goNext();
          }}
        >
          {story.type === 'TEXT' ? (
            <p dir="auto" className="whitespace-pre-wrap break-words p-8 text-center font-display text-3xl font-semibold leading-snug text-white">
              {story.text}
            </p>
          ) : story.media?.url ? (
            story.type === 'VIDEO' ? (
              // eslint-disable-next-line jsx-a11y/media-has-caption
              <video
                key={story.id}
                ref={videoRef}
                src={story.media.url}
                poster={story.media.posterUrl ?? undefined}
                playsInline
                autoPlay
                className="size-full object-contain"
                onTimeUpdate={(e) => setProgress(e.currentTarget.duration ? e.currentTarget.currentTime / e.currentTarget.duration : 0)}
                onEnded={goNext}
              />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={story.media.url} alt={story.media.altText ?? `Story by ${entry.author.displayName}`} className="size-full object-contain" />
            )
          ) : (
            <Spinner className="text-white" />
          )}
          {story.type !== 'TEXT' && story.text && (
            <p className="absolute inset-x-4 bottom-4 rounded-xl bg-black/55 px-3 py-2 text-center text-sm text-white">{story.text}</p>
          )}
        </div>

        <footer className="z-20 bg-black px-3 pb-4 pt-3 text-white">
          {isMine ? (
            <button type="button" onClick={() => setShowViewers((v) => !v)} aria-expanded={showViewers} className="flex items-center gap-2 rounded-full px-3 py-2 text-sm font-medium hover:bg-white/10">
              <Eye className="size-4" aria-hidden /> {story.viewCount ?? 0} {story.viewCount === 1 ? 'view' : 'views'}
            </button>
          ) : (
            <>
              <div className="mb-2.5 flex justify-center gap-1" role="group" aria-label="React to story">
                {QUICK_EMOJI.slice(0, 6).map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    aria-label={`React with ${emoji}`}
                    aria-pressed={myReaction === emoji}
                    onClick={() => void react(emoji)}
                    className={cn('inline-flex size-10 items-center justify-center rounded-full text-2xl transition-transform hover:scale-125', myReaction === emoji && 'bg-white/20')}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
              <form onSubmit={sendReply} className="flex items-center gap-2">
                <input
                  value={reply}
                  onChange={(e) => setReply(e.target.value)}
                  placeholder={`Reply to ${entry.author.displayName}…`}
                  aria-label="Reply to story"
                  maxLength={limits.message.maxLength}
                  className="h-11 min-w-0 flex-1 rounded-full border border-white/30 bg-transparent px-4 text-sm placeholder:text-white/60 focus:border-white focus:outline-none"
                />
                <button type="submit" aria-label="Send reply" disabled={!reply.trim()} className="inline-flex size-11 items-center justify-center rounded-full bg-primary disabled:opacity-40">
                  <Send className="size-5" aria-hidden />
                </button>
              </form>
            </>
          )}
          {showViewers && (
            <div className="mt-2 max-h-56 overflow-y-auto rounded-2xl bg-surface px-4 text-fg">
              <ViewersList storyId={story.id} />
            </div>
          )}
        </footer>
      </div>

      <button type="button" aria-label="Next story" onClick={goNext} className="absolute right-3 hidden size-11 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 sm:inline-flex">
        <ChevronRight className="size-6" aria-hidden />
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------- tray --

/** Horizontal strip of story rings at the top of the home feed. */
export function StoryTray() {
  const me = useMe().data;
  const qc = useQueryClient();
  const stories = useQuery({ queryKey: qk.stories, queryFn: () => api.get<StoryTrayEntry[]>('/stories/feed'), enabled: Boolean(me), staleTime: 60_000 });
  const [viewing, setViewing] = useState<number | null>(null);
  const [composing, setComposing] = useState(false);
  if (!me) return null;

  const tray = stories.data ?? [];
  const mine = tray.find((t) => t.author.id === me.id);

  return (
    <section aria-label="Stories" className="border-b border-border">
      <ul className="scrollbar-none flex gap-3 overflow-x-auto px-4 py-3">
        <li className="shrink-0">
          <button type="button" onClick={() => setComposing(true)} className="flex w-[68px] flex-col items-center gap-1.5 rounded-xl" aria-label="Add to your story">
            <span className="relative">
              <Avatar user={me} size={58} />
              <span className="absolute -bottom-0.5 -right-0.5 inline-flex size-6 items-center justify-center rounded-full border-2 border-bg bg-primary text-white">
                <Plus className="size-3.5" strokeWidth={3} aria-hidden />
              </span>
            </span>
            <span className="w-full truncate text-center text-xs text-fg-muted">{mine ? 'Add more' : 'Your story'}</span>
          </button>
        </li>
        {stories.isLoading
          ? [0, 1, 2, 3].map((i) => (
              <li key={i} className="flex w-[68px] shrink-0 flex-col items-center gap-1.5" aria-hidden>
                <Skeleton className="size-[64px] rounded-full" />
                <Skeleton className="h-2.5 w-12" />
              </li>
            ))
          : tray.map((entry, index) => (
              <li key={entry.author.id} className="shrink-0">
                <button
                  type="button"
                  onClick={() => setViewing(index)}
                  className="flex w-[68px] flex-col items-center gap-1.5 rounded-xl"
                  aria-label={`${entry.author.id === me.id ? 'Your story' : `${entry.author.displayName}'s story`}${entry.hasUnseen ? ', new' : ''}`}
                >
                  <Avatar user={entry.author} size={54} ring={entry.hasUnseen ? 'unseen' : 'seen'} />
                  <span className="w-full truncate text-center text-xs">{entry.author.id === me.id ? 'You' : entry.author.displayName.split(' ')[0]}</span>
                </button>
              </li>
            ))}
      </ul>

      {viewing !== null && tray.length > 0 && (
        <StoryViewer
          tray={tray}
          startIndex={Math.min(viewing, tray.length - 1)}
          onClose={() => {
            setViewing(null);
            void qc.invalidateQueries({ queryKey: qk.stories });
          }}
        />
      )}
      <StoryComposer open={composing} onClose={() => setComposing(false)} />
    </section>
  );
}
